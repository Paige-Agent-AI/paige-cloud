import assert from "node:assert/strict";
import test from "node:test";
import { createAskPreviewBuildEffectRecords } from "./ask-preview-build-effect-records.mjs";

const id = n => `00000000-0000-4000-8000-00000000000${n}`;
const work = { workId: id(1), operationId: id(2), workVersion: "1", attempt: 1 };
const marked = { workId: work.workId, operationId: work.operationId, markedVersion: "2", attempt: 1 };
const claim = { organization: "e5e8967a-215f-4716-8daa-3b6346e08c0d", project: "ask-paige", application: "ask-paige",
  environment: "preview", repositoryId: "1491701857", bindingId: id(3), installationId: "42",
  ref: "refs/heads/ask-preview-reviewed", commit: "306728536cb8c53a321f43b7172e8042846c7453",
  grantId: id(4), grantGeneration: "1" };
const signal = new AbortController().signal;

test("reads and records the source against the current fixed pre-mark claim", async () => {
  const calls = [];
  const store = createAskPreviewBuildEffectRecords({ actor: id(5), claim,
    async queryOne(sql, params, suppliedSignal) {
      calls.push({ sql, params });
      assert.equal(suppliedSignal, signal);
      assert.deepEqual(JSON.parse(params.claim), claim);
      return sql.includes("claim_ask_preview_build_source_v1")
        ? { artifactOperationId: id(6), publishNotAfter: "2026-12-11T08:00:00.000Z" } : true;
    } });
  const permit = await store.claimPublication(work, signal);
  assert.equal(permit.status, "claimed");
  assert.equal(permit.installationId, "42");
  assert.equal(await store.canPublish({ work, artifactOperationId: id(7), bindingId: claim.bindingId }, signal), false);
  assert.equal(await store.canPublish({ work, bindingId: claim.bindingId }, signal), false);
  assert.equal(await store.recordPublication({ work, bindingId: claim.bindingId,
    publication: { artifactOperationId: id(6), sourceArchive: { versionId: "existing" } } }, signal), true);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].params.version, "1");
});

test("binds sender use and settlement to the exact marked selector and provider issuance", async () => {
  const calls = [];
  const store = createAskPreviewBuildEffectRecords({ actor: id(5), claim,
    async queryOne(sql, params) { calls.push({ sql, params }); return true; } });
  const caller = { accessKeyIdSha256: "a".repeat(64) };
  const launch = { artifactOperationId: id(6) };
  await store.claimSender(marked, launch, caller);
  await store.canSend(marked, launch, id(8), caller);
  await store.settleSender({ work: marked, sendId: id(8) });
  await store.readSender(marked);
  assert.ok(calls.every(({ params }) => params.version === "2" && params.operation === work.operationId));
  assert.deepEqual(JSON.parse(calls[1].params.issuer), caller);
  assert.equal(calls[2].params.send, id(8));
  assert.equal(calls[2].params.build, null);
  assert.equal(calls[3].params.issuer, undefined);
  await assert.rejects(async () => store.readSender(work), /Exact Work attempt/);
  assert.throws(() => createAskPreviewBuildEffectRecords({ actor: id(5), claim: { ...claim, commit: "b".repeat(40) },
    queryOne: () => true }), /Exact approved/);
});

test("a predecessor archive remains separate from a retry's verified source", async () => {
  const retained = { versionId: "verified-predecessor" };
  const plan = { artifactOperationId: id(6), retainedPublicationId: id(7),
    publishNotAfter: "2026-12-11T08:00:00.000Z", sourceArchive: null, retainedSourceArchive: retained };
  const port = createAskPreviewBuildEffectRecords({ actor: id(5), claim, queryOne: async () => plan });
  const permit = await port.claimPublication(work, signal);
  assert.deepEqual(permit.retainedArchive, retained);
  assert.equal(permit.retainedPublicationId, id(7));

  plan.sourceArchive = retained;
  plan.retainedSourceArchive = null;
  assert.equal(await port.claimPublication(work, signal), null);
});
