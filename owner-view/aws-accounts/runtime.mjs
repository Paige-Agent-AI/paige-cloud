import { readFileSync } from "node:fs";
import { workloadReleaseLimit } from "./workload-releases.mjs";
import { S3Client } from "@aws-sdk/client-s3";
import { createAccountHandler } from "./handler.mjs";
import { createCognitoIdentity } from "./cognito-identity.mjs";
import { createAccountRecords } from "./account-records.mjs";
import { createWorkloadObservation, parseInspectionScope, parseInspectionRecoveryPoint } from "./workload-observation.mjs";
import { createPrivatePreviewRelease, parsePrivatePreviewGrants } from "./private-preview-release.mjs";
import { createPreviewAgentAuthentication } from "./private-preview-agent.mjs";
import { privatePreviewStorage } from "./private-preview-storage.mjs";
import { createEngineeringAgentAccess } from "./engineering-agent.mjs";
import { createEngineeringAgentRenewal } from "./engineering-agent-renewal.mjs";
import { createSourceAdmissionPreparationClient } from "./source-admission-preparation-client.mjs";
import { createDeliverySetupClient } from "./delivery-setup-client.mjs";

const {
  CLOUD_SITE_ORIGIN, CLOUD_EVALUATORS, CLOUD_ENROLLMENT_MODE, CLOUD_EDGE_KEY, COGNITO_USER_POOL_ID, COGNITO_CLIENT_ID,
  CLOUD_DB_CLUSTER_ARN, CLOUD_DB_RUNTIME_SECRET_ARN, CLOUD_DB_NAME,
  CLOUD_INSPECTION_SCOPE, CLOUD_INSPECTION_ALIAS, CLOUD_INSPECTION_RECOVERY_POINT, CLOUD_RELEASE_INVENTORY_ENABLED,
  CLOUD_DELIVERY_SETUP_FUNCTION_ARN
} = process.env;
if (!CLOUD_EDGE_KEY) throw new Error("The Cloud edge key is required");

const records = createAccountRecords({
  resourceArn: CLOUD_DB_CLUSTER_ARN, secretArn: CLOUD_DB_RUNTIME_SECRET_ARN, database: CLOUD_DB_NAME
});
let workloadObservation;
let engineeringAgentAccess;
const engineeringAgentConnectionsEnabled = process.env.CLOUD_ENGINEERING_AGENT_CONNECTIONS_ENABLED === "true";
const renewableEnabled = engineeringAgentConnectionsEnabled && process.env.CLOUD_ENGINEERING_AGENT_RENEWAL_ENABLED === "true";
if (process.env.CLOUD_ENGINEERING_AGENTS_ENABLED === "true") {
  const { decideGovernedExecution } = await import("./canonical-spine/governedExecution.mjs");
  engineeringAgentAccess = createEngineeringAgentAccess({
    records, decide: decideGovernedExecution, signingSecret: CLOUD_EDGE_KEY, renewableEnabled
  });
}
const engineeringAgentRenewal = engineeringAgentAccess && renewableEnabled
  ? createEngineeringAgentRenewal({ records, grantIssuer: engineeringAgentAccess, issuer: CLOUD_SITE_ORIGIN })
  : undefined;
