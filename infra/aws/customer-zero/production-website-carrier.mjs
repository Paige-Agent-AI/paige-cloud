import { isDeepStrictEqual } from "node:util";
import { createGitHubWebsitePackageReader } from "../../../owner-view/aws-accounts/github-website-package.mjs";
import { createProductionStaticWebsitePublisher, createProductionStaticWebsiteRetainedCheck, createProductionStaticWebsiteRollback,
  createProductionStaticWebsiteStager } from "./production-static-website-publisher.mjs";
import { createProductionWebsiteAwsPorts } from "./production-website-aws.mjs";
import { createProductionWebsiteObserver } from "./production-website-observer.mjs";

export { createProductionWebsiteObserver } from "./production-website-observer.mjs";

const publisher = `SELECT CAST(private.run_github_production_website_publisher_v1(
  :mode,CAST(:tenant AS uuid),:project,:application,CAST(:operation AS uuid),CAST(:work AS uuid),
  CAST(:attempt AS integer),CAST(:arguments AS jsonb)) AS text)`;
export const websiteStagedReceiptSql = `SELECT CAST(private.access_github_production_website_publisher_staged_receipt_v1(
  :mode,CAST(:tenant AS uuid),:project,:application,CAST(:operation AS uuid),CAST(:work AS uuid),
  CAST(:attempt AS integer),CAST(:selection AS jsonb),CAST(:versions AS jsonb)) AS text) AS receipt`;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

// The fixed statement returns only after its original Work claim commits.
// Observation remains on the independent readback identity.
export function createProductionWebsiteCarrier({ target, job, cloudFormation, cloudFront, s3, observeCloudFormation, observeCloudFront,
  queryPublisher, queryObserver, releaseEvidence, readVerifiedPackage, verifyRetainedWebsite, observePublicFiles }) {
  if (typeof queryPublisher !== "function" || typeof job?.workId !== "string" ||
      typeof job.operationId !== "string" || !uuid.test(job.workId) || !uuid.test(job.operationId) ||
      !Number.isSafeInteger(job.attempt) || job.attempt < 1 || job.attempt > 2_147_483_647 ||
      !isDeepStrictEqual(job.scope, target?.scope)) {
    throw new TypeError("Protected website Work transport required");
  }
  const bound = structuredClone(target);
  const selectedJob = structuredClone(job);
  const { organization: tenant, project, application } = bound.scope;
  const query = (mode, args, signal) => signal.aborted ? null : queryPublisher(publisher, { mode, tenant, project, application,
    operation: selectedJob.operationId, work: selectedJob.workId, attempt: selectedJob.attempt,
    arguments: JSON.stringify(args) }, signal);
  const matchesJob = pointer => pointer?.workId === selectedJob.workId && pointer.attempt === selectedJob.attempt;
  const matchesSelection = selection => matchesJob(selection) && selection.operationId === selectedJob.operationId &&
    isDeepStrictEqual(selection.scope, selectedJob.scope) && isDeepStrictEqual(selection.target, bound);
  async function readAdmitted(mode, pointer, signal) {
    if (!matchesJob(pointer)) return null;
    const result = await query(mode, {}, signal);
    return result?.status === "reconcile" || (result?.status === "current" && matchesSelection(result.selection)) ? result : null;
  }
  const readPackage = readVerifiedPackage ?? createGitHubWebsitePackageReader({ ...releaseEvidence,
    async readPolicy(source, artifact, signal) {
      const policy = await releaseEvidence?.readPolicy(source, artifact, signal);
      return isDeepStrictEqual(policy?.scope, bound.scope) ? policy : null;
    },
  });
  const requireCurrentRelease = async (selection, signal) => matchesSelection(selection) &&
    (await query("current", { selection }, signal))?.status === "current";
  async function stagedReceipt(mode, selection, versions, signal) {
    if (!matchesSelection(selection) || selection.action !== "publish" || signal.aborted) return null;
    return queryPublisher(websiteStagedReceiptSql, { mode, tenant, project, application, operation: selectedJob.operationId,
      work: selectedJob.workId, attempt: selectedJob.attempt, selection: JSON.stringify(selection),
      versions: versions === null ? null : JSON.stringify(versions) }, signal);
  }
  const aws = createProductionWebsiteAwsPorts({ target: bound, cloudFormation, cloudFront, s3, requireCurrentRelease });
  const observation = [observeCloudFormation, observeCloudFront, queryObserver, observePublicFiles].some(port => port !== undefined)
    ? createProductionWebsiteObserver({ target: bound, cloudFormation: observeCloudFormation,
        cloudFront: observeCloudFront, queryObserver, observePublicFiles })
    : {};
  const verifyRetained = verifyRetainedWebsite ?? createProductionStaticWebsiteRetainedCheck({
    requireCurrentRelease, headObject: aws.headObject,
    readRelease: (selection, signal) => matchesSelection(selection) && query("read_retained", { selection }, signal),
  });
  const cases = {
    ...aws,
    async readExecution({ selection, changeSetId }, signal) {
      if (!matchesSelection(selection)) return "unavailable";
      const result = await query("read_execution", { selection, changeSetId }, signal);
      return ["prior", "unclaimed"].includes(result?.status) ? result.status : "unavailable";
    },
    async claimExecution({ selection, changeSetId, promotion }, signal) {
      if (!matchesSelection(selection) || signal.aborted || !promotion) return { status: "unavailable" };
      return await query("claim", { selection, changeSetId, promotion }, signal) ?? { status: "unknown" };
    },
  };
  return Object.freeze({
    publish: createProductionStaticWebsitePublisher({ ...cases, readAdmittedWork: (pointer, signal) => readAdmitted("read_publish", pointer, signal),
      reserveStage: (selection, signal) => matchesSelection(selection) && query("reserve_stage", { selection }, signal),
      readVerifiedPackage: readPackage,
      async readStagedRelease(selection, signal) {
        const receipt = await stagedReceipt("read", selection, null, signal);
        if (receipt?.status === "staged") return receipt;
        return isDeepStrictEqual(receipt, { status: "absent" }) ? receipt : null;
      },
      async recordStagedRelease(selection, receipt, signal) {
        const result = await stagedReceipt("record", selection, receipt.versions, signal);
        return isDeepStrictEqual(result, { status: "recorded" }) || isDeepStrictEqual(result, { status: "same" });
      },
      readPromotionGate: (selection, signal) => matchesSelection(selection) && selection.action === "publish"
        ? query("read_promotion", { selection }, signal) : null,
      requireCurrentRelease,
      stageObjects: createProductionStaticWebsiteStager({ ...aws, requireCurrentRelease }) }),
    rollback: createProductionStaticWebsiteRollback({ ...cases,
      readAdmittedRollback: (pointer, signal) => readAdmitted("read_rollback", pointer, signal),
      reserveRollback: (selection, signal) => matchesSelection(selection) && selection.action === "rollback"
        ? query("reserve_rollback", { selection }, signal) : null,
      verifyRetainedWebsite: verifyRetained, requireCurrentRelease }),
    ...observation,
  });
}
