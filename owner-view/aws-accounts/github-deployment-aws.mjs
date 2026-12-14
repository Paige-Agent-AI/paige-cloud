import { createHash, createHmac } from "node:crypto";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { createGitHubDeliveryAuthorization } from "./github-delivery-authorization.mjs";
import { createGitHubDeploymentEvents, hasGitHubDeploymentSignature } from "./github-deployment-events.mjs";
import { createGitHubConnectApprovalClient } from "./github-connect-approval-client.mjs";
import { createGitHubConnectApprovalIssuer } from "./github-connect-approval-issuer.mjs";
import { createGitHubProductionRunClient } from "./github-production-run-ingress.mjs";

const contract = "paige.cloud.github-delivery.v1";
const secretPattern = /^arn:aws:secretsmanager:us-east-2:([0-9]{12}):secret:[A-Za-z0-9/_+=.@-]{1,512}$/;
const versionPattern = /^arn:aws:lambda:us-east-2:([0-9]{12}):function:[A-Za-z0-9_-]{1,64}:([1-9][0-9]{0,9})$/;
const clusterPattern = /^arn:aws:rds:us-east-2:([0-9]{12}):cluster:[A-Za-z][A-Za-z0-9-]{0,62}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const credentialRefreshMs = 60_000;

// A failed credential read only affects a configured GitHub request. A later
// request in the same warm environment can load the protected dependencies.
function cachedPorts(load, clock) {
  if (typeof load !== "function") throw new TypeError("GitHub deployment loader is required");
  let ready;
  let pending;

  return function get() {
    if (ready && clock() < ready.until) return Promise.resolve(ready.ports);
    pending ??= Promise.resolve().then(load).then(ports => {
      ready = { ports, until: clock() + credentialRefreshMs };
      return ports;
    }).finally(() => { pending = undefined; });
    return pending;
  };
}

export function createRecoveringGitHubDeploymentPorts(load, clock = Date.now, { webhookEnabled = true } = {}) {
  if (typeof load !== "function") throw new TypeError("GitHub deployment loader is required");
  const get = cachedPorts(async () => {
    const ports = await load();
    if (typeof ports?.githubDeliveryAuthorization?.begin !== "function" ||
        typeof ports.githubDeliveryAuthorization.resume !== "function" ||
        (webhookEnabled && typeof ports.githubDeploymentEvents !== "function")) throw new Error("GitHub deployment ports unavailable");
    return ports;
  }, clock);
  return {
    githubDeliveryAuthorization: {
      async begin(input) { return (await get()).githubDeliveryAuthorization.begin(input); },
      async resume(input) { return (await get()).githubDeliveryAuthorization.resume(input); },
      async readProductionSetup(input) { return (await get()).githubDeliveryAuthorization.readProductionSetup?.(input) ?? null; },
    },
    ...(webhookEnabled && {
      async githubDeploymentEvents(event) {
        if (!hasGitHubDeploymentSignature(event)) return 401;
        return (await get()).githubDeploymentEvents(event);
      },
    }),
  };
}

