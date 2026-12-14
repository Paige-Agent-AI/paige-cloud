import { createHash, createPublicKey, verify } from "node:crypto";
import { isGitHubDeploymentBranch } from "./github-deployment-events.mjs";
import { validProductionCommit } from "./production-deployments.mjs";

const issuer = "https://token.actions.githubusercontent.com";
const jwksUrl = `${issuer}/.well-known/jwks`;
const id = /^[1-9][0-9]{0,15}$/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const repository = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i;
const workflow = /^\.github\/workflows\/[a-z0-9][a-z0-9_.-]{0,119}\.ya?ml$/i;
const sha256 = /^[a-f0-9]{64}$/;
const base64url = /^[A-Za-z0-9_-]+$/;
const hash = value => createHash("sha256").update(value).digest("hex");
const textMatches = (pattern, value) => typeof value === "string" && pattern.exec(value)?.[0] === value;
const writeReceipt = "SELECT CAST(to_jsonb(cloud_accounts.record_github_website_oidc_receipt_v1(CAST(:receipt AS jsonb))) AS text)";
const readReceipt = `SELECT CAST(cloud_accounts.read_github_website_oidc_receipt_v1(CAST(:binding AS uuid),CAST(:scope AS jsonb),
  :repository,:ref,:commit,:workflow,:run,:attempt,:artifact,:sha256) AS text)`;

// GitHub signs the digest in aud. The value is specific to one production
// binding, workflow attempt and upload, and cannot authorize a cloud session.
export function githubWebsiteReleaseAudience({ scope, bindingId, repositoryId, ref, commit, workflowId, runId, runAttempt,
  artifactId, artifactSha256 }) {
  if (scope?.environment !== "production" || !textMatches(uuid, scope.organization) || !textMatches(uuid, bindingId) ||
      ![scope.project, scope.application].every(value => textMatches(slug, value)) ||
      ![repositoryId, workflowId, runId, runAttempt, artifactId].every(value => textMatches(id, value)) ||
      !isGitHubDeploymentBranch(ref) || !validProductionCommit(commit) || !textMatches(sha256, artifactSha256)) return null;
  const evidence = [scope.organization, scope.project, scope.application, scope.environment, bindingId,
    repositoryId, ref, commit, workflowId, runId, runAttempt, artifactId, artifactSha256];
  return "urn:paige:website-release:v1:" + hash(JSON.stringify(evidence));
}

function jsonPart(value) {
  const bytes = Buffer.from(value, "base64url");
  return bytes.toString("base64url") === value ? JSON.parse(bytes.toString("utf8")) : null;
}

async function readGitHubKeys(url, signal) {
  const response = await fetch(url, { redirect: "error", signal });
  if (!response.ok || !response.body) return null;
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > 64 * 1024) return null;
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks, bytes).toString("utf8"));
}

