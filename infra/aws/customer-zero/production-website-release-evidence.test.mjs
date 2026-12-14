import assert from "node:assert/strict";
import test from "node:test";
import { createProductionWebsiteReleaseEvidence } from "./production-website-release-evidence.mjs";

const organization = "e5e8967a-215f-4716-8daa-3b6346e08c0d";
const bindingId = "d4544988-299c-40d6-9e54-68b02877b6fb";
const now = Date.parse("2026-12-14T22:00:00Z");
const source = { repositoryId: "1474828190", ref: "refs/heads/ask-production", commit: "a".repeat(40),
  workflowId: "451865446", runId: "49078826826", runAttempt: "1" };
const artifact = { id: "16661771148", sha256: "b".repeat(64) };
const scope = { organization, project: "ask-paige", application: "ask-paige", environment: "production" };

function record(overrides = {}) {
  return { status: "current", scope, validUntil: new Date(now + 600_000).toISOString(), bindingId,
    repository: "paige-agent-ai/ask-paige", installationId: "192556814", ...source,
    artifacts: { site: { id: artifact.id, digest: "sha256:" + artifact.sha256 } },
    limits: { files: 64, bytes: 1024, archiveBytes: 64 * 1024 * 1024 }, ...overrides };
}

function run(overrides = {}) {
  return { id: Number(source.runId), run_attempt: Number(source.runAttempt), workflow_id: Number(source.workflowId),
    path: ".github/workflows/production-release.yml", head_sha: source.commit, head_branch: "ask-production",
    event: "push", status: "completed", conclusion: "success", repository: { id: Number(source.repositoryId) },
    head_repository: { id: Number(source.repositoryId) }, ...overrides };
}

function metadata(overrides = {}) {
  return { id: Number(artifact.id), expired: false, digest: "sha256:" + artifact.sha256, size_in_bytes: 512,
    workflow_run: { id: Number(source.runId), head_sha: source.commit, head_branch: "ask-production",
      repository_id: Number(source.repositoryId), head_repository_id: Number(source.repositoryId) }, ...overrides };
}

function fixture({ policy = record(), runRead = run(), upload = metadata(), installation = "192556814",
  attestation = ({ workflowPath }) => ({ status: "verified", workflowPath }), clock = () => now } = {}) {
  const reads = [];
  const evidence = createProductionWebsiteReleaseEvidence({
    async readPolicyRecord(actualSource, actualArtifact) {
      assert.deepEqual(actualSource, source);
      assert.deepEqual(actualArtifact, artifact);
      return policy;
    },
    async readInstallation(repository) {
      assert.equal(repository, "paige-agent-ai/ask-paige");
      return installation;
    },
    async openEvidenceReader(preliminary) {
      assert.equal(preliminary.repositoryId, source.repositoryId);
      assert.equal(preliminary.installationId, installation);
      return async url => {
        reads.push(url);
        if (url.endsWith(`/actions/runs/${source.runId}/attempts/${source.runAttempt}`)) return Response.json(runRead);
        if (url.endsWith(`/actions/artifacts/${artifact.id}`)) return Response.json(upload);
        return new Response(null, { status: 404 });
      };
    },
    clock,
    verifyAttestation: attestation,
  });
  return { evidence, reads };
}

test("admits the exact signed attempt and exposes only the verified upload", async () => {
  const { evidence } = fixture();
  const policy = await evidence.readPolicy(source, artifact, AbortSignal.timeout(5_000));
  assert.equal(policy.workflowPath, ".github/workflows/production-release.yml");
  assert.equal(policy.status, "current");
  assert.deepEqual(await evidence.verifyAttemptUpload(policy, AbortSignal.timeout(5_000)), {
    status: "verified", ...source, scope, bindingId, artifactId: artifact.id, artifactSha256: artifact.sha256 });
});

test("denies a changed attempt, workflow, commit or repository on the signed run", async () => {
  for (const changed of [run({ run_attempt: 2 }), run({ workflow_id: 1 }), run({ head_sha: "c".repeat(40) }),
    run({ repository: { id: 1 } }), run({ conclusion: "failure" }), run({ path: "elsewhere" })]) {
    const { evidence } = fixture({ runRead: changed });
    assert.equal(await evidence.readPolicy(source, artifact, AbortSignal.timeout(5_000)), null);
  }
});

test("denies a replaced artifact digest or expired upload", async () => {
  for (const changed of [metadata({ digest: "sha256:" + "c".repeat(64) }), metadata({ expired: true }),
    metadata({ workflow_run: { ...metadata().workflow_run, head_sha: "c".repeat(40) } }),
    metadata({ size_in_bytes: 0 })]) {
    const { evidence } = fixture({ upload: changed });
    assert.equal(await evidence.readPolicy(source, artifact, AbortSignal.timeout(5_000)), null);
  }
});

test("denies a different installation, expired policy, foreign artifact or scope", async () => {
  assert.equal(await fixture({ installation: "191479310" }).evidence.readPolicy(source, artifact, AbortSignal.timeout(5_000)), null);
  assert.equal(await fixture({ policy: record({ validUntil: new Date(now - 1).toISOString() }) })
    .evidence.readPolicy(source, artifact, AbortSignal.timeout(5_000)), null);
  assert.equal(await fixture({ policy: record({ artifacts: { site: { id: "1", digest: "sha256:" + artifact.sha256 } } }) })
    .evidence.readPolicy(source, artifact, AbortSignal.timeout(5_000)), null);
  assert.equal(await fixture({ policy: record({ scope: { ...scope, environment: "preview" } }) })
    .evidence.readPolicy(source, artifact, AbortSignal.timeout(5_000)), null);
  assert.equal(await fixture({ policy: record({ commit: "c".repeat(40) }) })
    .evidence.readPolicy(source, artifact, AbortSignal.timeout(5_000)), null);
});

test("denies a release whose signed attestation is absent or names another workflow", async () => {
  for (const attestation of [() => null, () => ({ status: "verified", workflowPath: "elsewhere" }),
    () => ({ status: "unavailable" })]) {
    const { evidence } = fixture({ attestation });
    assert.equal(await evidence.readPolicy(source, artifact, AbortSignal.timeout(5_000)), null);
  }
});

test("withholds the upload attestation when no policy was read or a different policy is supplied", async () => {
  const { evidence } = fixture();
  assert.equal(await evidence.verifyAttemptUpload(record(), AbortSignal.timeout(5_000)), null);
  const policy = await evidence.readPolicy(source, artifact, AbortSignal.timeout(5_000));
  assert.equal(await evidence.verifyAttemptUpload({ ...policy, validUntil: new Date(now + 1).toISOString() },
    AbortSignal.timeout(5_000)), null);
  assert.equal(await evidence.verifyAttemptUpload(policy, AbortSignal.aborted), null);
});
