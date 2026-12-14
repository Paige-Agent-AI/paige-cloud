const githubId = /^[1-9][0-9]{0,15}$/;
const commitSha = /^[a-f0-9]{40}$/;
const sitePrefix = /^[a-z0-9][a-z0-9-]{0,62}$/;
const sha256 = /^sha256:[a-f0-9]{64}$/;
const matches = (pattern, value) => typeof value === "string" && pattern.exec(value)?.[0] === value;

export function websiteArtifactList({ siteArtifactPrefix, commit, runId, runAttempt } = {}) {
  if (!matches(sitePrefix, siteArtifactPrefix) || !matches(commitSha, commit) || commit === "0".repeat(40) ||
      !matches(githubId, runId) || !matches(githubId, runAttempt)) return null;
  const name = `${siteArtifactPrefix}-${commit}-attempt-${runAttempt}`;
  return { name, path: `/actions/runs/${runId}/artifacts?${new URLSearchParams({ name, per_page: "2" })}` };
}

// The name selects a candidate only. The original package reader still
// verifies the upload signature for the exact attempt and archive bytes.
export function selectWebsiteArtifact(list, source, name, archiveBytes, now) {
  if (list?.total_count !== 1 || !Array.isArray(list.artifacts) || list.artifacts.length !== 1) return null;
  const [artifact] = list.artifacts;
  const run = artifact?.workflow_run;
  const repository = Number(source.repositoryId);
  if (artifact?.name !== name || artifact.expired !== false || !(Date.parse(artifact.expires_at) > now) ||
      !Number.isSafeInteger(artifact.id) || !matches(githubId, String(artifact.id)) || !matches(sha256, artifact.digest) ||
      !Number.isSafeInteger(archiveBytes) || !Number.isSafeInteger(artifact.size_in_bytes) ||
      artifact.size_in_bytes < 1 || artifact.size_in_bytes > archiveBytes ||
      run?.id !== Number(source.runId) || run.repository_id !== repository || run.head_repository_id !== repository ||
      run.head_branch !== source.ref.slice("refs/heads/".length) || run.head_sha !== source.commit) return null;
  return Object.freeze({ id: String(artifact.id), digest: artifact.digest });
}
