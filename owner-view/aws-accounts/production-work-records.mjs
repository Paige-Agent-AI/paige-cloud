const readNative = `SELECT CAST(private.read_github_production_delivery_status_v1(
  CAST(:actor AS uuid),CAST(:reviewId AS uuid),CAST(:organization AS uuid),CAST(:nativeActor AS uuid),
  CAST(:operationId AS uuid),CAST(:source AS jsonb)) AS text)`;
const readWebsite = `SELECT CAST(private.read_github_production_website_event_work_v1(
  CAST(:actor AS uuid),CAST(:reviewId AS uuid),CAST(:organization AS uuid),CAST(:nativeActor AS uuid),
  CAST(:operationId AS uuid),CAST(:source AS jsonb)) AS text)`;
const registerNative = `SELECT CAST(private.register_github_production_reviewed_work_v1(
  CAST(:actor AS uuid),CAST(:reviewId AS uuid),CAST(:operationId AS uuid),CAST(:claim AS jsonb),
  :reviewEvidenceSha256,:ciEvidenceSha256,CAST(:validUntil AS timestamptz)) AS text)`;
const registerWebsite = `SELECT CAST(private.register_github_production_website_event_work_v1(
  CAST(:actor AS uuid),CAST(:reviewId AS uuid),CAST(:operationId AS uuid),CAST(:claim AS jsonb),
  :reviewEvidenceSha256,:ciEvidenceSha256,CAST(:validUntil AS timestamptz)) AS text)`;
const discoverNative = `SELECT CAST(cloud_accounts.read_github_production_deployable_reviews_v1(
  CAST(:actor AS uuid),CAST(:organization AS uuid),:project,:application) AS text)`;
const evidencePolicyNative = `SELECT CAST(cloud_accounts.read_github_production_evidence_policy_v1(
  CAST(:actor AS uuid),CAST(:organization AS uuid),:project,:application,CAST(:reviewId AS uuid)) AS text)`;
const savedNative = `SELECT CAST(private.list_github_production_saved_deliveries_v1(
  CAST(:actor AS uuid),CAST(:organization AS uuid),:project,:application) AS text)`;
const lifecycleNative = `SELECT CAST(private.read_github_production_website_lifecycle_v1(
  CAST(:organization AS uuid),:project,:application) AS text)`;
const rollbackNative = `SELECT CAST(private.register_github_production_website_rollback_v1(
  CAST(:actor AS uuid),CAST(:organization AS uuid),:project,:application,CAST(:operationId AS uuid),
  CAST(:expectedReleaseId AS uuid),CAST(:targetReleaseId AS uuid)) AS text)`;

const sourceKeys = ["organization", "project", "application", "environment", "bindingId", "installationId",
  "repositoryId", "ref", "commit"];
const scopeKeys = sourceKeys.slice(0, 4);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const positiveInteger = /^[1-9][0-9]{0,18}$/;
const unknown = Object.freeze({ status: "unknown" });

function matches(pattern, value) {
  return typeof value === "string" && pattern.exec(value)?.[0] === value;
}

function validBinding(binding, selection) {
  const { source } = binding;
  return selection.scope?.environment === "production" && binding.actor === selection.actor &&
    binding.reviewId === selection.reviewId && matches(uuid, binding.nativeActor) && matches(uuid, binding.operationId) &&
    source && Object.keys(source).length === sourceKeys.length && sourceKeys.every(key => typeof source[key] === "string") &&
    scopeKeys.every(key => source[key] === selection.scope[key]);
}

function buildState(result) {
  if (result.dispatchMarked) return ["built", "failed"].includes(result.buildState) ? result.buildState : "unconfirmed";
  return result.workStatus === "claimed" ? "queued" : "unconfirmed";
}

function validNativeWork(record) {
  return record?.status === "found" && matches(uuid, record.reviewId) && matches(uuid, record.operationId) &&
    matches(uuid, record.workId) && matches(positiveInteger, record.workVersion) &&
    Number.isSafeInteger(record.attempt) && record.attempt > 0 && typeof record.dispatchMarked === "boolean";
}

