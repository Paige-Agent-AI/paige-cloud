import assert from "node:assert/strict";
import test from "node:test";
import { createProtectedSourceEvidenceReader } from "./source-admission-evidence-reader.mjs";
import { evidenceContract, evidenceDigest } from "./source-admission-worker.mjs";
import { verifyProtectedSource } from "./verify-protected-source.mjs";

const repository = "PAIGE-Example/Cloud";
const path = "/repos/" + repository;
const approved = Object.freeze({
  repositoryId: "117", workflowRunId: "23", runAttempt: "2", rulesetId: "7",
  checkIntegrationId: "19", checkContext: "validate-owner-view",
  ref: "refs/heads/cloud-proof/source-delivery", workflowPath: ".github/workflows/source.yml",
  workflowCommit: "a".repeat(40), sourceCommit: "b".repeat(40),
  bucket: "example-cloud-archives", key: "approved/source.zip", versionId: "version1",
  sha256: "c".repeat(64), byteCount: "123",
});
const request = Object.freeze({
  bindingId: "5da181ac-d40a-4d4d-bf90-4fc4711fdcba",
  observationId: "4a953471-a0ce-483c-9e42-b24968bb7e11",
  repositoryId: approved.repositoryId, ref: approved.ref,
  sourceCommit: approved.sourceCommit, workflowPath: approved.workflowPath,
});
const event = { contract: evidenceContract, request };
const refPath = path + "/git/ref/heads/cloud-proof/source-delivery";
const rulesPath = path + "/rules/branches/cloud-proof%2Fsource-delivery";
const attemptPath = path + "/actions/runs/23/attempts/2";
const rulesetPath = path + "/rulesets/7";
const ref = { ref: approved.ref, object: { type: "commit", sha: approved.workflowCommit } };

function fixture(overrides = {}) {
  const reads = [];
  const scopes = [];
  const rules = [
    ...["pull_request", "non_fast_forward", "deletion"].map(type => ({ ruleset_id: 7, type })),
    { ruleset_id: 7, type: "required_status_checks", parameters: {
      strict_required_status_checks_policy: true, required_status_checks: [
        { context: "validate-owner-view", integration_id: 19 },
      ],
    } },
  ];
  const base = {
    [path]: { id: 117, full_name: repository },
    [rulesPath]: rules,
    [attemptPath]: {
      id: 23, run_attempt: 2, head_sha: approved.workflowCommit, head_branch: "cloud-proof/source-delivery",
      path: approved.workflowPath, event: "push", status: "completed", conclusion: "success",
      repository: { id: 117 }, head_repository: { id: 117 }, privateDetail: "excluded",
    },
  };
  const observe = createProtectedSourceEvidenceReader({
    readApprovedSource: overrides.selection ?? (async () => ({
      bindingId: request.bindingId, approved: { ...approved, privateDetail: "excluded" }, repository,
    })),
    readGitHub: async route => {
      reads.push(route);
      assert.notEqual(route, rulesetPath);
      if (route === rulesPath && overrides.effective) return overrides.effective(reads, rules);
      return route === refPath ? (overrides.ref?.(reads) ?? ref) : (overrides.responses?.[route] ?? base[route]);
    },
    readRuleset: async route => {
      scopes.push(route);
      assert.equal(route, rulesetPath);
      const current = { id: 7, target: "branch", enforcement: "active", bypass_actors: [],
        updated_at: "2026-12-01T13:03:23.874-05:00",
        rules: rules.map(({ type, parameters }) => ({ type, ...(parameters && { parameters }) })).reverse() };
      return overrides.governed?.(scopes, current) ?? overrides.ruleset ?? current;
    },
  });
  return { observe, reads, scopes };
}

test("the existing worker verifies a pinned GitHub observation and separate versioned archive", async () => {
  const { observe, reads, scopes } = fixture();
  const envelope = await observe(event);
  assert.equal(envelope.contract, evidenceContract);
  assert.equal(envelope.requestSha256, evidenceDigest(request));
  assert.equal(envelope.evidence.run.privateDetail, undefined);
  assert.equal(envelope.evidence.approved.privateDetail, undefined);
  assert.deepEqual(reads, [refPath, path, rulesPath, attemptPath, refPath, rulesPath]);
  assert.deepEqual(scopes, [rulesetPath, rulesetPath]);
  const result = verifyProtectedSource({
    ...envelope.evidence,
    archive: { bucket: approved.bucket, key: approved.key, head: {
      VersionId: approved.versionId, ContentLength: Number(approved.byteCount),
      ChecksumSHA256: Buffer.from(approved.sha256, "hex").toString("base64"),
      ChecksumType: "FULL_OBJECT", ServerSideEncryption: "AES256",
    } },
  });
  assert.equal(result.state, "provider_evidence_verified");
  assert.equal(result.sourceProof.sourceCommit, approved.sourceCommit);
});

