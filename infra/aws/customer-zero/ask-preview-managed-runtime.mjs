import { createHash } from "node:crypto";
import { CloudFormationClient, DescribeStackResourceCommand } from "@aws-sdk/client-cloudformation";
import { BatchGetProjectsCommand, CodeBuildClient, StartBuildCommand } from "@aws-sdk/client-codebuild";
import { BeginTransactionCommand, ExecuteStatementCommand, RDSDataClient, RollbackTransactionCommand } from "@aws-sdk/client-rds-data";
import { HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { AssumeRoleCommand, GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import { NodeHttpHandler } from "@smithy/node-http-handler";
import { createGitHubAppRepositoryAuthorization } from "../../../owner-view/aws-accounts/github-app-repository-authorization.mjs";
import { createAskPreviewBuildEffectRecords } from "./ask-preview-build-effect-records.mjs";
import { createAskPreviewCodeBuildStart } from "./ask-preview-codebuild-start.mjs";
import { createAskPreviewManagedBuild } from "./ask-preview-managed-build.mjs";

const account = "915087794461";
const region = "us-east-2";
const projectName = "paige-cloud-ask-preview-build-runner";
const senderRole = "paige-cloud-ask-preview-build-sender";
const senderArn = `arn:aws:iam::${account}:role/${senderRole}`;
const protectedArn = `arn:aws:lambda:${region}:${account}:function:paige-cloud-github-connect-approval-worker`;
const contract = "paige.cloud.ask-preview-build.v1";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const exactKeys = (value, keys) => value && !Array.isArray(value) && typeof value === "object" &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const unavailable = Object.freeze({ status: "unavailable" });

function signalWithin(parent, milliseconds) {
  const timeout = AbortSignal.timeout(milliseconds);
  return parent ? AbortSignal.any([parent, timeout]) : timeout;
}

export function createAskPreviewManagedRuntime({
  accountsClusterArn, workerCredentialArn, signingSecretArn, appId, clientId,
}, {
  rds = new RDSDataClient({ region, endpoint: "https://rds-data.us-east-2.amazonaws.com", maxAttempts: 1 }),
  secrets = new SecretsManagerClient({ region, endpoint: "https://secretsmanager.us-east-2.amazonaws.com", maxAttempts: 1 }),
  s3 = new S3Client({ region, endpoint: "https://s3.us-east-2.amazonaws.com", maxAttempts: 1 }),
  cloudformation = new CloudFormationClient({ region, endpoint: "https://cloudformation.us-east-2.amazonaws.com", maxAttempts: 1 }),
  codebuild = new CodeBuildClient({ region, endpoint: "https://codebuild.us-east-2.amazonaws.com", maxAttempts: 1 }),
  sts = new STSClient({ region, endpoint: "https://sts.us-east-2.amazonaws.com", maxAttempts: 1 }),
  httpHandler = new NodeHttpHandler({ connectionTimeout: 2_000, requestTimeout: 8_000 }),
  fetcher = fetch,
} = {}) {
  if (!/^arn:aws:rds:us-east-2:915087794461:cluster:[A-Za-z][A-Za-z0-9-]{0,62}$/.test(accountsClusterArn) ||
      !/^arn:aws:secretsmanager:us-east-2:915087794461:secret:paige-cloud-github-connect-approval-runtime-[A-Za-z0-9]{6}$/.test(workerCredentialArn) ||
      !/^arn:aws:secretsmanager:us-east-2:915087794461:secret:paige-cloud-github-app-signing-[A-Za-z0-9]{6}$/.test(signingSecretArn) ||
      !/^[1-9][0-9]{0,19}$/.test(appId) || !/^[A-Za-z0-9_.-]{8,100}$/.test(clientId)) {
    throw new TypeError("Exact Ask managed build configuration required");
  }
  const connection = { resourceArn: accountsClusterArn, secretArn: workerCredentialArn };
  const database = { ...connection, database: "paige_cloud" };

  async function queryOne(sql, values, signal, transactionId) {
    const parameters = Object.entries(values).map(([name, value]) => {
      if (value === null) return { name, value: { isNull: true } };
      if (typeof value === "string" || Number.isSafeInteger(value)) {
        return { name, value: { stringValue: String(value) } };
      }
      throw new Error("Invalid protected Work parameter");
    });
    const input = { ...database, sql, parameters, ...(transactionId ? { transactionId } : {}) };
    const result = await rds.send(new ExecuteStatementCommand(input), { abortSignal: signalWithin(signal, 4_000) });
    if (result?.$metadata?.attempts !== 1 || result.records?.length !== 1 ||
        result.records[0]?.length !== 1) throw new Error("Unconfirmed protected Work reply");
    const value = result.records[0][0];
    if (value?.isNull === true) return null;
    if (typeof value?.stringValue !== "string" || Buffer.byteLength(value.stringValue) > 8192) {
      throw new Error("Invalid protected Work reply");
    }
    return JSON.parse(value.stringValue);
  }

  async function openSendFence(action, outerSignal) {
    const sendSignal = signalWithin(outerSignal, 12_000);
    const started = await rds.send(new BeginTransactionCommand(database), { abortSignal: sendSignal });
    const transactionId = started?.transactionId;
    if (started?.$metadata?.attempts !== 1 || typeof transactionId !== "string" ||
        !transactionId || transactionId.length > 192) throw new Error("Protected Work transaction unconfirmed");
    try {
      const configured = await rds.send(new ExecuteStatementCommand({ ...database, transactionId,
        sql: "SET TRANSACTION ISOLATION LEVEL READ COMMITTED" }), { abortSignal: sendSignal });
      if (configured?.$metadata?.attempts !== 1) throw new Error("Protected Work isolation unconfirmed");
      return await action((sql, values, signal) => queryOne(sql, values,
        signal ? AbortSignal.any([signal, sendSignal]) : sendSignal, transactionId));
    } finally {
      // The fence only locks original authority. It has no pending mutation.
      // When cleanup is unknown the caller must use the original send receipt.
      const ended = await rds.send(new RollbackTransactionCommand({ ...connection, transactionId }),
        { abortSignal: AbortSignal.timeout(3_000) });
      if (ended?.$metadata?.attempts !== 1 || ended.transactionStatus !== "Transaction Rolled Back") {
        throw new Error("Protected Work fence cleanup unconfirmed");
      }
    }
  }

  async function issueSender(work, signal) {
    const session = "paige-work-" + work.operationId;
    const result = await sts.send(new AssumeRoleCommand({ RoleArn: senderArn,
      RoleSessionName: session, SourceIdentity: session, DurationSeconds: 900 }),
    { abortSignal: signalWithin(signal, 4_000) });
    const { AccessKeyId, SecretAccessKey, SessionToken, Expiration } = result?.Credentials ?? {};
    const arn = `arn:aws:sts::${account}:assumed-role/${senderRole}/${session}`;
    if (result?.$metadata?.attempts !== 1 || result.AssumedRoleUser?.Arn !== arn ||
        typeof result.AssumedRoleUser.AssumedRoleId !== "string" || !result.AssumedRoleUser.AssumedRoleId.endsWith(":" + session) ||
        result.SourceIdentity !== session ||
        ![AccessKeyId, SecretAccessKey, SessionToken].every(value => typeof value === "string" && value) ||
        !(Expiration instanceof Date) || Expiration.getTime() <= Date.now() + 15_000) return null;
    const caller = Object.freeze({ arn, principalId: result.AssumedRoleUser.AssumedRoleId,
      accessKeyIdSha256: createHash("sha256").update(AccessKeyId).digest("hex") });
    return Object.freeze({ caller, async getCredentials(fence) {
      if (fence.work.operationId !== work.operationId || fence.work.workId !== work.workId ||
          fence.work.attempt !== work.attempt || fence.work.markedVersion !== work.markedVersion) return null;
      return { accessKeyId: AccessKeyId, secretAccessKey: SecretAccessKey, sessionToken: SessionToken, expiration: Expiration };
    } });
  }

  return async function handler(event, context) {
    const version = context?.functionVersion;
    if (typeof version !== "string" || !/^[1-9][0-9]{0,9}$/.test(version) ||
        context.invokedFunctionArn !== protectedArn + ":" + version) {
      throw new Error("Immutable Ask Work runtime version required");
    }
    if (!exactKeys(event, ["contract", "phase", "actor", "operationId", "claim"]) || event.contract !== contract ||
        !["publish-source", "launch"].includes(event.phase) ||
        typeof event.actor !== "string" || !uuid.test(event.actor) ||
        typeof event.operationId !== "string" || !uuid.test(event.operationId)) return unavailable;
    const remaining = Math.min(65_000, context.getRemainingTimeInMillis() - 4_000);
    if (!Number.isFinite(remaining) || remaining <= 0) return unavailable;
    const signal = AbortSignal.timeout(remaining);
    try {
      const { actor, operationId, phase } = event;
      const claim = Object.freeze(structuredClone(event.claim));
      const records = createAskPreviewBuildEffectRecords({ queryOne, actor, claim });
      const work = await records.openWork(operationId, signal);
      if (work?.operationId !== operationId || work.organization !== claim.organization ||
          work.bindingId !== claim.bindingId || typeof work.workId !== "string" || !uuid.test(work.workId) ||
          typeof work.workVersion !== "string" || !/^[1-9][0-9]*$/.test(work.workVersion) ||
          !Number.isSafeInteger(work.attempt) || work.attempt < 1 || signal.aborted) return unavailable;
      const signer = await secrets.send(new GetSecretValueCommand({
        SecretId: signingSecretArn, VersionStage: "AWSCURRENT",
      }), { abortSignal: signalWithin(signal, 2_000) });
      if (signer?.$metadata?.attempts !== 1 || signer.ARN !== signingSecretArn ||
          !signer.VersionStages?.includes("AWSCURRENT") || typeof signer.SecretString !== "string" ||
          !signer.SecretString || signer.SecretString.length > 16_384) return unavailable;
      const authorizer = createGitHubAppRepositoryAuthorization({ appId, clientId, privateKey: signer.SecretString, fetcher });
      const run = createAskPreviewManagedBuild({
        queryOne, openSendFence, markWork: records.markWork, issueSender,
        readApprovedSource: authorizer.readApprovedSource, readCurrentRepository: authorizer,
        s3, HeadObjectCommand, PutObjectCommand,
        async proveAbsentSource({ Bucket, Key, ExpectedBucketOwner }, requestSignal) {
          const result = await s3.send(new ListObjectsV2Command({
            Bucket, Prefix: Key, MaxKeys: 1, ExpectedBucketOwner,
          }), { abortSignal: signalWithin(requestSignal, 4_000) });
          return result?.$metadata?.attempts === 1 && result.IsTruncated === false &&
            result.KeyCount === 0 && !result.Contents?.length;
        },
        async readRunner(_publication, requestSignal) {
          const response = await codebuild.send(new BatchGetProjectsCommand({ names: [projectName] }),
            { abortSignal: signalWithin(requestSignal, 4_000) });
          const project = response?.projects?.[0];
          if (response?.$metadata?.attempts !== 1 || response.projects?.length !== 1 ||
              response.projectsNotFound?.length || project?.name !== projectName) return null;
          const stack = await cloudformation.send(new DescribeStackResourceCommand({
            StackName: projectName, LogicalResourceId: "BuildRole",
          }), { abortSignal: signalWithin(requestSignal, 3_000) });
          const role = stack?.StackResourceDetail;
          const stackPrefix = `arn:aws:cloudformation:${region}:${account}:stack/${projectName}/`;
          if (stack?.$metadata?.attempts !== 1 || role?.StackName !== projectName ||
              typeof role.StackId !== "string" || !role.StackId.startsWith(stackPrefix) ||
              role.LogicalResourceId !== "BuildRole" || role.ResourceType !== "AWS::IAM::Role" ||
              !["CREATE_COMPLETE", "UPDATE_COMPLETE"].includes(role.ResourceStatus) ||
              typeof role.PhysicalResourceId !== "string" || !/^[A-Za-z0-9_+=,.@-]{1,64}$/.test(role.PhysicalResourceId)) return null;
          return { project, projectArn: project.arn, serviceRoleArn: `arn:aws:iam::${account}:role/${role.PhysicalResourceId}` };
        },
        buildStart: ports => createAskPreviewCodeBuildStart({
          ...ports, CodeBuildClient, StartBuildCommand, STSClient, GetCallerIdentityCommand, httpHandler, senderRole,
        }),
      });
      return await run({ actor, claim, work, phase }, signal);
    } catch {
      // Provider SDK exceptions and outbound messages can contain credentials.
      return unavailable;
    }
  };
}
