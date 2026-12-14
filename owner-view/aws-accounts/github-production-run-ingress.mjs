import { isGitHubDeploymentBranch } from "./github-deployment-events.mjs";
import { createGitHubProductionReview } from "./github-production-review.mjs";
import { createProductionDeployments, validProductionCommit } from "./production-deployments.mjs";
import { createProductionWorkRecords } from "./production-work-records.mjs";
import { createProductionWebsiteWorkWake } from "./production-website-job.mjs";
import { createManagedGitHubReleaseApp } from "./github-release-evidence-aws.mjs";
import { createHash } from "node:crypto";

const ids = ["repositoryId", "workflowId", "runId", "runAttempt"];
const runFields = [...ids, "ref", "commit"];
const evidenceFields = ["evidenceInstallationId", ...runFields];
const eventFields = ["deliveryId", "installationId", ...runFields];
const contract = "paige.cloud.github-production-run.v1";
const workerArn = /^arn:aws:lambda:us-east-2:([0-9]{12}):function:[A-Za-z0-9_-]{1,64}:([1-9][0-9]{0,9})$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const positiveId = /^[1-9][0-9]{0,15}$/;
const statuses = new Set(["accepted", "duplicate", "ineligible", "outcome_unknown"]);
const lookup = `SELECT CAST(paige_trust.find_github_production_workflow_review_v1(
  :installationId,:repositoryId,:ref,:commit,:workflowId,:runId,:runAttempt) AS text)`;

function matches(pattern, value) {
  return typeof value === "string" && pattern.exec(value)?.[0] === value;
}

function validEvent(event) {
  return matches(uuid, event?.deliveryId) && matches(positiveId, event.installationId) &&
    ids.every(field => matches(positiveId, event[field])) &&
    isGitHubDeploymentBranch(event.ref) && validProductionCommit(event.commit);
}

const requestDigest = event => createHash("sha256").update(JSON.stringify(eventFields.map(key => event[key]))).digest("hex");

export function createGitHubProductionRunLocator(queryWork) {
  if (typeof queryWork !== "function") throw new TypeError("Protected workflow review locator required");
  return async function locate({ evidenceInstallationId, repositoryId, ref, commit, workflowId, runId, runAttempt }) {
    // The delivery ID is transport metadata. A resend must locate the same Work.
    return queryWork(lookup, { installationId: evidenceInstallationId, repositoryId, ref, commit, workflowId, runId, runAttempt });
  };
}

// The caller verifies the GitHub signature before invoking this numeric worker.
// IAM permits invocation by that caller only. The digest correlates the reply.
export function createGitHubProductionRunWorker(acceptCompletedRun) {
  if (typeof acceptCompletedRun !== "function") throw new TypeError("Protected GitHub run ingress required");
  return async function handle(envelope) {
    const { event, digest } = envelope ?? {};
    if (envelope?.contract !== contract || !validEvent(event) || Object.keys(event).length !== eventFields.length ||
        requestDigest(event) !== digest) throw new Error("Invalid protected GitHub run request");
    const status = await acceptCompletedRun(Object.freeze({ ...event }));
    return { contract, digest, status: statuses.has(status) ? status : "outcome_unknown" };
  };
}

export function createGitHubProductionRunClient({ functionArn, accountId, invoke }) {
  const version = typeof functionArn === "string" && workerArn.exec(functionArn);
  if (!version || version[0] !== functionArn || version[1] !== accountId || typeof invoke !== "function") {
    throw new TypeError("Exact same-account production GitHub worker version required");
  }
  return async function acceptCompletedRun(event) {
    if (!validEvent(event)) return "ineligible";
    const selection = Object.fromEntries(eventFields.map(key => [key, event[key]]));
    const digest = requestDigest(selection);
    try {
      const response = await invoke(functionArn, { contract, event: selection, digest });
      if (response?.StatusCode !== 200 || response.FunctionError || response.ExecutedVersion !== version[2] ||
          !(response.Payload instanceof Uint8Array) || response.Payload.byteLength > 512) return "outcome_unknown";
      const receipt = JSON.parse(Buffer.from(response.Payload).toString("utf8"));
      return receipt?.contract === contract && receipt.digest === digest && statuses.has(receipt.status)
        ? receipt.status : "outcome_unknown";
    } catch {
      return "outcome_unknown";
    }
  };
}

