import { isDeepStrictEqual } from "node:util";
import { isGitHubDeploymentBranch } from "../../../owner-view/aws-accounts/github-deployment-events.mjs";

const githubId = /^[1-9][0-9]{0,15}$/;
const commitId = /^[a-f0-9]{40}$/;
const sha256 = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const repositoryPattern = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i;
const workflowPattern = /^\.github\/workflows\/[a-z0-9][a-z0-9_.-]{0,119}\.ya?ml$/i;
const sourceKeys = ["repositoryId", "ref", "commit", "workflowId", "runId", "runAttempt"];
const scopeKeys = ["organization", "project", "application", "environment"];
const placeholderWorkflow = ".github/workflows/release.yml";

function matches(pattern, value) {
  return typeof value === "string" && pattern.test(value);
}

function validSource(source) {
  return ["repositoryId", "workflowId", "runId", "runAttempt"].every(key => matches(githubId, source?.[key])) &&
    matches(commitId, source?.commit) && source.commit !== "0".repeat(40) && isGitHubDeploymentBranch(source.ref);
}

function validArtifact(artifact) {
  return matches(githubId, artifact?.id) && matches(sha256, artifact?.sha256);
}

function policyKey(policy) {
  return JSON.stringify([policy.bindingId, policy.validUntil,
    ...sourceKeys.map(key => policy[key]),
    policy.artifacts?.site?.id, policy.artifacts?.site?.digest]);
}

async function readAttempt(request, source, artifact, archiveBytes, signal) {
  if (typeof request !== "function") return null;
  const repository = source.repository;
  const path = "/repos/" + repository.split("/").map(encodeURIComponent).join("/");
  const readJson = async endpoint => {
    const response = await request("https://api.github.com" + path + endpoint);
    return response?.status === 200 ? response.json() : null;
  };
  const [run, metadata] = await Promise.all([
    readJson(`/actions/runs/${source.runId}/attempts/${source.runAttempt}`),
    readJson(`/actions/artifacts/${artifact.id}`),
  ]);
  const branch = source.ref.slice("refs/heads/".length);
  const repositoryId = Number(source.repositoryId);
  const expectedDigest = "sha256:" + artifact.sha256;
  if (!run || !metadata || signal.aborted || run.id !== Number(source.runId) ||
      run.run_attempt !== Number(source.runAttempt) || run.workflow_id !== Number(source.workflowId) ||
      !matches(workflowPattern, run.path) || run.head_sha !== source.commit || run.head_branch !== branch ||
      run.event !== "push" || run.status !== "completed" || run.conclusion !== "success" ||
      run.repository?.id !== repositoryId || run.head_repository?.id !== repositoryId ||
      metadata.id !== Number(artifact.id) || metadata.expired !== false || metadata.digest !== expectedDigest ||
      metadata.workflow_run?.id !== Number(source.runId) || metadata.workflow_run.head_sha !== source.commit ||
      metadata.workflow_run.head_branch !== branch || metadata.workflow_run.repository_id !== repositoryId ||
      metadata.workflow_run.head_repository_id !== repositoryId ||
      !Number.isSafeInteger(metadata.size_in_bytes) || metadata.size_in_bytes < 1 ||
      metadata.size_in_bytes > archiveBytes) return null;
  return Object.freeze({ run, metadata });
}

function attested(policy, artifact) {
  return Object.freeze({ status: "verified", repositoryId: policy.repositoryId, ref: policy.ref,
    commit: policy.commit, workflowId: policy.workflowId, runId: policy.runId, runAttempt: policy.runAttempt,
    scope: policy.scope, bindingId: policy.bindingId,
    artifactId: policy.artifacts.site.id, artifactSha256: artifact.sha256 });
}

