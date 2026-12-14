import { createHash } from "node:crypto";
import { createGitHubProductionReview } from "./github-production-review.mjs";
import { createProductionDeployments, validProductionCommit } from "./production-deployments.mjs";
import { createProductionWorkRecords } from "./production-work-records.mjs";
import { createProductionWebsiteWorkWake } from "./production-website-job.mjs";
import { createManagedGitHubReleaseApp } from "./github-release-evidence-aws.mjs";

const contract = "paige.cloud.production-deployments.invoke.v1";
const versionedArn = /^arn:aws:lambda:us-east-2:([0-9]{12}):function:[A-Za-z0-9_-]{1,64}:([1-9][0-9]{0,9})$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const scopeKeys = ["organization", "project", "application", "environment"];

function hasKeys(value, keys) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function matches(pattern, value) {
  return typeof value === "string" && pattern.exec(value)?.[0] === value;
}

function validRequest(action, request) {
  const scope = request?.scope;
  if (!matches(uuid, request?.actor) || !hasKeys(scope, scopeKeys) || !matches(uuid, scope.organization) ||
      !matches(slug, scope.project) || !matches(slug, scope.application) || scope.environment !== "production") return false;
  if (["discover", "saved", "lifecycle"].includes(action)) return hasKeys(request, ["actor", "scope"]);
  if (action === "rollback") {
    return hasKeys(request, ["actor", "scope", "operationId", "expectedReleaseId", "targetReleaseId"]) &&
      [request.operationId, request.expectedReleaseId, request.targetReleaseId].every(id => matches(uuid, id)) &&
      request.expectedReleaseId !== request.targetReleaseId;
  }
  if (!matches(uuid, request.reviewId)) return false;
  if (action === "read") return hasKeys(request, ["actor", "scope", "reviewId"]);
  return action === "start" && hasKeys(request, ["actor", "scope", "reviewId", "commit"]) && validProductionCommit(request.commit);
}

const digest = (action, request) => createHash("sha256").update(JSON.stringify([action, request])).digest("hex");

// IAM authorizes this exact numeric worker. The digest correlates request and receipt.
export function createProductionDeploymentWorker({ requireCurrentAccess, ...ports }) {
  if (typeof requireCurrentAccess !== "function") throw new TypeError("Current production access reader required");
  const deployments = createProductionDeployments(ports);
  return async function handle(event) {
    const { action, request, requestDigest } = event ?? {};
    if (!hasKeys(event, ["contract", "action", "request", "requestDigest"]) || event.contract !== contract ||
        !validRequest(action, request) || requestDigest !== digest(action, request)) {
      throw new Error("Invalid production deployment request");
    }
    const selected = Object.freeze({ ...request, scope: Object.freeze({ ...request.scope }) });
    const revalidate = () => requireCurrentAccess(selected, action);
    const result = await deployments[action]({ ...selected, revalidate });
    return { contract, action, requestDigest, result };
  };
}

export function createProductionDeploymentClient({ functionArn, accountId, invoke, allowStart = true }) {
  const match = typeof functionArn === "string" && versionedArn.exec(functionArn);
  if (!match || match[0] !== functionArn || match[1] !== accountId || typeof invoke !== "function") {
    throw new TypeError("Exact numeric Ohio production deployment worker required");
  }
  async function call(action, { actor, scope, reviewId, commit, operationId, expectedReleaseId, targetReleaseId, revalidate }) {
    if (await revalidate() !== true) return { status: 404 };
    const request = { actor, scope, ...(["read", "start"].includes(action) && { reviewId }), ...(action === "start" && { commit }),
      ...(action === "rollback" && { operationId, expectedReleaseId, targetReleaseId }) };
    if (!validRequest(action, request)) return { status: 404 };
    const requestDigest = digest(action, request);
    const response = await invoke(functionArn, { contract, action, request, requestDigest });
    const maxResponseBytes = ["discover", "lifecycle"].includes(action) ? 8_192 : 4_096;
    if (response?.StatusCode !== 200 || response.FunctionError || response.ExecutedVersion !== match[2] ||
        !(response.Payload instanceof Uint8Array) || response.Payload.byteLength > maxResponseBytes) return { status: 503 };
    const receipt = JSON.parse(Buffer.from(response.Payload).toString("utf8"));
    if (!hasKeys(receipt, ["contract", "action", "requestDigest", "result"]) || receipt.contract !== contract ||
        receipt.action !== action || receipt.requestDigest !== requestDigest) return { status: 503 };
    return receipt.result;
  }
  return {
    discover: request => call("discover", request),
    saved: request => call("saved", request),
    lifecycle: request => call("lifecycle", request),
    rollback: request => call("rollback", request),
    read: request => call("read", request),
    ...(allowStart === true && { start: request => call("start", request) }),
  };
}

export function createGitHubProductionDeploymentWorker({ requireCurrentAccess, readDecision, requestEvidence, openEvidenceReader,
  readAgentReviewEvidence, readCurrentRepository, readBinding, queryWork, readLifecycle, registerRollback,
  wakeProductionWork, productionWebsiteWorkflow, managedReleaseEvidence, clock }) {
  const { readDecision: readNativeDecision, ...records } = createProductionWorkRecords({ readBinding, queryWork });
  const releaseApp = managedReleaseEvidence ? createManagedGitHubReleaseApp(managedReleaseEvidence) : undefined;
  return createProductionDeploymentWorker({ requireCurrentAccess, readCurrentRepository: readCurrentRepository ?? releaseApp?.readCurrentRepository, clock, ...records,
    readLifecycle: readLifecycle ?? records.readLifecycle, registerRollback: registerRollback ?? records.registerRollback,
    wakeProductionWork: wakeProductionWork ?? (productionWebsiteWorkflow ? createProductionWebsiteWorkWake(productionWebsiteWorkflow) : undefined),
    readReview: createGitHubProductionReview({ readDecision: readDecision ?? readNativeDecision, requestEvidence,
      openEvidenceReader: openEvidenceReader ?? releaseApp?.openEvidenceReader,
      readAgentReviewEvidence, clock }),
  });
}
