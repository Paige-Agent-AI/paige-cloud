import { createGitHubProductionRunIngress, createGitHubProductionRunWorker } from "./github-production-run-ingress.mjs";
import { createGitHubProductionDeploymentWorker } from "./production-deployment-worker.mjs";
import { createProductionWebsiteEventFinalizer } from "../../infra/aws/customer-zero/production-website-run-evidence.mjs";
import { createManagedGitHubReleaseApp } from "./github-release-evidence-aws.mjs";
import { createGitHubCompletedRunPolicy } from "./github-production-completed-run-policy.mjs";

const workerArn = /^arn:aws:lambda:us-east-2:([0-9]{12}):function:[A-Za-z0-9_-]{1,64}:([1-9][0-9]{0,9})$/;
const productionAccess = `SELECT CAST(cloud_accounts.can_access_github_production_delivery_v1(
  CAST(:actor AS uuid),CAST(:tenant AS uuid),:project,:application,:action) AS text)`;
const deliveryBinding = `SELECT CAST(cloud_accounts.read_github_production_delivery_binding_v1(
  CAST(:actor AS uuid),CAST(:tenant AS uuid),:project,:application,CAST(:review AS uuid)) AS text)`;
const locateRun = `SELECT CAST(cloud_accounts.find_github_production_delivery_run_v1(
  :installation,:repository,:ref,:commit,:workflow,:run,:attempt) AS text)`;
const verifiedRun = `SELECT CAST(cloud_accounts.read_github_production_website_event_run_v1(
  CAST(:actor AS uuid),CAST(:tenant AS uuid),:project,:application,CAST(:review AS uuid),CAST(:operation AS uuid)) AS text)`;
const eventProject = `SELECT CAST(cloud_accounts.read_github_production_website_event_project_v1(
  :installation,:repository,:ref,:workflow) AS text)`;
const eventAgentRun = `SELECT CAST(cloud_accounts.read_github_production_website_event_agent_run_v1(
  :installation,:repository,:ref,:workflow,:commit,:run,:attempt,CAST(:policyRevision AS uuid),:pull,:head,:mergedAt) AS text)`;

function scopedArguments({ actor, scope }) {
  return { actor, tenant: scope.organization, project: scope.project, application: scope.application };
}

// queryAccounts and queryWork are operator-supplied named-statement ports on the
// same primary. Only the original Trust receipt reader supplies reviewer evidence.
export function createProductionGitHubAdmissionRuntime({ mode, functionArn, accountId, queryAccounts, queryWork,
  readAgentReviewEvidence, managedReleaseEvidence, productionWebsiteWorkflow, loadCompletedRunPolicy, completedRunResolution,
  recordCompletedRun, websiteFinalization }) {
  const pinned = typeof functionArn === "string" && workerArn.exec(functionArn);
  const loaderConfigured = typeof loadCompletedRunPolicy === "function";
  const resolutionConfigured = completedRunResolution !== undefined;
  if (!pinned || pinned[0] !== functionArn || pinned[1] !== accountId || !["event", "customer"].includes(mode) ||
      [queryAccounts, queryWork].some(port => typeof port !== "function") ||
      (readAgentReviewEvidence !== undefined && typeof readAgentReviewEvidence !== "function") ||
      (mode === "event" && (loaderConfigured === resolutionConfigured ||
        (resolutionConfigured && completedRunResolution?.readAuthorizedRun !== undefined &&
          typeof completedRunResolution.readAuthorizedRun !== "function") ||
        (typeof recordCompletedRun === "function") === (websiteFinalization !== undefined))) ||
      (mode === "customer" && (loadCompletedRunPolicy !== undefined || resolutionConfigured ||
        recordCompletedRun !== undefined || websiteFinalization !== undefined)) ||
      !managedReleaseEvidence || managedReleaseEvidence.accountId !== accountId ||
      !productionWebsiteWorkflow || productionWebsiteWorkflow.accountId !== accountId) {
    throw new TypeError("Production admission requires an exact numeric worker and original protected ports");
  }

  const requireCurrentAccess = async (selection, action = "start") => (mode === "event" || action !== "start") &&
    selection.scope?.environment === "production" &&
    await queryAccounts(productionAccess, { ...scopedArguments(selection), action }) === true;
  const shared = {
    requireCurrentAccess, queryWork, readAgentReviewEvidence, managedReleaseEvidence, productionWebsiteWorkflow,
    readBinding: selection => queryAccounts(deliveryBinding, { ...scopedArguments(selection), review: selection.reviewId }),
  };
  const loadRunPolicy = resolutionConfigured ? createGitHubCompletedRunPolicy({
    readEnrolledProject: ({ evidenceInstallationId, repositoryId, ref, workflowId }, signal) =>
      queryAccounts(eventProject, { installation: evidenceInstallationId, repository: repositoryId, ref, workflow: workflowId }, signal),
    readAuthorizedRun: completedRunResolution?.readAuthorizedRun ?? (({ project, run, merge }, signal) =>
      queryAccounts(eventAgentRun, { installation: run.evidenceInstallationId, repository: run.repositoryId, ref: run.ref,
        workflow: run.workflowId, commit: run.commit, run: run.runId, attempt: run.runAttempt,
        policyRevision: project.projectPolicyRevision, pull: merge.pullNumber, head: merge.head, mergedAt: merge.mergedAt }, signal)),
    openEvidenceReader: createManagedGitHubReleaseApp(managedReleaseEvidence).openEvidenceReader,
  }) : loadCompletedRunPolicy;

  const dispatch = mode === "customer" ? createGitHubProductionDeploymentWorker(shared) : createGitHubProductionRunWorker(
    createGitHubProductionRunIngress({ ...shared,
      loadCompletedRunPolicy: loadRunPolicy,
      recordCompletedRun: recordCompletedRun ?? createProductionWebsiteEventFinalizer({ ...websiteFinalization, queryAccounts }),
      readVerifiedWebsiteRun: selection => queryAccounts(verifiedRun, { ...scopedArguments(selection),
        review: selection.reviewId, operation: selection.operationId }),
      resolveReviewForRun: ({ evidenceInstallationId, repositoryId, ref, commit, workflowId, runId, runAttempt }) =>
        queryAccounts(locateRun, { installation: evidenceInstallationId, repository: repositoryId, ref, commit,
          workflow: workflowId, run: runId, attempt: runAttempt }),
    }),
  );

  return async function handle(event, context) {
    if (context?.invokedFunctionArn !== functionArn || context.functionVersion !== pinned[2]) {
      throw new Error("Production admission requires the pinned Lambda version");
    }
    return dispatch(event);
  };
}
