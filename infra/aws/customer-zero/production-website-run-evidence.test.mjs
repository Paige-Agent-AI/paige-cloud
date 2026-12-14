import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createProductionWebsiteEventFinalizer, createProductionWebsiteRunRecorder } from "./production-website-run-evidence.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const actor = "00000000-0000-4000-8000-000000000001";
const organization = "00000000-0000-4000-8000-000000000002";
const reviewId = "00000000-0000-4000-8000-000000000003";
const operationId = "00000000-0000-4000-8000-000000000004";
const bindingId = "00000000-0000-4000-8000-000000000005";
const scope = { organization, project: "shop", application: "website", environment: "production" };
const source = { repositoryId: "63", ref: "refs/heads/main", commit: "a".repeat(40), workflowId: "6", runId: "9", runAttempt: "2" };
const selection = { actor, reviewId, operationId, scope, run: { ...source, evidenceInstallationId: "17" } };
const archive = Buffer.from("local signed-archive transport fixture");
const artifact = { id: "20", sha256: hash(archive) };
const now = Date.parse("2026-12-14T00:00:00Z");
const proof = { status: "current", actor, reviewId, operationId, scope, bindingId, ...source,
  reviewEvidenceSha256: "b".repeat(64), ciEvidenceSha256: "c".repeat(64), validUntil: "2026-12-14T00:00:30Z" };

function fixture(build = createProductionWebsiteRunRecorder, extra = {}) {
  const saved = [];
  const requests = [];
  const policy = { status: "current", actor, reviewId, operationId, scope, bindingId, ...source,
    repository: "customer/shop", workflowPath: ".github/workflows/build.yml", validUntil: "2026-12-14T00:00:43Z",
    artifacts: { site: { id: artifact.id, digest: `sha256:${artifact.sha256}` } }, staticOnly: true,
    limits: { files: 10, bytes: 4096, archiveBytes: 4096 } };
  const files = [{ path: "style.css", bytes: Buffer.from("body{}") }, { path: "index.html", bytes: Buffer.from("<!doctype html>") }];
  const receipt = { status: "verified", scope, bindingId, ...source, artifactId: artifact.id, artifactSha256: artifact.sha256 };
  const run = { id: 9, run_attempt: 2, workflow_id: 6, path: policy.workflowPath, head_sha: source.commit, head_branch: "main", event: "push",
    status: "completed", conclusion: "success", repository: { id: 63 }, head_repository: { id: 63 } };
  const metadata = { id: 20, expired: false, digest: policy.artifacts.site.digest, size_in_bytes: archive.length,
    workflow_run: { id: 9, head_sha: source.commit, head_branch: "main", repository_id: 63, head_repository_id: 63 } };
  const record = build({ clock: () => now,
    async loadPackagePolicy(selected) { assert.deepEqual(selected, selection); return policy; },
    async openEvidenceReader() {
      return Object.assign(async url => {
        requests.push(url);
        if (url.endsWith("/actions/runs/9/attempts/2")) return Response.json(run);
        if (url.endsWith("/actions/artifacts/20")) return Response.json(metadata);
        throw new Error("Unexpected GitHub request");
      }, { async readArtifact(id, size) { assert.equal(id, artifact.id); assert.equal(size, archive.length); return archive; } });
    },
    async verifyAttemptUpload() { return receipt; },
    async unpackWebsite(bytes) { assert.deepEqual(bytes, archive); return files; },
    async recordVerifiedRun(input) { saved.push(input); return "committed"; },
    ...extra,
  });
  return { record, policy, receipt, files, saved, requests };
}

test("only the independently attested website archive becomes immutable Work package evidence", async () => {
  const f = fixture();
  assert.equal(await f.record({ selection, proof }), "committed");
  const inventory = [...f.files].sort((left, right) => left.path.localeCompare(right.path))
    .map(({ path, bytes }) => ({ path, bytes: bytes.length, sha256: hash(bytes) }));
  assert.deepEqual(f.saved, [{ selection, proof,
    website: { source, artifact, revision: hash(JSON.stringify(inventory)), inventory, limits: { files: 10, bytes: 4096 }, staticOnly: true },
    validUntil: "2026-12-14T00:00:30.000Z" }]);
  assert.equal(f.requests.length, 2);
  assert.equal(Object.isFrozen(f.saved[0].website.inventory), true);
  assert.equal("objects" in f.saved[0].website, false);
});