// queryWork uses a private function-only carrier scoped to the original Work
// owner. readBinding resolves the same admitted review on the serving primary.
export function createProductionWorkRecords({ readBinding, queryWork, websiteAdmission = false }) {
  if (typeof readBinding !== "function" || typeof queryWork !== "function") {
    throw new TypeError("Production Work requires the protected binding and native query ports");
  }

  async function readDeployableReviews({ actor, scope }) {
    if (scope.environment !== "production") return { status: "denied" };
    const { organization, project, application } = scope;
    const result = await queryWork(discoverNative, { actor, organization, project, application });
    if (result?.actor !== actor || result.organization !== organization || result.project !== project ||
        result.application !== application) return unknown;
    return { status: "found", actor, scope, reviews: result.reviews };
  }

  async function readDecision({ actor, scope, reviewId }) {
    if (scope.environment !== "production") return { status: "denied" };
    const { organization, project, application } = scope;
    return queryWork(evidencePolicyNative, { actor, organization, project, application, reviewId });
  }

  async function readSavedDeliveries({ actor, scope }) {
    if (scope.environment !== "production") return { status: "denied" };
    const { organization, project, application } = scope;
    const result = await queryWork(savedNative, { actor, organization, project, application });
    if (!Array.isArray(result) || result.length > 8 || !result.every(validNativeWork)) return unknown;
    const deliveries = result.map(row => ({
      reviewId: row.reviewId, operationId: row.operationId, workId: row.workId,
      commit: row.commit, state: buildState(row),
    }));
    return { status: "found", actor, scope, deliveries };
  }

  async function readLifecycle({ actor, scope }) {
    if (scope.environment !== "production") return { status: "denied" };
    // The numeric production worker checks the same Accounts access both
    // before and after the confined Work read.
    const { organization, project, application } = scope;
    const deployment = await queryWork(lifecycleNative, { organization, project, application });
    return deployment ? { status: "found", actor, scope, deployment } : unknown;
  }

  async function registerRollback({ actor, scope, operationId, expectedReleaseId, targetReleaseId }) {
    if (scope.environment !== "production") return { status: "denied" };
    const { organization, project, application } = scope;
    return await queryWork(rollbackNative, { actor, organization, project, application, operationId,
      expectedReleaseId, targetReleaseId }) ?? unknown;
  }

  async function readWork(selection) {
    const binding = await readBinding(selection);
    if (binding?.status === "denied") return { status: "denied" };
    if (binding?.status !== "current" || !validBinding(binding, selection)) return unknown;
    const { actor, reviewId, scope } = selection;
    const result = await queryWork(websiteAdmission ? readWebsite : readNative, { actor, reviewId, organization: scope.organization, nativeActor: binding.nativeActor,
      operationId: binding.operationId, source: JSON.stringify(binding.source) });
    if (result?.status === "absent") return { status: "absent" };
    if (!validNativeWork(result) || result.reviewId !== reviewId || result.operationId !== binding.operationId ||
        result.commit !== binding.source.commit) return unknown;

    return { status: "found", work: { actor, reviewId, scope, operationId: result.operationId,
      workId: result.workId, commit: result.commit, state: buildState(result) } };
  }

  async function registerWork(approved) {
    const { actor, scope, reviewId, operationId, reviewEvidenceSha256, ciEvidenceSha256, validUntil } = approved;
    const selection = { actor, scope, reviewId };
    const binding = await readBinding(selection);
    if (binding?.status === "denied") return { status: "denied" };
    if (binding?.status !== "current" || !validBinding(binding, selection)) return unknown;
    const { source, grantId, grantGeneration } = binding;
    if (binding.operationId !== operationId || !matches(uuid, grantId) || !matches(positiveInteger, grantGeneration) ||
        sourceKeys.slice(scopeKeys.length).some(key => source[key] !== approved[key])) return { status: "changed" };

    const result = await queryWork(websiteAdmission ? registerWebsite : registerNative, { actor, reviewId, operationId,
      claim: JSON.stringify({ ...source, grantId, grantGeneration }), reviewEvidenceSha256, ciEvidenceSha256, validUntil });
    const receipt = result?.receipt;
    if (!["accepted", "duplicate"].includes(result?.status) || receipt?.operationId !== operationId ||
        receipt.organization !== scope.organization || receipt.bindingId !== source.bindingId ||
        !matches(uuid, receipt.workId) || !matches(positiveInteger, receipt.workVersion) ||
        !Number.isSafeInteger(receipt.attempt) || receipt.attempt < 1) return unknown;
    if (result.status === "accepted" && receipt.workVersion === "1" && receipt.attempt === 1) {
      return { status: "accepted", work: { actor, scope, reviewId, operationId, workId: receipt.workId, commit: source.commit, state: "queued" } };
    }
    const saved = await readWork(selection);
    return saved.status === "found" && saved.work.workId === receipt.workId ? { status: "duplicate", work: saved.work } : unknown;
  }

  return { readDeployableReviews, readDecision, readSavedDeliveries, readLifecycle, registerRollback, readWork, registerWork };
}