// Verify a private or public upload while the token is current. A caller that
// persists this receipt retains only the verified claim and token digest.
export function createGitHubWebsiteOidcVerifier({ readKeys = readGitHubKeys, clock = Date.now } = {}) {
  if (typeof readKeys !== "function" || typeof clock !== "function") throw new TypeError("GitHub identity keys and clock required");
  return async function verifyUpload(token, policy, signal) {
    try {
      if (!signal || signal.aborted || typeof token !== "string" || token.length > 16_384 || policy?.status !== "current") return null;
      const audience = githubWebsiteReleaseAudience(policy);
      const deadline = Date.parse(policy.validUntil);
      if (!audience || !(deadline > clock()) || !textMatches(repository, policy.repository) || /\/(?:\.|\.\.)$/.test(policy.repository) ||
          !textMatches(id, policy.repositoryOwnerId) || !textMatches(workflow, policy.workflowPath) ||
          !textMatches(repository, policy.signer?.repository) || !textMatches(workflow, policy.signer.path) ||
          !validProductionCommit(policy.signer.commit) || typeof policy.subject !== "string" || policy.subject.length > 512 ||
          !policy.subject) return null;
      const parts = token.split(".");
      if (parts.length !== 3 || !parts.every(part => base64url.test(part))) return null;
      const [encodedHeader, encodedClaims, encodedSignature] = parts;
      const header = jsonPart(encodedHeader);
      if (header?.alg !== "RS256" || header.typ !== "JWT" || !textMatches(/^[A-Za-z0-9_-]{1,128}$/, header.kid) ||
          Object.keys(header).some(key => !["alg", "typ", "kid", "x5t"].includes(key))) return null;
      const keys = (await readKeys(jwksUrl, signal))?.keys;
      if (!Array.isArray(keys) || keys.length > 32 || signal.aborted) return null;
      const matching = keys.filter(key => key?.kid === header.kid);
      if (matching.length !== 1 || matching[0].kty !== "RSA" || matching[0].alg !== "RS256" || matching[0].use !== "sig") return null;
      const key = createPublicKey({ key: matching[0], format: "jwk" });
      if (key.asymmetricKeyDetails.modulusLength < 2048 || !verify("RSA-SHA256", Buffer.from(`${encodedHeader}.${encodedClaims}`),
        key, Buffer.from(encodedSignature, "base64url"))) return null;
      const claims = jsonPart(encodedClaims);
      const observedAt = clock();
      const now = Math.floor(observedAt / 1000);
      if (!claims || signal.aborted || observedAt >= deadline || claims.iss !== issuer || claims.aud !== audience ||
          claims.sub !== policy.subject || ![claims.iat, claims.nbf, claims.exp].every(Number.isSafeInteger) ||
          claims.iat > now || claims.nbf > now || claims.exp <= now || claims.exp - claims.iat > 600 ||
          !textMatches(/^[A-Za-z0-9_-]{1,128}$/, claims.jti) || claims.repository !== policy.repository ||
          claims.repository_id !== policy.repositoryId || claims.repository_owner_id !== policy.repositoryOwnerId ||
          claims.ref !== policy.ref || claims.ref_type !== "branch" || claims.sha !== policy.commit || claims.event_name !== "push" ||
          claims.run_id !== policy.runId || claims.run_attempt !== policy.runAttempt || claims.workflow_sha !== policy.commit ||
          claims.workflow_ref !== `${policy.repository}/${policy.workflowPath}@${policy.ref}` ||
          claims.job_workflow_sha !== policy.signer.commit ||
          claims.job_workflow_ref !== `${policy.signer.repository}/${policy.signer.path}@${policy.signer.commit}`) return null;
      const { scope, bindingId, repositoryId, ref, commit, workflowId, runId, runAttempt, artifactId, artifactSha256 } = policy;
      return { status: "verified", scope, bindingId, repositoryId, ref, commit, workflowId, runId, runAttempt, artifactId,
        artifactSha256, tokenDigest: hash(token), verifiedAt: new Date(observedAt).toISOString() };
    } catch {
      return null;
    }
  };
}

// The signer worker receives a short-lived token. Only the verified receipt
// crosses into durable storage. Publishing has a separate fixed read port.
export function createGitHubWebsiteOidcReceipts({ record, read, verifyUpload = createGitHubWebsiteOidcVerifier() }) {
  if ([record, read, verifyUpload].some(port => typeof port !== "function")) throw new TypeError("Protected upload receipt ports required");
  return {
    async accept(token, policy, signal) {
      const receipt = await verifyUpload(token, policy, signal);
      return Boolean(receipt && !signal.aborted && await record(writeReceipt, { receipt: JSON.stringify(receipt) }, signal) === true);
    },
    async readVerifiedUpload(policy, signal) {
      const { scope, bindingId, repositoryId, ref, commit, workflowId, runId, runAttempt, artifacts } = policy;
      const site = artifacts?.site;
      if (signal.aborted || policy.status !== "current" || scope?.environment !== "production" || !site ||
          !textMatches(id, site.id) || !textMatches(/^sha256:[a-f0-9]{64}$/, site.digest)) return null;
      return read(readReceipt, { binding: bindingId, scope: JSON.stringify(scope), repository: repositoryId, ref, commit,
        workflow: workflowId, run: runId, attempt: runAttempt, artifact: site.id, sha256: site.digest.slice(7) }, signal);
    },
  };
}
