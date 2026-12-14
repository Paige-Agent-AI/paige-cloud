import { createHash } from "node:crypto";
import { isGitHubDeploymentBranch } from "./github-deployment-events.mjs";

const contract = "paige.cloud.github-connect-approval.invoke.v1";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const numeric = /^[1-9][0-9]{0,19}$/;
const repository = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_.-]{1,100}$/;
const digest = /^[a-f0-9]{64}$/;
const sha = /^(?!0{40}$)[a-f0-9]{40}$/;
const scopeKeys = ["organization", "project", "application", "environment"];
const refKeys = ["repository", "repositoryId", "installationId", "ref"];
const snapshotKeys = ["actor", "scope", "operationId", "repositoryId", "ref"];
const observationKeys = [...snapshotKeys, "repository", "installationId"];
const claimKeys = ["actor", "operationId", ...scopeKeys, ...refKeys, "commit", "consentReceiptId", "expectedBindingId",
  "accountsMembershipRevision", "accountsProjectGrantRevision"];
const snapshotResultKeys = ["repository", "installationId", "consentReceiptId", "expectedBindingId",
  "accountsMembershipRevision", "accountsProjectGrantRevision", "consentExpiresAt"];

const matches = (pattern, value) => typeof value === "string" && pattern.test(value);
const hasKeys = (value, keys) => Boolean(value) && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const validScope = (value, environment) => matches(uuid, value?.organization) && matches(slug, value.project) &&
  matches(slug, value.application) && value.environment === environment;
const validRef = value => matches(repository, value?.repository) && matches(numeric, value.repositoryId) &&
  matches(numeric, value.installationId) && isGitHubDeploymentBranch(value.ref);
const validSelection = (value, environment) => hasKeys(value?.scope, scopeKeys) && validScope(value.scope, environment) &&
  matches(uuid, value.actor) && matches(uuid, value.operationId) && matches(numeric, value.repositoryId) &&
  isGitHubDeploymentBranch(value.ref);
const sameSelection = (current, selected) => current?.actor === selected.actor &&
  current.repositoryId === selected.repositoryId &&
  scopeKeys.every(field => current.scope?.[field] === selected.scope[field]);
const validTimestamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) &&
  new Date(Date.parse(value)).toISOString() === value;
const approvalSelector = value => matches(uuid, value?.consentReceiptId) &&
  matches(uuid, value.accountsMembershipRevision) && matches(uuid, value.accountsProjectGrantRevision) &&
  (value.expectedBindingId === null || matches(uuid, value.expectedBindingId));
const requestDigest = (operation, request) =>
  createHash("sha256").update(JSON.stringify([operation, request])).digest("hex");

function validDecision(request, environment) {
  return hasKeys(request, ["approvalId", "claim", "evidenceSha256", "expiresAt"]) &&
    hasKeys(request.claim, claimKeys) && validScope(request.claim, environment) && validRef(request.claim) &&
    approvalSelector(request.claim) && matches(uuid, request.claim.actor) && matches(uuid, request.claim.operationId) &&
    matches(sha, request.claim.commit) && matches(uuid, request.approvalId) &&
    request.approvalId !== request.claim.consentReceiptId && matches(digest, request.evidenceSha256) &&
    validTimestamp(request.expiresAt);
}

function eligibleProviderSnapshot(current, request, now) {
  return sameSelection(current, request) && approvalSelector(current) &&
    matches(repository, current.repository) && current.repository.toLowerCase() === request.repository.toLowerCase() &&
    current.installationId === request.installationId && Number.isSafeInteger(current.consentExpiresAt) &&
    current.consentExpiresAt > now;
}