test("the managed event finalizer sends the exact resolved review and signed package through one fixed Accounts call", async () => {
  const grantId = "00000000-0000-4000-8000-000000000006";
  const calls = [];
  const approval = { reviewId, generation: "1", evidence: { evidenceInstallationId: "17", workflowId: source.workflowId,
    runId: source.runId, runAttempt: source.runAttempt, reviewerId: "41", approvalId: "23", workflowSha256: "e".repeat(64) } };
  const bound = { status: "current", actor, reviewId, operationId, grantId, scope, validUntil: "2026-12-14T00:00:25Z",
    source: { ...scope, bindingId, repositoryId: source.repositoryId, ref: source.ref, commit: source.commit, installationId: "17" },
    approval };
  const pinned = { ...proof, installationId: "17", verifiedDecision: { grantId, reviewUntil: bound.validUntil, approval } };
  let decision = bound;
  let result = "committed";
  const f = fixture(createProductionWebsiteEventFinalizer, {
    async loadAuthorizedDecision(actual) { assert.deepEqual(actual, selection); return decision; },
    async queryAccounts(sql, args, signal) {
      assert.match(sql, /cloud_accounts\.finalize_github_production_website_event_v1\(/);
      assert.equal(signal.aborted, false);
      calls.push(args);
      return result;
    },
  });
  for (const change of [{ runAttempt: "1" }, { reviewerId: "44" }, { approvalId: "24" }, { workflowSha256: "f".repeat(64) }]) {
    decision = { ...bound, approval: { ...approval, evidence: { ...approval.evidence, ...change } } };
    assert.equal(await f.record({ selection, proof: pinned }), "denied");
  }
  decision = { ...bound, source: { ...bound.source, application: "foreign" } };
  assert.equal(await f.record({ selection, proof: pinned }), "denied");
  assert.equal(calls.length, 0);
  decision = bound;
  assert.equal(await f.record({ selection, proof: pinned }), "committed");
  const first = calls[0];
  assert.deepEqual({ ...first, approval: JSON.parse(first.approval), website: JSON.parse(first.website),
    proof: JSON.parse(first.proof), source: JSON.parse(first.source) }, {
    tenant: organization, actor, project: scope.project, application: scope.application, review: reviewId,
    operation: operationId, grant: grantId, binding: bindingId,
    approval: { ...approval, reviewEvidenceSha256: proof.reviewEvidenceSha256, ciEvidenceSha256: proof.ciEvidenceSha256 },
    website: { source, artifact, revision: JSON.parse(first.website).revision, inventory: JSON.parse(first.website).inventory,
      limits: { files: 10, bytes: 4096 }, staticOnly: true },
    proof: { reviewEvidenceSha256: proof.reviewEvidenceSha256, ciEvidenceSha256: proof.ciEvidenceSha256 },
    source: bound.source, reviewUntil: bound.validUntil, packageUntil: "2026-12-14T00:00:30.000Z",
  });
  result = "same";
  assert.equal(await f.record({ selection, proof: pinned }), "same");
  assert.deepEqual(calls[1], first);
  result = null;
  assert.equal(await f.record({ selection, proof: pinned }), "outcome_unknown");

  const policyRevision = "00000000-0000-4000-8000-000000000007";
  const generation = "00000000-0000-4000-8000-000000000008";
  decision = { ...bound, automatic: { policyRevision, generation } };
  const automatic = { ...pinned, automaticAdmission: { policyRevision, generation, mergedAt: "2026-12-13T17:45:00.000001-06:00" },
    mergeProofSha256: "d".repeat(64) };
  const earlierCalls = calls.length;
  assert.equal(await f.record({ selection, proof: pinned }), "denied");
  for (const change of [{ generation: grantId }, { policyRevision: grantId }, { mergedAt: "2026-02-30T03:04:05Z" }]) {
    assert.equal(await f.record({ selection, proof: { ...automatic,
      automaticAdmission: { ...automatic.automaticAdmission, ...change } } }), "denied");
  }
  assert.equal(calls.length, earlierCalls);
  result = "committed";
  assert.equal(await f.record({ selection, proof: automatic }), "committed");
  assert.deepEqual(JSON.parse(calls.at(-1).proof).automaticPin, {
    policyRevision, generation, mergedAt: "2026-12-13T23:45:00.000001000Z", mergeProofSha256: automatic.mergeProofSha256,
  });
  const automaticWrite = calls.at(-1);
  assert.equal(await f.record({ selection, proof: { ...automatic,
    automaticAdmission: { policyRevision, generation, mergedAt: "2026-12-13T23:45:00.000001000Z" } } }), "committed");
  assert.deepEqual(calls.at(-1), automaticWrite);

  decision = { ...decision, projectPolicyRevision: grantId };
  const enrolled = { ...automatic, verifiedDecision: { ...automatic.verifiedDecision, projectPolicyRevision: grantId } };
  const previousWrites = calls.length;
  assert.equal(await f.record({ selection, proof: automatic }), "denied");
  assert.equal(await f.record({ selection, proof: { ...enrolled,
    verifiedDecision: { ...enrolled.verifiedDecision, projectPolicyRevision: bindingId } } }), "denied");
  assert.equal(calls.length, previousWrites);
  assert.equal(await f.record({ selection, proof: enrolled }), "committed");
  assert.equal(JSON.parse(calls.at(-1).proof).projectPolicyRevision, grantId);
});

test("foreign scope, changed upload and reserved application routes cannot create a website decision", async () => {
  const f = fixture();
  f.policy.scope = { ...scope, application: "other" };
  assert.equal(await f.record({ selection, proof }), "denied");
  assert.equal(f.requests.length, 0);
  f.policy.scope = scope;
  f.receipt.runAttempt = "1";
  assert.equal(await f.record({ selection, proof }), "denied");
  f.receipt.runAttempt = "2";
  f.files.push({ path: "sign-in.html", bytes: Buffer.from("no") });
  assert.equal(await f.record({ selection, proof }), "denied");
  assert.deepEqual(f.saved, []);
});

test("a completed run resolves its own configured website upload before signature verification", async () => {
  const lookups = [];
  const name = `cloud-site-${source.commit}-attempt-${source.runAttempt}`;
  const metadata = { id: 20, name, expired: false, expires_at: "2026-12-15T00:00:00Z",
    digest: `sha256:${artifact.sha256}`, size_in_bytes: archive.length,
    workflow_run: { id: 9, head_sha: source.commit, head_branch: "main", repository_id: 63, head_repository_id: 63 } };
  const run = { id: 9, run_attempt: 2, workflow_id: 6, path: ".github/workflows/build.yml", head_sha: source.commit,
    head_branch: "main", event: "push", status: "completed", conclusion: "success", repository: { id: 63 }, head_repository: { id: 63 } };
  let list = { total_count: 1, artifacts: [metadata] };
  let nextPage = false;
  let downloads = 0;
  const f = fixture(createProductionWebsiteRunRecorder, {
    async openEvidenceReader(policy) {
      assert.equal(Date.parse(policy.validUntil), Date.parse(proof.validUntil));
      if (policy.phase === "website_artifact_lookup") {
        assert.equal(policy.artifacts, undefined);
        return async path => {
          lookups.push(path);
          return Response.json(list, { headers: nextPage ? { link: "<next>; rel=next" } : undefined });
        };
      }
      assert.deepEqual(policy.artifacts, { site: { id: artifact.id, digest: metadata.digest } });
      return Object.assign(async path => Response.json(path.endsWith("/attempts/2") ? run : metadata), {
        async readArtifact() { downloads++; return archive; },
      });
    },
  });
  delete f.policy.artifacts;
  Object.assign(f.policy, { siteArtifactPrefix: "cloud-site", evidenceInstallationId: "17" });
  const record = () => f.record({ selection, proof });
  assert.equal(await record(), "committed");
  assert.deepEqual(lookups, [`https://api.github.com/repos/customer/shop/actions/runs/9/artifacts?name=${name}&per_page=2`]);
  assert.deepEqual(f.saved[0].website.artifact, artifact);
  for (const invalid of [
    { total_count: 2, artifacts: [metadata] },
    { total_count: 1, artifacts: [{ ...metadata, name: name.replace(/-2$/, "-1") }] },
    { total_count: 1, artifacts: [{ ...metadata, workflow_run: { ...metadata.workflow_run, head_repository_id: 64 } }] },
    { total_count: 1, artifacts: [{ ...metadata, expires_at: "2026-12-14T00:00:00Z" }] },
  ]) {
    list = invalid;
    assert.equal(await record(), "denied");
  }
  list = { total_count: 1, artifacts: [metadata] };
  nextPage = true;
  assert.equal(await record(), "denied");
  nextPage = false;
  f.receipt.runAttempt = "1";
  assert.equal(await record(), "denied");
  f.policy.evidenceInstallationId = "18";
  const count = lookups.length;
  assert.equal(await record(), "denied");
  assert.equal(lookups.length, count);
  assert.equal(downloads, 1);
  assert.equal(f.saved.length, 1);
});