export function createProductionGitHubConnectionPorts({ origin, clusterArn, secretArn, hostVersionArn, approvalVersionArn,
  clock = Date.now, secrets = new SecretsManagerClient({ region: "us-east-2", maxAttempts: 1 }),
  lambda = new LambdaClient({ region: "us-east-2", maxAttempts: 1 }) }) {
  const cluster = typeof clusterArn === "string" && clusterArn.match(clusterPattern);
  const host = typeof hostVersionArn === "string" && hostVersionArn.match(versionPattern);
  const approvalHost = typeof approvalVersionArn === "string" && approvalVersionArn.match(versionPattern);
  const secretMatch = typeof secretArn === "string" && secretArn.match(secretPattern);
  const accountId = cluster?.[1];
  if (!accountId || cluster[0] !== clusterArn || host?.[0] !== hostVersionArn || host?.[1] !== accountId ||
      approvalHost?.[0] !== approvalVersionArn || approvalHost?.[1] !== accountId ||
      hostVersionArn.slice(0, hostVersionArn.lastIndexOf(":")) === approvalVersionArn.slice(0, approvalVersionArn.lastIndexOf(":")) ||
      secretMatch?.[0] !== secretArn || secretMatch?.[1] !== accountId || typeof clock !== "function") {
    throw new TypeError("Separate same-account Ohio production GitHub worker versions and a protected secret are required");
  }

  const productionApproval = createGitHubConnectApprovalClient({ functionArn: approvalVersionArn, accountId,
    invoke: ({ functionArn, event, signal }) => {
      const deadline = AbortSignal.timeout(8_000);
      return lambda.send(new InvokeCommand({ FunctionName: functionArn, InvocationType: "RequestResponse",
        Payload: Buffer.from(JSON.stringify(event)) }), { abortSignal: signal ? AbortSignal.any([deadline, signal]) : deadline });
    },
  });
  const get = cachedPorts(() => loadGitHubDeploymentPorts({ origin, secretArn, hostVersionArn,
    allowProductionConsent: true, productionApproval, secrets, lambda, clock }), clock);
  const production = input => input?.scope?.environment === "production";
  return {
    productionGitHubDeliveryAuthorization: {
      async begin(input) { return production(input) ? (await get()).githubDeliveryAuthorization.begin(input) : null; },
      async resume(input) { return (await get()).githubDeliveryAuthorization.resume(input); },
      async readProductionSetup(input) {
        return production(input) ? (await get()).githubDeliveryAuthorization.readProductionSetup(input) : null;
      },
    },
    productionRepositoryConnect: {
      async prepare(input) { return production(input) ? (await get()).productionRepositoryConnect.prepare(input) : { status: 404 }; },
      async approve(input) { return production(input) ? (await get()).productionRepositoryConnect.approve(input) : { status: 404 }; },
      async connect(input) { return production(input) ? (await get()).productionRepositoryConnect.connect(input) : { status: 404 }; },
    },
  };
}

export function createProductionGitHubWorkflowReceiver({ clusterArn, secretArn, functionArn,
  clock = Date.now, secrets = new SecretsManagerClient({ region: "us-east-2", maxAttempts: 1 }),
  lambda = new LambdaClient({ region: "us-east-2", maxAttempts: 1 }) }) {
  const cluster = typeof clusterArn === "string" && clusterArn.match(clusterPattern);
  const secret = typeof secretArn === "string" && secretArn.match(secretPattern);
  if (!cluster || cluster[0] !== clusterArn || secret?.[0] !== secretArn || secret?.[1] !== cluster[1]) {
    throw new TypeError("Exact same-account GitHub workflow secret required");
  }
  const acceptCompletedRun = createGitHubProductionRunClient({ functionArn, accountId: cluster[1],
    invoke: (FunctionName, event) => lambda.send(new InvokeCommand({ FunctionName, InvocationType: "RequestResponse",
      Payload: Buffer.from(JSON.stringify(event)) }), { abortSignal: AbortSignal.timeout(8_000) }),
  });
  const getReceiver = cachedPorts(async () => {
    const current = await secrets.send(new GetSecretValueCommand({ SecretId: secretArn, VersionStage: "AWSCURRENT" }),
      { abortSignal: AbortSignal.timeout(2_000) });
    if (current?.ARN !== secretArn || !current.VersionStages?.includes("AWSCURRENT") ||
        typeof current.SecretString !== "string" || Buffer.byteLength(current.SecretString) > 4096) {
      throw new Error("Exact current GitHub workflow secret required");
    }
    const { webhookSecret } = JSON.parse(current.SecretString);
    return createGitHubDeploymentEvents({ webhookSecret, acceptCompletedRun });
  }, clock);
  return async function receive(event) {
    if (!hasGitHubDeploymentSignature(event)) return 401;
    try {
      return await (await getReceiver())(event);
    } catch {
      return 503;
    }
  };
}

