import { createHash } from "node:crypto";
import { isGitHubDeploymentBranch } from "./github-deployment-events.mjs";
import { createGitHubRepositoryInstallationRecords } from "./github-repository-installation-records.mjs";

const gitHubContract = "paige.cloud.github-delivery.v1";
const setupContract = "paige.cloud.delivery-setup.invoke.v1";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const expression = /^[a-z0-9][a-z0-9-]{0,47}$/;
const providerId = /^[1-9][0-9]{0,19}$/;
const repository = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_.-]{1,100}$/;
const witness = /^[a-f0-9]{64}$/;
const revision = /^[a-f0-9]{40}$/;
const zeroRevision = "0".repeat(40);
const dateTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const scopeKeys = ["organization", "project", "application", "environment"];
const registrationKeys = ["actor", "scope"];
const consentKeys = [...registrationKeys, "operationId", "installationId", "witness", "expiresAt"];
const persistKeys = [...consentKeys, "repositoryId", "repository", "githubUserId"];
const pushKeys = ["deliveryId", "installationId", "repositoryId", "ref", "previousCommit", "commit"];
const lifecycleKeys = ["deliveryId", "installationId", "type", "action", "repositoryIds"];
const installationActions = new Set(["created", "deleted", "suspend", "unsuspend", "new_permissions_accepted"]);
const repositoryActions = new Set(["added", "removed"]);

function exactKeys(value, keys) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function matches(pattern, value) {
  return typeof value === "string" && pattern.test(value);
}

function validScope(scope, allowProductionConsent) {
  return exactKeys(scope, scopeKeys) && matches(uuid, scope.organization) && matches(expression, scope.project) &&
    matches(expression, scope.application) && (scope.environment === "preview" ||
      (allowProductionConsent === true && scope.environment === "production"));
}

function validConsent(request) {
  return matches(uuid, request.operationId) && matches(providerId, request.installationId) &&
    matches(witness, request.witness) && matches(dateTime, request.expiresAt) &&
    Number.isFinite(Date.parse(request.expiresAt)) && new Date(request.expiresAt).toISOString() === request.expiresAt;
}

function validPush(request) {
  return matches(uuid, request.deliveryId) && matches(providerId, request.installationId) &&
    matches(providerId, request.repositoryId) && isGitHubDeploymentBranch(request.ref) &&
    matches(revision, request.previousCommit) &&
    (request.commit === null ? request.previousCommit !== zeroRevision : matches(revision, request.commit) && request.commit !== zeroRevision);
}

function validLifecycle(request) {
  if (!matches(uuid, request.deliveryId) || !matches(providerId, request.installationId) ||
      !Array.isArray(request.repositoryIds)) return false;
  if (request.type === "installation") return installationActions.has(request.action) && request.repositoryIds.length === 0;
  return request.type === "installation_repositories" && repositoryActions.has(request.action) &&
    request.repositoryIds.every(id => matches(providerId, id)) && new Set(request.repositoryIds).size === request.repositoryIds.length;
}

function workResult(value) {
  if (value?.status === "ineligible") return { status: "ineligible" };
  if (value?.status === "accepted" || value?.status === "duplicate") {
    const ids = value.workIds;
    if (Array.isArray(ids) && ids.length && ids.every(id => matches(uuid, id)) && new Set(ids).size === ids.length) {
      return { status: value.status, workIds: [...ids] };
    }
  }
  return { status: "outcome_unknown" };
}

// The qualified Lambda resource policy admits the original Accounts runtime.
// Consent writes remain guarded by Accounts SQL. The two Work ports must own
// current provider/Trust revalidation and durable registration in their effects.
export function createProtectedGitHubDeploymentWorker({
  queryOne, setupWorker, registerPush, reconcileInstallation, allowProductionConsent = false,
}) {
  if ([setupWorker, registerPush, reconcileInstallation].some(port => typeof port !== "function")) {
    throw new Error("Protected deployment setup and original Work ports are required");
  }
  const records = createGitHubRepositoryInstallationRecords(queryOne);
  const validInstallationRequest = request => validScope(request.scope, allowProductionConsent) &&
    matches(uuid, request.actor);

  const operations = new Map([
    ["read-production-setup", { keys: registrationKeys,
      validate: request => request.scope?.environment === "production" && validInstallationRequest(request),
      run: records.readProductionSetup }],
    ["read-registration", { keys: registrationKeys, validate: validInstallationRequest,
      async run(request) {
        const value = await records.readRegistration(request);
        if (!matches(repository, value?.repository) || !matches(witness, value.witness) ||
            (value.repositoryId !== null && !matches(providerId, value.repositoryId))) return null;
        return { repository: value.repository, repositoryId: value.repositoryId, witness: value.witness };
      } }],
    ["read-consent", { keys: consentKeys,
      validate: request => validInstallationRequest(request) && validConsent(request),
      async run(request) {
        const value = await records.readAuthorization(request);
        if (value?.operationId !== request.operationId || value.installationId !== request.installationId ||
            !matches(providerId, value.repositoryId) || !matches(repository, value.repository)) return null;
        return { operationId: value.operationId, installationId: value.installationId,
          repositoryId: value.repositoryId, repository: value.repository };
      } }],
    ["record-consent", { keys: persistKeys,
      validate: request => validInstallationRequest(request) && validConsent(request) &&
        matches(providerId, request.repositoryId) && matches(repository, request.repository) && matches(providerId, request.githubUserId),
      run: records.recordConsent }],
    ["accept-push", { keys: pushKeys, validate: validPush, run: async request => workResult(await registerPush(request)) }],
    ["reconcile-installation", { keys: lifecycleKeys, validate: validLifecycle,
      run: async request => workResult(await reconcileInstallation(request)) }],
  ]);

  return async event => {
    if (event?.contract === setupContract) return setupWorker(event);
    if (!exactKeys(event, ["contract", "operation", "request", "requestDigest"]) || event.contract !== gitHubContract) {
      throw new Error("Invalid protected GitHub deployment envelope");
    }
    const { operation, request, requestDigest } = event;
    const port = operations.get(operation);
    if (!port || !exactKeys(request, port.keys) || !port.validate(request)) {
      throw new Error("Invalid protected GitHub deployment request");
    }
    const actual = createHash("sha256").update(JSON.stringify([operation, request])).digest("hex");
    if (requestDigest !== actual) throw new Error("Protected GitHub deployment request digest mismatch");
    if (request.scope) Object.freeze(request.scope);
    if (request.repositoryIds) Object.freeze(request.repositoryIds);
    Object.freeze(request);
    return { contract: gitHubContract, operation, requestDigest, result: await port.run(request) };
  };
}
