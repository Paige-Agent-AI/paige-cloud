import { createHash } from "node:crypto";
import { isGitHubDeploymentBranch } from "./github-deployment-events.mjs";
import { validProductionCommit } from "./production-deployments.mjs";
import { readGitHubWebsiteArchive } from "./github-website-archive.mjs";

const repositoryPattern = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i;
const workflowPattern = /^\.github\/workflows\/[a-z0-9][a-z0-9_.-]{0,119}\.ya?ml$/i;
const digestPattern = /^[0-9a-f]{64}$/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const sourceKeys = ["repositoryId", "ref", "commit", "workflowId", "runId", "runAttempt"];
const positiveId = value => typeof value === "string" && /^[1-9][0-9]{0,15}$/.test(value);
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const allMatch = (left, right, keys) => Boolean(left && right && keys.every(key => left[key] === right[key]));

// The enrolled app decides the source workflow and upload. Neither the
// repository's display name nor the upload's name selects a deployment target.
export function createGitHubWebsitePackageReader({ readPolicy, openEvidenceReader, verifyAttemptUpload, unpackWebsite = readGitHubWebsiteArchive,
  clock = Date.now }) {
  if ([readPolicy, openEvidenceReader, verifyAttemptUpload, unpackWebsite].some(port => typeof port !== "function")) {
    throw new TypeError("Protected GitHub release evidence and website archive readers required");
  }
  return async function readVerifiedPackage(source, artifact, signal) {
    if (!signal || signal.aborted || !positiveId(source?.repositoryId) || !positiveId(source.workflowId) ||
        !positiveId(source.runId) || !positiveId(source.runAttempt) || !isGitHubDeploymentBranch(source.ref) ||
        !validProductionCommit(source.commit) || !positiveId(artifact?.id) || !digestPattern.test(artifact.sha256 ?? "")) return null;
    const policy = await readPolicy(source, artifact, signal);
    const until = Date.parse(policy?.validUntil);
    const current = () => !signal.aborted && until > clock();
    const expectedDigest = "sha256:" + artifact.sha256;
    if (policy?.status !== "current" || policy.scope?.environment !== "production" || !current() ||
        !uuid.test(policy.scope.organization ?? "") || !uuid.test(policy.bindingId ?? "") ||
        !allMatch(policy, source, sourceKeys) || typeof policy.repository !== "string" || !repositoryPattern.test(policy.repository) ||
        /\/(?:\.|\.\.)$/.test(policy.repository) || !workflowPattern.test(policy.workflowPath ?? "") ||
        policy.artifacts?.site?.id !== artifact.id || policy.artifacts.site.digest !== expectedDigest ||
        !Number.isSafeInteger(policy.limits?.archiveBytes) || policy.limits.archiveBytes < 1) return null;

    const request = await openEvidenceReader(policy, signal);
    if (typeof request?.readArtifact !== "function" || !current()) return null;
    const base = `https://api.github.com/repos/${policy.repository.split("/").map(encodeURIComponent).join("/")}`;
    async function json(path) {
      const response = await request(base + path);
      return response.status === 200 ? response.json() : null;
    }
    const [run, metadata, attested] = await Promise.all([
      json(`/actions/runs/${source.runId}/attempts/${source.runAttempt}`),
      json(`/actions/artifacts/${artifact.id}`),
      verifyAttemptUpload(policy, signal),
    ]);
    const branch = source.ref.slice("refs/heads/".length);
    const repositoryId = Number(source.repositoryId);
    if (!current() || run?.id !== Number(source.runId) || run.run_attempt !== Number(source.runAttempt) ||
        run.workflow_id !== Number(source.workflowId) || run.path !== policy.workflowPath || run.head_sha !== source.commit ||
        run.head_branch !== branch || run.event !== "push" || run.status !== "completed" || run.conclusion !== "success" ||
        run.repository?.id !== repositoryId || run.head_repository?.id !== repositoryId ||
        metadata?.id !== Number(artifact.id) || metadata.expired !== false || metadata.digest !== expectedDigest ||
        metadata.workflow_run?.id !== Number(source.runId) || metadata.workflow_run.head_sha !== source.commit ||
        metadata.workflow_run.head_branch !== branch || metadata.workflow_run.repository_id !== repositoryId ||
        metadata.workflow_run.head_repository_id !== repositoryId || !Number.isSafeInteger(metadata.size_in_bytes) ||
        metadata.size_in_bytes < 1 || metadata.size_in_bytes > policy.limits.archiveBytes ||
        attested?.status !== "verified" || !allMatch(attested, source, sourceKeys) ||
        !allMatch(attested.scope, policy.scope, ["organization", "project", "application", "environment"]) ||
        attested.bindingId !== policy.bindingId || attested.artifactId !== artifact.id ||
        attested.artifactSha256 !== artifact.sha256) return null;

    const archive = await request.readArtifact(artifact.id, metadata.size_in_bytes);
    if (!current() || !(archive instanceof Uint8Array) || archive.byteLength !== metadata.size_in_bytes || hash(archive) !== artifact.sha256) {
      return null;
    }
    const files = await unpackWebsite(archive, Object.freeze({ ...policy.limits, commit: source.commit }), signal);
    return current() && Array.isArray(files) ? { source, artifact, files } : null;
  };
}