export async function loadGitHubDeploymentPorts({ origin, secretArn, hostVersionArn, allowProductionConsent = false,
  productionApproval, webhookEnabled = true, clock = Date.now, secrets = new SecretsManagerClient({ maxAttempts: 1 }),
  lambda = new LambdaClient({ maxAttempts: 1 }) }) {
  const secretMatch = typeof secretArn === "string" && secretArn.match(secretPattern);
  const hostMatch = typeof hostVersionArn === "string" && hostVersionArn.match(versionPattern);
  if (!secretMatch || !hostMatch || secretMatch[1] !== hostMatch[1]) {
    throw new Error("GitHub deployments require an exact Ohio secret and protected host version");
  }

  const secret = await secrets.send(new GetSecretValueCommand({ SecretId: secretArn, VersionStage: "AWSCURRENT" }),
    { abortSignal: AbortSignal.timeout(3_000) });
  if (productionApproval && (secret.ARN !== secretArn || !secret.VersionStages?.includes("AWSCURRENT") ||
      typeof secret.SecretString !== "string" || Buffer.byteLength(secret.SecretString) > 16_384)) {
    throw new Error("Exact production GitHub credential receipt required");
  }
  const { appSlug, clientId, clientSecret, stateKey, webhookSecret, unifiedReleaseApp } = JSON.parse(secret.SecretString);
  if (typeof stateKey !== "string" || !/^[a-f0-9]{64}$/.test(stateKey)) {
    throw new Error("GitHub deployments require an exact consent signing key");
  }
  const consentKey = Buffer.from(stateKey, "hex");

  async function invoke(operation, request) {
    const requestDigest = createHash("sha256").update(JSON.stringify([operation, request])).digest("hex");
    const reply = await lambda.send(new InvokeCommand({ FunctionName: hostVersionArn, InvocationType: "RequestResponse",
      Payload: Buffer.from(JSON.stringify({ contract, operation, request, requestDigest })) }),
    { abortSignal: AbortSignal.timeout(2_000) });
    if (reply.FunctionError || reply.StatusCode !== 200 || reply.ExecutedVersion !== hostMatch[2] ||
        !reply.Payload || reply.Payload.byteLength > 32_768) {
      throw new Error("Protected GitHub deployment host unavailable");
    }
    const receipt = JSON.parse(Buffer.from(reply.Payload).toString("utf8"));
    if (receipt?.contract !== contract || receipt.operation !== operation || receipt.requestDigest !== requestDigest ||
        !Object.hasOwn(receipt, "result")) {
      throw new Error("Invalid protected GitHub deployment receipt");
    }
    return receipt.result;
  }

  async function acceptEvent(operation, event) {
    const receipt = await invoke(operation, event);
    if (receipt?.status === "ineligible") return "ineligible";
    const recorded = Array.isArray(receipt?.workIds) && receipt.workIds.length > 0 &&
      receipt.workIds.every(id => typeof id === "string" && uuid.test(id)) &&
      new Set(receipt.workIds).size === receipt.workIds.length;
    return recorded && ["accepted", "duplicate"].includes(receipt.status) ? receipt.status : "outcome_unknown";
  }

  return {
    githubDeliveryAuthorization: { ...createGitHubDeliveryAuthorization({ origin, appSlug, clientId, clientSecret,
      stateKey: productionApproval ? createHmac("sha256", consentKey).update("paige.cloud.github-consent.production.v1").digest() : consentKey,
      clock, allowProductionConsent, allowPreviewConsent: !productionApproval,
      unifiedReleaseApp: Boolean(productionApproval) && unifiedReleaseApp === true,
      readRegistration: input => invoke("read-registration", input),
      readAuthorization: input => invoke("read-consent", input),
      async recordAuthorization(input, current) {
        if (!await current()) return false;
        const recorded = await invoke("record-consent", input);
        return recorded?.operationId === input.operationId && typeof recorded.replayed === "boolean";
      },
    }), ...(allowProductionConsent === true && { readProductionSetup: input => invoke("read-production-setup", input) }) },
    ...(productionApproval ? { productionRepositoryConnect: createGitHubConnectApprovalIssuer({
      reviewKey: createHmac("sha256", consentKey).update("paige.cloud.github-connect.production.v1").digest("hex"),
      allowProductionBinding: true, clock,
      readCurrentSnapshot: productionApproval.readCurrentSnapshot,
      readRepositoryAccess: productionApproval.readRepositoryAccess,
      publishDecision: productionApproval.publishDecision,
      connectDecision: productionApproval.connectReviewedDecision,
    }) } : webhookEnabled && {
      githubDeploymentEvents: createGitHubDeploymentEvents({ webhookSecret,
        acceptPush: event => acceptEvent("accept-push", event),
        reconcileInstallation: event => acceptEvent("reconcile-installation", event),
      }),
    }),
  };
}
