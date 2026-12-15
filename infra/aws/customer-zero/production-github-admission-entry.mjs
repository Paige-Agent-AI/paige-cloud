import { ExecuteStatementCommand, RDSDataClient } from "@aws-sdk/client-rds-data";
import { createProductionGitHubAdmissionRuntime } from "../../../owner-view/aws-accounts/production-github-admission-runtime.mjs";
import { createManagedGitHubReleaseApp } from "../../../owner-view/aws-accounts/github-release-evidence-aws.mjs";
import { readGitHubWebsiteArchive } from "../../../owner-view/aws-accounts/github-website-archive.mjs";
import { createProductionWebsiteEventFinalizer } from "./production-website-run-evidence.mjs";
import { createSignedAttemptVerifier } from "./production-website-release-evidence.mjs";
import { createManagedGitHubAttestationVerifier } from "./production-website-attestation-aws.mjs";

const region = "us-east-2";
const cluster = /^arn:aws:rds:us-east-2:([0-9]{12}):cluster:[A-Za-z][A-Za-z0-9-]{0,62}$/;
const secret = /^arn:aws:secretsmanager:us-east-2:([0-9]{12}):secret:[A-Za-z0-9/_+=.@-]{1,505}-[A-Za-z0-9]{6}$/;
const workerArn = /^arn:aws:lambda:us-east-2:([0-9]{12}):function:[A-Za-z0-9_-]{1,64}:([1-9][0-9]{0,9})$/;
const workflowArn = /^arn:aws:states:us-east-2:([0-9]{12}):stateMachine:[A-Za-z0-9_-]{1,65}:[1-9][0-9]{0,9}$/;
const fieldLimit = 8192;

const eventProject = `SELECT CAST(cloud_accounts.read_github_production_website_event_project_v1(
  :installation,:repository,:ref,:workflow) AS text)`;
const eventAgentRun = `SELECT CAST(cloud_accounts.read_github_production_website_event_agent_run_v1(
  :installation,:repository,:ref,:workflow,:commit,:run,:attempt,CAST(:policyRevision AS uuid),:pull,:head,:mergedAt) AS text)`;
const decisionRead = `SELECT CAST(paige_trust.read_github_production_website_decision_for_accounts_v1(
  CAST(:actor AS uuid),CAST(:tenant AS uuid),:project,:application,CAST(:review AS uuid),CAST(:operation AS uuid)) AS text)`;
const publishReview = `SELECT paige_trust.publish_github_production_website_review_for_accounts_v1(
  CAST(:grant AS uuid),CAST(:operation AS uuid),CAST(:actor AS uuid),CAST(:source AS jsonb),CAST(:approval AS jsonb),
  CAST(:cutoff AS timestamptz))`;

const rds = new RDSDataClient({ region, maxAttempts: 1 });
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const githubId = /^[1-9][0-9]{0,15}$/;
const commitId = /^[a-f0-9]{40}$/;
const sha256 = /^[a-f0-9]{64}$/;