test("the reader requires explicit no-bypass evidence and the active effective ruleset", async () => {
  const ruleset = { id: 7, target: "branch", enforcement: "active" };
  for (const overrides of [
    { ruleset },
    { ruleset: { ...ruleset, bypass_actors: [{ actor_id: 1 }] } },
    { ruleset: { ...ruleset, target: "tag", bypass_actors: [] } },
    { responses: { [rulesPath]: [{ ruleset_id: 8, type: "pull_request" }] } },
  ]) await assert.rejects(fixture(overrides).observe(event), /differs/);
});

test("a changed ref, repository reassignment, or substituted run attempt is denied", async () => {
  await assert.rejects(fixture({
    ref: reads => reads.filter(i => i === refPath).length === 1 ? ref :
      { ...ref, object: { ...ref.object, sha: "f".repeat(40) } },
  }).observe(event), /changed during/);
  await assert.rejects(fixture({ responses: {
    [path]: { id: 118, full_name: repository },
  } }).observe(event), /differs/);
  await assert.rejects(fixture({ responses: {
    [attemptPath]: { id: 23, run_attempt: 3, head_sha: approved.workflowCommit },
  } }).observe(event), /differs/);
});

test("unsanctioned caller fields or a mismatched protected binding never query the provider", async () => {
  const one = fixture();
  await assert.rejects(one.observe({ ...event, request: { ...request, repository: "other/repo" } }), /Invalid/);
  await assert.rejects(one.observe({ ...event, request: { ...request, ref: "refs/heads/../admin" } }), /Invalid/);
  assert.deepEqual(one.reads, []);
  const two = fixture({ selection: async () => ({ bindingId: request.observationId, approved, repository }) });
  await assert.rejects(two.observe(event), /unavailable/);
  assert.deepEqual(two.reads, []);
});

test("unchanged branch head cannot conceal rules removed between GitHub reads", async () => {
  await assert.rejects(fixture({ governed: (_, value) => ({
    ...value, rules: value.rules.filter(rule => rule.type !== "required_status_checks"),
  }) }).observe(event), /rule evidence differs/);
  await assert.rejects(fixture({
    effective: (reads, rules) => reads.filter(route => route === rulesPath).length === 1 ? rules : rules.slice(1),
    governed: (reads, actual) => reads.length === 1 ? actual : {
      ...actual, rules: actual.rules.filter(rule => rule.type !== "pull_request"),
    },
  }).observe(event), /rules changed/);
});

test("an approval withdrawn during provider collection cannot issue an observation", async () => {
  let reads = 0;
  await assert.rejects(fixture({ selection: async () => ++reads === 1 ? {
    bindingId: request.bindingId, approved, repository,
  } : null }).observe(event), /Approved source changed/);
  assert.equal(reads, 2);
});

test("a ruleset observation requires a real provider revision and holds when it changes", async () => {
  for (const updated_at of [
    undefined, null, "", "2026-12-01", "2026-13-01T13:03:23Z",
    "2026-02-30T13:03:23Z", "2026-02-29T13:03:23Z", "2026-04-31T13:03:23Z", "2026-12-01T24:00:00Z",
  ]) {
    await assert.rejects(fixture({ governed: (_, value) => ({ ...value, updated_at }) }).observe(event),
      /ruleset revision is unavailable/);
  }
  for (const updated_at of [undefined, "2026-12-01T13:03:23.875-05:00"]) {
    await assert.rejects(fixture({ governed: (reads, value) => reads.length === 1 ? value :
      { ...value, updated_at },
    }).observe(event), /Protected rules changed/);
  }
  const leapDay = fixture({ governed: (_, value) => ({ ...value, updated_at: "2024-02-29T13:03:23.874-05:00" }) });
  assert.equal((await leapDay.observe(event)).requestSha256, evidenceDigest(request));
});