// Re-reads the exact completed attempt through the protected App token and
// returns only the signed upload facts. The caller's policy must already bind
// the repository, run and admitted artifact digest.
export function createSignedAttemptVerifier({ openEvidenceReader, verifyAttestation, clock = Date.now }) {
  if ([openEvidenceReader, verifyAttestation].some(port => typeof port !== "function")) {
    throw new TypeError("Protected release evidence reader and attestation verifier required");
  }
  return async function verifyAttemptUpload(policy, signal) {
    const site = policy?.artifacts?.site;
    const digestValue = typeof site?.digest === "string" && /^sha256:([a-f0-9]{64})$/.exec(site.digest);
    if (!signal || signal.aborted || policy?.status !== "current" ||
        policy.scope?.environment !== "production" || !matches(repositoryPattern, policy.repository) ||
        !validSource(policy) || !matches(githubId, site?.id) || !digestValue ||
        !Number.isSafeInteger(policy.limits?.archiveBytes) || policy.limits.archiveBytes < 1 ||
        typeof policy.validUntil !== "string" || !(Date.parse(policy.validUntil) > clock())) return null;
    const artifact = Object.freeze({ id: site.id, sha256: digestValue[1] });
    const request = await openEvidenceReader(policy, signal);
    const read = await readAttempt(request, policy, artifact, policy.limits.archiveBytes, signal);
    if (!read || read.run.path !== policy.workflowPath || signal.aborted || !(Date.parse(policy.validUntil) > clock())) {
      return null;
    }
    const attestation = await verifyAttestation({ repository: policy.repository, repositoryId: policy.repositoryId,
      source: policy, artifact, workflowPath: read.run.path, signal });
    if (attestation?.status !== "verified" || attestation.workflowPath !== policy.workflowPath) return null;
    return attested(policy, artifact);
  };
}

// Reconstructs the protected package policy from the admitted run evidence and
// verifies the same attempt upload GitHub signs. The artifact digest was fixed
// by independent admission; this read never widens it.
export function createProductionWebsiteReleaseEvidence({ readPolicyRecord, readInstallation, openEvidenceReader,
  verifyAttestation, clock = Date.now }) {
  if ([readPolicyRecord, readInstallation, openEvidenceReader, verifyAttestation].some(port => typeof port !== "function")) {
    throw new TypeError("Authoritative policy, installation, release evidence and attestation ports required");
  }
  let cached;
  async function readPolicy(source, artifact, signal) {
    cached = undefined;
    if (!signal || signal.aborted || !validSource(source) || !validArtifact(artifact)) return null;
    const record = await readPolicyRecord(source, artifact, signal);
    if (!record || typeof record !== "object" || record.status !== "current" ||
        record.scope?.environment !== "production" || !uuid.test(record.scope?.organization ?? "") ||
        scopeKeys.some(key => typeof record.scope?.[key] !== "string") ||
        !uuid.test(record.bindingId ?? "") || !matches(repositoryPattern, record.repository) ||
        /\/(?:\.|\.\.)$/.test(record.repository) || !matches(githubId, record.installationId) ||
        !sourceKeys.every(key => record[key] === source[key]) ||
        record.artifacts?.site?.id !== artifact.id || record.artifacts.site.digest !== "sha256:" + artifact.sha256 ||
        !Number.isSafeInteger(record.limits?.archiveBytes) || record.limits.archiveBytes < 1 ||
        typeof record.validUntil !== "string" || !(Date.parse(record.validUntil) > clock()) || signal.aborted) return null;

    const installationId = await readInstallation(record.repository, signal);
    if (installationId !== record.installationId || signal.aborted) return null;
    const preliminary = Object.freeze({ ...record, installationId, evidenceInstallationId: installationId,
      pullNumber: "1", workflowPath: placeholderWorkflow });
    const request = await openEvidenceReader(preliminary, signal);
    const read = await readAttempt(request, { ...preliminary }, artifact, record.limits.archiveBytes, signal);
    if (!read) return null;
    const attestation = await verifyAttestation({ repository: preliminary.repository,
      repositoryId: preliminary.repositoryId, source: preliminary, artifact, workflowPath: read.run.path, signal });
    if (attestation?.status !== "verified" || attestation.workflowPath !== read.run.path) return null;

    const policy = Object.freeze({ ...preliminary, workflowPath: read.run.path });
    cached = Object.freeze({ key: policyKey(policy), policy, attested: attested(policy, artifact) });
    return policy;
  }

  async function verifyAttemptUpload(policy, signal) {
    if (!signal || signal.aborted || !cached || cached.key !== policyKey(policy) ||
        !isDeepStrictEqual(cached.policy.scope, policy.scope)) return null;
    return cached.attested;
  }

  return Object.freeze({ readPolicy, verifyAttemptUpload });
}