// The resolver locates one independently retained review for the exact evidence
// installation and run, even on replay. It supplies the original actor and scope.
export function createGitHubProductionRunIngress({ resolveReviewForRun, requireCurrentAccess,
  readDecision, requestEvidence, openEvidenceReader, readAgentReviewEvidence, readCurrentRepository, readBinding, queryWork,
  wakeProductionWork, productionWebsiteWorkflow, managedReleaseEvidence, loadCompletedRunPolicy, recordCompletedRun,
  readVerifiedWebsiteRun, clock = Date.now }) {
  const locate = resolveReviewForRun ?? createGitHubProductionRunLocator(queryWork);
  const preparesDecision = loadCompletedRunPolicy !== undefined || recordCompletedRun !== undefined;
  if (typeof locate !== "function" || typeof requireCurrentAccess !== "function" ||
      (wakeProductionWork !== undefined && typeof wakeProductionWork !== "function") ||
      (readVerifiedWebsiteRun !== undefined && typeof readVerifiedWebsiteRun !== "function") ||
      (preparesDecision && [loadCompletedRunPolicy, recordCompletedRun, readVerifiedWebsiteRun]
        .some(port => typeof port !== "function"))) {
    throw new TypeError("Protected production event resolution and current authority required");
  }
  const { readDecision: readNativeDecision, ...records } = createProductionWorkRecords({
    readBinding, queryWork, websiteAdmission: typeof readVerifiedWebsiteRun === "function",
  });
  const wake = wakeProductionWork ?? (productionWebsiteWorkflow ? createProductionWebsiteWorkWake(productionWebsiteWorkflow) : undefined);
  const releaseApp = managedReleaseEvidence ? createManagedGitHubReleaseApp(managedReleaseEvidence) : undefined;
  const transport = openEvidenceReader ?? releaseApp?.openEvidenceReader;
  const verifyReview = createGitHubProductionReview({ readDecision: readDecision ?? readNativeDecision, requestEvidence,
    openEvidenceReader: transport, readAgentReviewEvidence, clock });
  const deployments = createProductionDeployments({ readCurrentRepository: readCurrentRepository ?? releaseApp?.readCurrentRepository, clock, ...records,
    async readReview(selection, run, operationId) {
      const proof = await verifyReview(selection, run);
      if (!readVerifiedWebsiteRun || proof?.status !== "current") return proof;
      if (proof.operationId !== operationId) return null;
      const selectedRun = Object.freeze({ ...selection, operationId, run });
      let website = await readVerifiedWebsiteRun(selectedRun);
      // A prior delivery can commit Trust before retaining the package. Allow
      // one verified completion when the current Accounts read proves absence.
      // A conflicting or uncertain read never reopens the finalizer.
      if (website?.status === "missing" && preparesDecision) {
        if (await requireCurrentAccess(selectedRun) !== true) return { status: "denied" };
        const completed = await recordCompletedRun({ selection: selectedRun, proof });
        if (completed === "denied") return { status: "denied" };
        if (completed !== "committed" && completed !== "same") return null;
        website = await readVerifiedWebsiteRun(selectedRun);
      }
      const cutoff = Math.min(Date.parse(proof.validUntil), Date.parse(website?.cutoff));
      if (!(Number.isFinite(cutoff) && cutoff > clock()) ||
          !runFields.every(key => website.source?.[key] === run[key])) return null;
      return Object.freeze({ ...proof, validUntil: new Date(cutoff).toISOString() });
    },
  });

  return async function acceptCompletedRun(event) {
    if (!validEvent(event)) return "ineligible";
    const run = Object.freeze({ evidenceInstallationId: event.installationId,
      ...Object.fromEntries(runFields.map(field => [field, event[field]])) });
    try {
      const lookup = Object.freeze({ ...run, deliveryId: event.deliveryId });
      let target = await locate(lookup);
      if (target?.status === "ineligible" && preparesDecision) {
        // The first completed run has no finalized Trust decision to locate.
        // The protected project policy selects the review evidence. Verify it
        // for this run and recover only through the original locator.
        const policy = await loadCompletedRunPolicy(run);
        if (policy?.status !== "current" ||
            ![policy.actor, policy.reviewId, policy.operationId, policy.scope?.organization].every(id => matches(uuid, id)) ||
            ![policy.scope?.project, policy.scope?.application].every(id => matches(slug, id)) ||
            policy.scope.environment !== "production" || evidenceFields.some(key => policy[key] !== run[key])) return "ineligible";
        const scope = Object.freeze(Object.fromEntries(["organization", "project", "application", "environment"]
          .map(key => [key, policy.scope[key]])));
        const selection = Object.freeze({ actor: policy.actor, reviewId: policy.reviewId, operationId: policy.operationId, scope, run });
        if (await requireCurrentAccess(selection) !== true) return "ineligible";
        const verify = createGitHubProductionReview({ readDecision: async () => policy, requestEvidence,
          openEvidenceReader: transport, readAgentReviewEvidence, clock });
        const proof = await verify(selection, run);
        if (proof?.status !== "current" || await requireCurrentAccess(selection) !== true) return "ineligible";
        const committed = await recordCompletedRun({ selection, proof });
        if (committed !== "committed" && committed !== "same") return committed === "denied" ? "ineligible" : "outcome_unknown";
        target = await locate(lookup);
        if (target?.status !== "current" || target.reviewId !== selection.reviewId || target.actor !== selection.actor ||
            target.operationId !== selection.operationId || Object.keys(scope).some(key => target.scope?.[key] !== scope[key])) {
          return "outcome_unknown";
        }
      }
      if (target?.status === "ineligible") return "ineligible";
      if (target?.status !== "current" || evidenceFields.some(field => target.run?.[field] !== run[field]) ||
          !matches(uuid, target.actor) || !matches(uuid, target.reviewId) || !matches(uuid, target.operationId) ||
          target.scope?.environment !== "production" || !matches(uuid, target.scope.organization) ||
          !matches(slug, target.scope.project) || !matches(slug, target.scope.application)) return "outcome_unknown";
      const { actor, reviewId, operationId } = target;
      const { organization, project, application, environment } = target.scope;
      const scope = Object.freeze({ organization, project, application, environment });
      const selection = Object.freeze({ actor, scope, reviewId, operationId, run });
      const result = await deployments.start({ actor, scope, reviewId, operationId, commit: run.commit,
        sourceRun: run, revalidate: () => requireCurrentAccess(selection) });
      if (result?.status === 404 || result?.status === 409) return "ineligible";
      if (![200, 202].includes(result?.status) || result.deployment?.operationId !== operationId ||
          !matches(uuid, result.deployment.workId)) return "outcome_unknown";
      // An interrupted wake is recovered on the same original Work. A wake
      // only makes the admitted Work visible to its worker, never sends it to AWS.
      if (wake && await wake(Object.freeze({ scope, operationId,
        workId: result.deployment.workId })) !== true) return "outcome_unknown";
      if (result.status === 202) return "accepted";
      return "duplicate";
    } catch {
      return "outcome_unknown";
    }
  };
}
