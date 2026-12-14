import { ExecuteStatementCommand, RDSDataClient } from "@aws-sdk/client-rds-data";
import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { createGitHubAppRepositoryAuthorization } from "./github-app-repository-authorization.mjs";
import { createGitHubConnectApprovalRecords } from "./github-connect-approval-records.mjs";
import { createProtectedGitHubConnectApprovalWorker } from "./protected-github-connect-approval-worker.mjs";

const region = "us-east-2";
const database = "paige_cloud";
const credential = /^arn:aws:secretsmanager:us-east-2:([0-9]{12}):secret:paige-cloud-github-connect-approval-runtime-[A-Za-z0-9]{6}$/;
const signer = /^arn:aws:secretsmanager:us-east-2:([0-9]{12}):secret:paige-cloud-github-app-signing-[A-Za-z0-9]{6}$/;
const releaseSigner = /^arn:aws:secretsmanager:us-east-2:([0-9]{12}):secret:paige-cloud-github-release-evidence-signing-[A-Za-z0-9]{6}$/;
const cluster = /^arn:aws:rds:us-east-2:([0-9]{12}):cluster:[A-Za-z][A-Za-z0-9-]{0,62}$/;

function wiring({ accountsClusterArn, workerCredentialArn, signingSecretArn, appId, clientId, environment, unifiedReleaseApp }) {
  const account = cluster.exec(accountsClusterArn)?.[1];
  const expectedSigner = unifiedReleaseApp === true && environment === "production" ? releaseSigner : signer;
  if (!account || credential.exec(workerCredentialArn)?.[1] !== account ||
      (unifiedReleaseApp === true && environment !== "production") || expectedSigner.exec(signingSecretArn)?.[1] !== account ||
      !/^[1-9][0-9]{0,19}$/.test(appId ?? "") ||
      !/^[A-Za-z0-9_.-]{8,100}$/.test(clientId ?? "")) {
    throw new TypeError("Exact Ohio approval runtime configuration is required");
  }
}

export function createGitHubConnectApprovalRuntime(config, {
  rds = new RDSDataClient({ region, endpoint: "https://rds-data.us-east-2.amazonaws.com", maxAttempts: 1 }),
  secrets = new SecretsManagerClient({ region, endpoint: "https://secretsmanager.us-east-2.amazonaws.com", maxAttempts: 1 }),
  fetcher = fetch,
} = {}) {
  wiring(config);
  const { accountsClusterArn, workerCredentialArn, signingSecretArn, appId, clientId, environment = "preview", unifiedReleaseApp } = config;

  // This driver is private to the fixed review, approval and binding routines. The worker
  // envelope has no SQL field, resource reference, or credential selector.
  async function fixedQuery(sql, values, signal) {
    const deadline = AbortSignal.timeout(2_000);
    if (Object.values(values).some(value => typeof value !== "string")) throw new Error("Invalid approval query values");
    const result = await rds.send(new ExecuteStatementCommand({ resourceArn: accountsClusterArn,
      secretArn: workerCredentialArn, database, sql,
      parameters: Object.entries(values).map(([name, stringValue]) => ({ name, value: { stringValue } })),
    }), { abortSignal: signal ? AbortSignal.any([signal, deadline]) : deadline });
    if (!Array.isArray(result.records) || result.records.length !== 1 || result.records[0]?.length !== 1) {
      throw new Error("Invalid approval query receipt");
    }
    const value = result.records[0][0];
    if (value?.isNull === true) return null;
    if (typeof value?.stringValue !== "string" || Buffer.byteLength(value.stringValue) > 8192) {
      throw new Error("Invalid approval result shape");
    }
    return JSON.parse(value.stringValue);
  }

  const records = createGitHubConnectApprovalRecords({
    queryAccounts: (sql, values, signal) => fixedQuery(sql, values, signal),
    queryTrust: (sql, values, signal) => fixedQuery(sql, values, signal),
  });
  return createProtectedGitHubConnectApprovalWorker({
    environment,
    readCurrentSnapshot: records.readCurrentSnapshot,
    publishDecision: records.publishDecision,
    readBinding: records.readBinding,
    applyBinding: records.applyBinding,
    async observeRef(request) {
      const reply = await secrets.send(new GetSecretValueCommand({
        SecretId: signingSecretArn, VersionStage: "AWSCURRENT",
      }), { abortSignal: AbortSignal.timeout(1_500) });
      if (reply.ARN !== signingSecretArn || !reply.VersionStages?.includes("AWSCURRENT") ||
          typeof reply.SecretString !== "string" || reply.SecretString.length > 16_384) {
        return { status: "unavailable" };
      }
      const observe = createGitHubAppRepositoryAuthorization({
        appId, clientId, privateKey: reply.SecretString, unifiedReleaseApp: unifiedReleaseApp === true, fetcher,
      });
      return observe(request);
    },
  });
}

export function createGitHubConnectApprovalHandler(worker) {
  if (typeof worker !== "function") throw new TypeError("Protected approval worker is required");
  return async (event, context) => {
    const version = context?.functionVersion;
    const invokedArn = context?.invokedFunctionArn;
    if (typeof version !== "string" || !/^[1-9][0-9]{0,9}$/.test(version) ||
        typeof invokedArn !== "string" ||
        !/^arn:aws:lambda:us-east-2:[0-9]{12}:function:[A-Za-z0-9_-]{1,64}:[1-9][0-9]{0,9}$/.test(invokedArn) ||
        !invokedArn.endsWith(":" + version)) {
      throw new Error("Immutable Connect approval worker version required");
    }
    try {
      return await worker(event);
    } catch {
      // Lambda reports only the generic failure. Never log the request, the
      // provider response or any credential-bearing exception.
      throw new Error("Protected Connect approval request unavailable");
    }
  };
}