// The invoking role is established by the pinned Lambda version policy. This
// envelope correlates the fixed operation and reply. It supplies no authority
// on its own and the worker exposes no general database or GitHub operation.
export function createProtectedGitHubConnectApprovalWorker({
  readCurrentSnapshot, observeRef, publishDecision, readBinding, applyBinding, clock = Date.now,
  environment = "preview",
}) {
  if (!["preview", "production"].includes(environment) ||
      [readCurrentSnapshot, observeRef, publishDecision, clock].some(port => typeof port !== "function")) {
    throw new TypeError("Exact protected GitHub Connect approval ports are required");
  }
  if ((readBinding !== undefined || applyBinding !== undefined) &&
      (typeof readBinding !== "function" || typeof applyBinding !== "function")) {
    throw new TypeError("Both protected GitHub Connect binding ports are required");
  }

  async function connectReviewedDecision(approval) {
    const { claim, expiresAt } = approval;
    const connection = { operationId: claim.operationId, repositoryId: claim.repositoryId, ref: claim.ref };
    const matchesReceipt = receipt => Object.entries(connection).every(([field, value]) => receipt?.[field] === value);
    if (matchesReceipt(await readBinding(approval))) return { status: "connected", connection };

    const expires = Date.parse(expiresAt);
    if (clock() >= expires) return { status: "ineligible" };
    const scope = Object.freeze(Object.fromEntries(scopeKeys.map(field => [field, claim[field]])));
    const selection = Object.freeze({ actor: claim.actor, scope, ...connection });
    const snapshot = await readCurrentSnapshot(selection);
    const repositoryBinding = Object.freeze(Object.fromEntries(refKeys.map(field => [field, claim[field]])));
    if (!eligibleProviderSnapshot(snapshot, { ...selection, ...repositoryBinding }, clock()) ||
        ["consentReceiptId", "expectedBindingId", "accountsMembershipRevision", "accountsProjectGrantRevision"]
          .some(field => snapshot[field] !== claim[field]) || clock() >= expires) return { status: "ineligible" };

    const proof = await observeRef(repositoryBinding);
    if (proof?.status !== "authorized" || !validRef(proof) ||
        refKeys.some(field => field === "repository"
          ? proof.repository.toLowerCase() !== claim.repository.toLowerCase()
          : proof[field] !== claim[field])) {
      return { status: proof?.status === "ineligible" ? "ineligible" : "unavailable" };
    }
    const now = clock();
    if (proof.commit !== claim.commit) return { status: "changed" };
    if (!validTimestamp(proof.providerValidUntil) || Math.min(expires, Date.parse(proof.providerValidUntil)) <= now) {
      return { status: "unavailable" };
    }
    // The original database writer locks current Accounts consent and the exact
    // Trust decision at the effect, including withdrawal after GitHub was read.
    const written = await applyBinding(approval, proof.providerValidUntil);
    if (["binding_changed", "binding_operation_conflict", "binding_method_conflict", "repository_identity_conflict"]
      .includes(written?.error)) return { status: "changed" };
    return matchesReceipt(written) && matchesReceipt(await readBinding(approval))
      ? { status: "connected", connection } : { status: "unavailable" };
  }

  return async event => {
    if (!hasKeys(event, ["contract", "operation", "request", "requestDigest"]) || event.contract !== contract) {
      throw new Error("Invalid protected Connect approval envelope");
    }
    const { operation, request } = event;
    const actual = requestDigest(operation, request);
    if (actual !== event.requestDigest) throw new Error("Connect approval request digest mismatch");

    let result;
    if (operation === "read-review-snapshot" && hasKeys(request, snapshotKeys) && validSelection(request, environment)) {
      Object.freeze(request.scope);
      const current = await readCurrentSnapshot(Object.freeze(request));
      result = sameSelection(current, request) && matches(repository, current.repository) &&
        matches(numeric, current.installationId) && approvalSelector(current) &&
        Number.isSafeInteger(current.consentExpiresAt) && current.consentExpiresAt > clock()
        ? { actor: request.actor, scope: request.scope, repositoryId: request.repositoryId,
          ...Object.fromEntries(snapshotResultKeys.map(field => [field, current[field]])) } : null;
    } else if (operation === "observe-review-ref" && hasKeys(request, observationKeys) &&
        validSelection(request, environment) && validRef(request)) {
      Object.freeze(request.scope);
      Object.freeze(request);
      const selection = Object.freeze(Object.fromEntries(snapshotKeys.map(field => [field, request[field]])));
      const current = await readCurrentSnapshot(selection);
      if (!eligibleProviderSnapshot(current, request, clock())) {
        result = { status: "ineligible" };
      } else {
        const observed = Object.fromEntries(snapshotResultKeys.map(field => [field, current[field]]));
        const proof = await observeRef(Object.freeze(Object.fromEntries(refKeys.map(field => [field, request[field]]))));
        if (proof?.status === "authorized" && validRef(proof) && matches(sha, proof.commit) &&
            validTimestamp(proof.providerValidUntil) && proof.repository.toLowerCase() === request.repository.toLowerCase() &&
            ["repositoryId", "installationId", "ref"].every(field => proof[field] === request[field])) {
          const { commit, providerValidUntil } = proof;
          const latest = await readCurrentSnapshot(selection);
          const now = clock();
          if (!eligibleProviderSnapshot(latest, request, now) ||
              snapshotResultKeys.some(field => latest[field] !== observed[field])) {
            result = { status: "ineligible" };
          } else if (Date.parse(providerValidUntil) <= now) {
            result = { status: "unavailable" };
          } else {
            result = { status: "authorized", repository: request.repository, repositoryId: request.repositoryId,
              installationId: request.installationId, ref: request.ref, commit, providerValidUntil };
          }
        } else {
          result = { status: proof?.status === "ineligible" ? "ineligible" : "unavailable" };
        }
      }
    } else if (operation === "publish-reviewed-decision" && validDecision(request, environment)) {
      Object.freeze(request.claim);
      result = await publishDecision(Object.freeze(request)) === true;
    } else if (operation === "connect-reviewed-decision" && readBinding && validDecision(request, environment)) {
      Object.freeze(request.claim);
      result = await connectReviewedDecision(Object.freeze(request));
    } else {
      throw new Error("Invalid protected Connect approval operation");
    }
    return { contract, operation, requestDigest: actual, result };
  };
}