let worker;
export async function handler(event, context) {
  try {
    const env = process.env;
    const { WEBSITE_CLUSTER_ARN: clusterArn, WEBSITE_ADMISSION_SECRET_ARN: credentialArn,
      GITHUB_RELEASE_APP_ID: appId, GITHUB_RELEASE_SOURCE_APP_ID: sourceAppId,
      GITHUB_RELEASE_CLIENT_ID: clientId, GITHUB_RELEASE_SIGNING_SECRET_ARN: signingSecretArn,
      WEBSITE_WORKFLOW_ARN: stateMachineArn, ADMISSION_MODE: mode, AWS_LAMBDA_FUNCTION_VERSION: version } = env;
    const account = cluster.exec(clusterArn ?? "")?.[1];
    if (!/^[0-9]{12}$/.test(account ?? "") || !/[1-9][0-9]{0,9}/.test(version ?? "") ||
        secret.exec(credentialArn ?? "")?.[1] !== account || !workflowArn.exec(stateMachineArn ?? "")?.[0] ||
        !["event", "customer"].includes(mode)) {
      throw new Error("Immutable admission configuration required");
    }
    const functionArn = `arn:aws:lambda:${region}:${account}:function:${env.AWS_LAMBDA_FUNCTION_NAME}:${version}`;

    const query = async (sql, params, signal) => {
      const bounded = AbortSignal.any([signal, AbortSignal.timeout(2_500)]);
      const parameters = Object.entries(params).map(([name, value]) => ({
        name, value: typeof value === "number" ? { longValue: value } : { stringValue: String(value) },
      }));
      const response = await rds.send(new ExecuteStatementCommand({ database: "paige_cloud",
        resourceArn: clusterArn, secretArn: credentialArn, sql, parameters }), { abortSignal: bounded });
      if (bounded.aborted || response?.records?.length !== 1 || response.records[0]?.length !== 1) return null;
      const field = response.records[0][0];
      if (field?.isNull === true) return null;
      if (field?.booleanValue !== undefined) return field.booleanValue;
      if (typeof field?.stringValue !== "string" || Buffer.byteLength(field.stringValue) > fieldLimit) return null;
      // The fixed finalizer statement returns a bare outcome word.
      if (sql.includes("finalize_github_production_website_event_v1(")) return field.stringValue;
      return JSON.parse(field.stringValue);
    };
    const scalar = async (sql, params, signal) => {
      const bounded = AbortSignal.any([signal, AbortSignal.timeout(2_500)]);
      const parameters = Object.entries(params).map(([name, value]) => ({ name, value: { stringValue: String(value) } }));
      const response = await rds.send(new ExecuteStatementCommand({ database: "paige_cloud",
        resourceArn: clusterArn, secretArn: credentialArn, sql, parameters }), { abortSignal: bounded });
      const field = response?.records?.[0]?.[0];
      return bounded.aborted || field?.booleanValue !== true ? false : true;
    };

    const managedReleaseEvidence = { accountId: account, signingSecretArn, appId, sourceAppId, clientId };
    const managed = createManagedGitHubReleaseApp(managedReleaseEvidence);
    const verifyAttestation = createManagedGitHubAttestationVerifier();
    const verifyAttemptUpload = createSignedAttemptVerifier({ openEvidenceReader: managed.openEvidenceReader,
      verifyAttestation });

    async function loadPackagePolicy(selection, signal) {
      const { run } = selection;
      const enrolled = await query(eventProject, { installation: run.evidenceInstallationId,
        repository: run.repositoryId, ref: run.ref, workflow: run.workflowId }, signal);
      if (!enrolled || enrolled.status !== "current" || enrolled.scope?.environment !== "production") return null;
      const cutoff = Math.min(Date.parse(enrolled.validUntil), Date.parse(selection.validUntil ?? enrolled.validUntil));
      if (!(Number.isFinite(cutoff) && cutoff > Date.now())) return null;
      return Object.freeze({ ...enrolled, ...run, status: "current", scope: selection.scope,
        actor: selection.actor, reviewId: selection.reviewId, operationId: selection.operationId,
        validUntil: new Date(cutoff).toISOString(), staticOnly: true });
    }

    async function loadAuthorizedDecision(selection, signal) {
      return query(decisionRead, { actor: selection.actor, tenant: selection.scope.organization,
        project: selection.scope.project, application: selection.scope.application,
        review: selection.reviewId, operation: selection.operationId }, signal);
    }

    const finalizer = createProductionWebsiteEventFinalizer({ queryAccounts: query,
      loadPackagePolicy, loadAuthorizedDecision, openEvidenceReader: managed.openEvidenceReader, verifyAttemptUpload,
      unpackWebsite: readGitHubWebsiteArchive });

    async function recordCompletedRun({ selection, proof }, signal) {
      const verified = proof?.verifiedDecision;
      const approval = verified?.approval;
      if (!verified || !uuid.test(verified.grantId ?? "") || !approval || !uuid.test(approval.reviewId ?? "") ||
          !sha256.test(proof.reviewEvidenceSha256 ?? "") || !sha256.test(proof.ciEvidenceSha256 ?? "") ||
          !uuid.test(selection.operationId) || !uuid.test(selection.reviewId) || !uuid.test(selection.actor)) return "denied";
      const scope = selection.scope;
      const source = { organization: scope.organization, project: scope.project, application: scope.application,
        environment: "production", bindingId: proof.bindingId, installationId: proof.installationId,
        repositoryId: proof.repositoryId, ref: proof.ref, commit: proof.commit };
      const published = await scalar(publishReview, { grant: verified.grantId, operation: selection.operationId,
        actor: selection.actor, source: JSON.stringify(source),
        approval: JSON.stringify({ ...approval, reviewEvidenceSha256: proof.reviewEvidenceSha256,
          ciEvidenceSha256: proof.ciEvidenceSha256 }), cutoff: proof.validUntil },
      signal ?? AbortSignal.timeout(2_500));
      if (!published) return "denied";
      return finalizer({ selection, proof }, signal);
    }

    worker ??= createProductionGitHubAdmissionRuntime({ mode, functionArn, accountId: account,
      queryAccounts: query, queryWork: query,
      managedReleaseEvidence, productionWebsiteWorkflow: { stateMachineArn, accountId: account },
      completedRunResolution: mode === "event" ? {} : undefined,
      ...(mode === "event" && { recordCompletedRun }),
    });
    return await worker(event, context);
  } catch {
    throw new Error("Protected production admission unavailable");
  }
}
