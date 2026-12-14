import { ExecuteStatementCommand, RDSDataClient } from "@aws-sdk/client-rds-data";
import { createManagedGitHubReleaseApp } from "../../../owner-view/aws-accounts/github-release-evidence-aws.mjs";
import { createGitHubProductionReviewReceiver } from "../../../owner-view/aws-accounts/github-production-review-receiver.mjs";

const region = "us-east-2";
const cluster = /^arn:aws:rds:us-east-2:([0-9]{12}):cluster:[A-Za-z][A-Za-z0-9-]{0,62}$/;
const secret = /^arn:aws:secretsmanager:us-east-2:([0-9]{12}):secret:[A-Za-z0-9/_+=.@-]{1,505}-[A-Za-z0-9]{6}$/;
const api = /^[a-z0-9]{10}$/;
const roleId = /^AROA[A-Z0-9]{17}$/;
const roleName = /^[\w+=,.@-]{1,64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

const targetRead = `SELECT CAST(cloud_accounts.read_github_production_review_target_v1(
  :repositoryId,:pull,:head,:tree) AS text)`;
const grantRead = `SELECT CAST(paige_trust.read_github_production_reviewer_grant_for_accounts_v1(
  CAST(:tenant AS uuid),:project,:application,CAST(:review AS uuid),:class,CAST(:actor AS uuid),:role) AS text)`;
const headWrite = `SELECT paige_trust.record_github_production_head_review_for_accounts_v1(
  CAST(:grant AS uuid),CAST(:tenant AS uuid),CAST(:review AS uuid),CAST(:head AS jsonb),:class,
  CAST(:actor AS uuid),:role,:decision,CAST(:observed AS timestamptz))`;
const fieldLimit = 8192;

const rds = new RDSDataClient({ region, maxAttempts: 1 });

export async function handler(event, context) {
  try {
    const { WEBSITE_CLUSTER_ARN: clusterArn, WEBSITE_ADMISSION_SECRET_ARN: secretArn,
      ACCOUNTS_API_ID: apiId, REVIEWER_CODER_ROLE_ID: coderRoleId, REVIEWER_CODER_ROLE_NAME: coderRoleName,
      REVIEWER_CODER_ACTOR: coderActor, REVIEWER_RIA_ROLE_ID: riaRoleId, REVIEWER_RIA_ROLE_NAME: riaRoleName,
      REVIEWER_RIA_ACTOR: riaActor, GITHUB_RELEASE_APP_ID: appId, GITHUB_RELEASE_SOURCE_APP_ID: sourceAppId,
      GITHUB_RELEASE_CLIENT_ID: clientId, GITHUB_RELEASE_SIGNING_SECRET_ARN: signingSecretArn,
      AWS_LAMBDA_FUNCTION_VERSION: version } = process.env;
    const account = cluster.exec(clusterArn ?? "")?.[1];
    if (!/^[0-9]{12}$/.test(account ?? "") || !/[1-9][0-9]{0,9}/.test(version ?? "") ||
        secret.exec(secretArn ?? "")?.[1] !== account || !api.test(apiId ?? "") ||
        ![coderRoleId, riaRoleId].every(value => roleId.test(value ?? "")) ||
        ![coderRoleName, riaRoleName].every(value => roleName.test(value ?? "")) ||
        ![coderActor, riaActor].every(value => uuid.test(value ?? ""))) {
      throw new Error("Immutable review receiver configuration required");
    }
    const managedReleaseEvidence = createManagedGitHubReleaseApp({ accountId: account,
      signingSecretArn, appId, sourceAppId, clientId });

    async function query(sql, params, signal) {
      const bounded = AbortSignal.any([signal, AbortSignal.timeout(2_500)]);
      const parameters = Object.entries(params).map(([name, value]) => ({ name, value: { stringValue: value } }));
      const response = await rds.send(new ExecuteStatementCommand({ database: "paige_cloud", resourceArn: clusterArn,
        secretArn, sql, parameters }), { abortSignal: bounded });
      if (bounded.aborted || response?.records?.length !== 1 || response.records[0]?.length !== 1) return null;
      const field = response.records[0][0];
      if (field?.isNull === true) return null;
      if (typeof field?.stringValue !== "string" || Buffer.byteLength(field.stringValue) > fieldLimit) return null;
      return JSON.parse(field.stringValue);
    }

    const receive = createGitHubProductionReviewReceiver({
      accountId: account, apiId, stage: "$default",
      functionArn: `arn:aws:lambda:${region}:${account}:function:paige-cloud-production-github-review:${version}`,
      reviewers: {
        coder: { roleId: coderRoleId, roleName: coderRoleName, actor: coderActor },
        ria: { roleId: riaRoleId, roleName: riaRoleName, actor: riaActor },
      },
      openEvidenceReader: managedReleaseEvidence.openEvidenceReader,
      async readEnrolledTarget(key, subject, signal) {
        const target = await query(targetRead, { repositoryId: key.repositoryId, pull: key.pullNumber,
          head: key.head, tree: key.tree }, signal);
        if (!target || target.status !== "current") return null;
        const grant = await query(grantRead, { tenant: target.scope.organization, project: target.scope.project,
          application: target.scope.application, review: key.reviewId, class: subject.reviewerClass,
          actor: subject.reviewerActor, role: subject.reviewerRoleId }, signal);
        if (!grant || grant.status !== "current") return null;
        return Object.freeze({ ...target, ...key, reviewerGrant: grant, validUntil: grant.validUntil,
          evidenceInstallationId: target.installationId, connectionMode: "unified" });
      },
      async recordOriginalDecision(decision) {
        const head = Object.freeze({ organization: decision.scope.organization, project: decision.scope.project,
          application: decision.scope.application, environment: "production", bindingId: decision.bindingId,
          repositoryId: decision.repositoryId, ref: decision.ref, pullNumber: decision.pullNumber,
          head: decision.head, tree: decision.tree, authorActor: decision.authorActor });
        const outcome = await query(headWrite, { grant: decision.reviewerGrantId, tenant: decision.scope.organization,
          review: decision.reviewId, head: JSON.stringify(head), class: decision.reviewerClass,
          actor: decision.reviewerActor, role: decision.reviewerRoleId, decision: decision.decision,
          observed: decision.observedAt }, AbortSignal.timeout(2_500));
        return ["recorded", "same"].includes(outcome) ? outcome : "denied";
      },
    });
    return await receive(event, context);
  } catch {
    return { statusCode: 503, headers: { "cache-control": "no-store" }, body: "" };
  }
}