let deliverySetup;
if (CLOUD_DELIVERY_SETUP_FUNCTION_ARN) {
  const { InvokeCommand, LambdaClient } = await import("@aws-sdk/client-lambda");
  const lambda = new LambdaClient({ maxAttempts: 1 });
  try {
    deliverySetup = createDeliverySetupClient({
      functionArn: CLOUD_DELIVERY_SETUP_FUNCTION_ARN,
      invoke: ({ functionArn, event }) => lambda.send(new InvokeCommand({
        FunctionName: functionArn, InvocationType: "RequestResponse", Payload: Buffer.from(JSON.stringify(event))
      }), { abortSignal: AbortSignal.timeout(5500) })
    });
  } catch {
    console.error("Protected delivery setup is disabled because its configuration could not be validated");
  }
}
let sourceAdmissionPreparation;
if (process.env.CLOUD_SOURCE_PREPARATION_FUNCTION_ARN) {
  const { InvokeCommand, LambdaClient } = await import("@aws-sdk/client-lambda");
  const lambda = new LambdaClient({ maxAttempts: 1 });
  try {
    sourceAdmissionPreparation = createSourceAdmissionPreparationClient({
      functionArn: process.env.CLOUD_SOURCE_PREPARATION_FUNCTION_ARN,
      invoke: ({ functionArn, event }) => lambda.send(new InvokeCommand({
        FunctionName: functionArn, InvocationType: "RequestResponse", Payload: Buffer.from(JSON.stringify(event))
      }), { abortSignal: AbortSignal.timeout(5500) })
    });
  } catch {
    console.error("Protected source preparation is disabled because its configuration could not be validated");
  }
}
if (CLOUD_INSPECTION_ALIAS) {
  const scope = parseInspectionScope(CLOUD_INSPECTION_SCOPE);
  const { decideGovernedExecution } = await import("./canonical-spine/governedExecution.mjs");
  const { GetAliasCommand, InvokeCommand, LambdaClient, ListVersionsByFunctionCommand } = await import("@aws-sdk/client-lambda");
  const lambda = new LambdaClient({ maxAttempts: 1 });
  let readReleases;
  if (CLOUD_RELEASE_INVENTORY_ENABLED === "true") {
    const aliasArn = CLOUD_INSPECTION_ALIAS;
    if (!aliasArn.endsWith(":live")) throw new Error("Release inventory requires a qualified live alias");
    const functionArn = aliasArn.slice(0, -":live".length);
    readReleases = async () => {
      const options = { abortSignal: AbortSignal.timeout(4500) };
      const readAlias = () => lambda.send(new GetAliasCommand({ FunctionName: functionArn, Name: "live" }), options);
      const before = await readAlias();
      const versions = await lambda.send(new ListVersionsByFunctionCommand({
        FunctionName: functionArn, MaxItems: workloadReleaseLimit
      }), options);
      const after = await readAlias();
      return { before, versions, after };
    };
  }
  workloadObservation = createWorkloadObservation({
    scope,
    aliasArn: CLOUD_INSPECTION_ALIAS,
    readReleases,
    recoveryPoint: parseInspectionRecoveryPoint(CLOUD_INSPECTION_RECOVERY_POINT),
    decide: decideGovernedExecution,
    reserve: records.reserveInspection,
    invoke: args => lambda.send(new InvokeCommand({
      FunctionName: CLOUD_INSPECTION_ALIAS,
      InvocationType: "RequestResponse",
      LogType: "Tail",
      Payload: Buffer.from(JSON.stringify(args))
    }), { abortSignal: AbortSignal.timeout(4500) })
  });
}

const { CLOUD_PREVIEW_TARGET, CLOUD_PREVIEW_GRANTS, CLOUD_PREVIEW_BUCKET, CLOUD_PREVIEW_AGENT_GRANT } = process.env;
let privatePreviewRelease;
let privatePreviewAgent;
if (CLOUD_PREVIEW_TARGET) {
  try {
    if (!CLOUD_PREVIEW_BUCKET) throw new Error("Private Preview bucket is required");
    const grants = parsePrivatePreviewGrants(CLOUD_PREVIEW_TARGET, CLOUD_PREVIEW_GRANTS);
    if (CLOUD_PREVIEW_AGENT_GRANT) {
      try {
        const configured = createPreviewAgentAuthentication({ origin: CLOUD_SITE_ORIGIN, target: CLOUD_PREVIEW_TARGET,
          configuration: CLOUD_PREVIEW_AGENT_GRANT });
        const sponsor = grants.find(grant => grant.account === configured.sponsor && grant.actions.includes("publish"));
        if (!sponsor?.reviewedArtifacts.length || grants.some(grant => grant.account === configured.id)) {
          throw new Error("Preview agent requires a distinct identity and reviewed artifacts");
        }
        grants.push({ ...sponsor, account: configured.id, kind: "agent", expiresAt: configured.expiresAt,
          actions: ["metadata", "publish", "rollback"] });
        privatePreviewAgent = configured;
      } catch {
        console.error("The private Preview agent grant could not be validated");
      }
    }
    privatePreviewRelease = createPrivatePreviewRelease({
      grants,
      store: privatePreviewStorage(new S3Client({}), CLOUD_PREVIEW_BUCKET)
    });
  } catch {
    console.error("Private Preview is disabled because its configuration could not be validated");
  }
}

export const handler = createAccountHandler({
  origin: CLOUD_SITE_ORIGIN,
  edgeKey: CLOUD_EDGE_KEY,
  consoleHtml: readFileSync(new URL("./mission-control.html", import.meta.url), "utf8"),
  evaluatorEmails: (CLOUD_EVALUATORS ?? "").split(",").filter(Boolean),
  enrollmentMode: CLOUD_ENROLLMENT_MODE,
  identity: createCognitoIdentity({
    userPoolId: COGNITO_USER_POOL_ID, clientId: COGNITO_CLIENT_ID
  }),
  records,
  workloadObservation,
  privatePreviewRelease,
  privatePreviewAgent,
  engineeringAgentAccess,
  engineeringAgentConnectionsEnabled,
  engineeringAgentRenewal,
  sourceAdmissionPreparation,
  deliverySetup
});
