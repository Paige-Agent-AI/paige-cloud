import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { createGitHubAppInstallationLookup, createGitHubAppProductionEvidenceReader, createGitHubAppRepositoryAuthorization } from "./github-app-repository-authorization.mjs";

const signingSecret = /^arn:aws:secretsmanager:us-east-2:([0-9]{12}):secret:paige-cloud-github-release-evidence-signing-[A-Za-z0-9]{6}$/;
const githubId = /^[1-9][0-9]{0,15}$/;
const clientIdentifier = /^[A-Za-z0-9_.-]{8,100}$/;

// One production installation can supply separate read-only tokens for its
// enrolled source and workflow evidence, using the exact managed key.
export function createManagedGitHubReleaseApp({ accountId, signingSecretArn, appId, sourceAppId, clientId,
  secrets = new SecretsManagerClient({ region: "us-east-2", maxAttempts: 1 }), fetcher = fetch, clock = Date.now }) {
  const secret = typeof signingSecretArn === "string" && signingSecret.exec(signingSecretArn);
  if (!secret || secret[0] !== signingSecretArn || secret[1] !== accountId ||
      ![appId, sourceAppId].every(id => typeof id === "string" && githubId.exec(id)?.[0] === id) ||
      typeof clientId !== "string" || clientIdentifier.exec(clientId)?.[0] !== clientId || typeof secrets?.send !== "function") {
    throw new TypeError("Exact Ohio release-evidence signing credential required");
  }
  async function readKey(signal) {
    const current = await secrets.send(new GetSecretValueCommand({ SecretId: signingSecretArn, VersionStage: "AWSCURRENT" }),
      { abortSignal: AbortSignal.any([signal, AbortSignal.timeout(1_500)]) });
    if (signal.aborted || current?.ARN !== signingSecretArn || !current.VersionStages?.includes("AWSCURRENT") ||
        typeof current.SecretString !== "string" || Buffer.byteLength(current.SecretString) > 16_384) return null;
    return current.SecretString;
  }
  return {
    async openEvidenceReader(policy, signal) {
      if (!signal || signal.aborted || policy?.status !== "current" || policy.scope?.environment !== "production" ||
          (policy.connectionMode === "unified") !== (sourceAppId === appId) || !(Date.parse(policy.validUntil) > clock())) return null;
      try {
        const privateKey = await readKey(signal);
        if (!privateKey || !(Date.parse(policy.validUntil) > clock())) return null;
        const open = createGitHubAppProductionEvidenceReader({ appId, sourceAppId, clientId, privateKey, fetcher, clock });
        return await open(policy, signal);
      } catch {
        return null;
      }
    },
    ...(appId === sourceAppId && {
      async readInstallation(repository, signal) {
        if (signal?.aborted) return null;
        try {
          const privateKey = await readKey(signal);
          if (!privateKey || signal.aborted) return null;
          const lookup = createGitHubAppInstallationLookup({ appId, clientId, privateKey, fetcher, clock });
          return await lookup(repository, signal);
        } catch {
          return null;
        }
      },
      async readCurrentRepository(binding, signal = AbortSignal.timeout(6_000)) {
        if (signal.aborted) return { status: "unavailable" };
        try {
          const privateKey = await readKey(signal);
          if (!privateKey) return { status: "unavailable" };
          const authorize = createGitHubAppRepositoryAuthorization({ appId, clientId, privateKey, unifiedReleaseApp: true, fetcher, clock });
          return await authorize(binding, signal);
        } catch {
          return { status: "unavailable" };
        }
      },
    }),
  };
}
