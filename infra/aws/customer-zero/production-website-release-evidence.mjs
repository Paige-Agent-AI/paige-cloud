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

function policyKey(policy) {
  return JSON.stringify([policy.bindingId, policy.validUntil,
    ...sourceKeys.map(key => policy[key]),
    policy.artifacts?.site?.id, policy.artifacts?.site?.digest]);
}

// Reconstructs the protected package policy from the admitted run evidence and
// verifies the same attempt upload GitHub signs. The artifact digest was fixed
// by independent admission; this read never widens it.
export function createProductionWebsiteReleaseEvidence({ readPolicyRecord, readInstallation, openEvidenceReader,
  clock = Date.now }) {
  if ([readPolicyRecord, readInstallation, openEvidenceReader].some(port => typeof port !== "function")) {
    throw new TypeError("Authoritative policy, installation and release evidence ports required");
  }
  let cached;

  async function readPolicy(source, artifact, signal) {
    cached = undefined;
    if (!signal || signal.aborted ||
        !["repositoryId", "workflowId", "runId", "runAttempt"].every(key => matches(githubId, source?.[key])) ||
        !matches(commitId, source?.commit) || source.commit === "0".repeat(40) || !isGitHubDeploymentBranch(source.ref) ||
        !matches(githubId, artifact?.id) || !matches(sha256, artifact?.sha256)) return null;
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
    if (typeof request !== "function" || signal.aborted) return null;

    const path = "/repos/" + record.repository.split("/").map(encodeURIComponent).join("/");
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
    if (signal.aborted || run?.id !== Number(source.runId) || run.run_attempt !== Number(source.runAttempt) ||
        run.workflow_id !== Number(source.workflowId) || !matches(workflowPattern, run.path) ||
        run.head_sha !== source.commit || run.head_branch !== branch || run.event !== "push" ||
        run.status !== "completed" || run.conclusion !== "success" ||
        run.repository?.id !== repositoryId || run.head_repository?.id !== repositoryId ||
        metadata?.id !== Number(artifact.id) || metadata.expired !== false || metadata.digest !== expectedDigest ||
        metadata.workflow_run?.id !== Number(source.runId) || metadata.workflow_run.head_sha !== source.commit ||
        metadata.workflow_run.head_branch !== branch || metadata.workflow_run.repository_id !== repositoryId ||
        metadata.workflow_run.head_repository_id !== repositoryId ||
        !Number.isSafeInteger(metadata.size_in_bytes) || metadata.size_in_bytes < 1 ||
        metadata.size_in_bytes > record.limits.archiveBytes) return null;

    const policy = Object.freeze({ ...preliminary, workflowPath: run.path });
    const attested = Object.freeze({ status: "verified", repositoryId: policy.repositoryId, ref: policy.ref,
      commit: policy.commit, workflowId: policy.workflowId, runId: policy.runId, runAttempt: policy.runAttempt,
      scope: policy.scope, bindingId: policy.bindingId,
      artifactId: policy.artifacts.site.id, artifactSha256: artifact.sha256 });
    cached = Object.freeze({ key: policyKey(policy), policy, attested });
    return policy;
  }

  async function verifyAttemptUpload(policy, signal) {
    if (!signal || signal.aborted || !cached || cached.key !== policyKey(policy) ||
        !isDeepStrictEqual(cached.policy.scope, policy.scope)) return null;
    return cached.attested;
  }

  return Object.freeze({ readPolicy, verifyAttemptUpload });
}

export const referencedScopeKeys = Object.freeze(scopeKeys);
