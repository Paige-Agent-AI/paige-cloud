import { createHash } from "node:crypto";
import { isHostedAppRoute } from "./hosted-application-preview.mjs";

const gitSha = /^[a-f0-9]{40}$/;
const digest = /^[a-f0-9]{64}$/;
const repositoryId = /^[1-9][0-9]{0,19}$/;
const headRef = /^refs\/heads\/[A-Za-z0-9][A-Za-z0-9_/-]{0,119}$/;
const asset = /^(?:\/index\.html|\/assets\/[a-zA-Z0-9_-]+\.(?:js|css|png|webp|avif|svg|woff2)|\/[a-zA-Z0-9_-]+\.(?:png|webp|avif|svg|woff2))$/;
const opaque = /^[A-Za-z0-9][A-Za-z0-9_./+=:@-]{0,1023}$/;
const isDecimalId = value => typeof value === "string" && repositoryId.test(value);

// Both receipts come from the protected release host, never browser JSON.
// The original source verifier authenticates GitHub and the source archive.
// The original release host independently observes each immutable output object.
// This function prepares the receiver manifest. It cannot advance a release pin.
export function prepareViteReleaseManifest(expected, evidence, built) {
  const source = evidence?.sourceProof;
  if (!expected?.scope || !isDecimalId(expected.repositoryId) || !headRef.test(expected.ref) ||
      !gitSha.test(expected.sourceCommit) || evidence?.state !== "provider_evidence_verified" ||
      source?.repositoryId !== expected.repositoryId || source?.ref !== expected.ref ||
      source?.sourceCommit !== expected.sourceCommit || !isDecimalId(source.workflowRunId) ||
      !isDecimalId(source.runAttempt) || !digest.test(source.sha256) ||
      built?.repositoryId !== source.repositoryId || built.ref !== source.ref ||
      built.revision !== source.sourceCommit || built.sourceArchiveSha256 !== source.sha256 ||
      built.workflowRunId !== source.workflowRunId || built.runAttempt !== source.runAttempt ||
      !Array.isArray(expected.routes) || expected.routes.length > 40 ||
      !expected.routes.every(path => isHostedAppRoute(path)) ||
      !Array.isArray(built.objects) || built.objects.length < 1 || built.objects.length > 160) return null;
  const { organization, project, application, environment } = expected.scope;
  if (![organization, project, application, environment].every(value => typeof value === "string" && value)) return null;
  const paths = new Set();
  const files = [];
  for (const object of built.objects) {
    const { path, sha256, bytes, versionId } = object ?? {};
    if (typeof path !== "string" || !asset.test(path) || paths.has(path) ||
        typeof sha256 !== "string" || !digest.test(sha256) ||
        typeof versionId !== "string" || !opaque.test(versionId) ||
        !Number.isSafeInteger(bytes) || bytes < 1 || bytes > 4 * 1024 * 1024) return null;
    paths.add(path);
    files.push({ path, sha256, bytes, version: versionId });
  }
  if (!paths.has("/index.html")) return null;
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const manifest = { revision: built.revision, repositoryId: built.repositoryId,
    scope: { organization, project, application, environment },
    routes: [...new Set(expected.routes)].sort(), files };
  const bytes = Buffer.from(JSON.stringify(manifest), "utf8");
  if (bytes.length > 64 * 1024) return null;
  return { bytes, manifestDigest: createHash("sha256").update(bytes).digest("hex") };
}
