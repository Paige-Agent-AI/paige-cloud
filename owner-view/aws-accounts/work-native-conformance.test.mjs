import assert from "node:assert/strict";
import test from "node:test";
import { acceptWorkReadback, createWorkReplyLedger, createWorkRequest } from "./work-contract.mjs";
import { canonicalWorkKey, createReconstructedNativeWork } from "./work-native-conformance.mjs";

// Synthetic reconstruction fixtures - not original Work evidence.
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope = { organization: id(1), project: "workspace", application: "app", environment: "production" };
const cutoff = "2026-12-01T00:20:00Z";
const key = (overrides = {}) => ({ ...scope, sponsorId: id(2), connectionId: id(3), workId: id(4),
  workVersion: "2", attempt: 1, threadId: id(5), proposalId: id(6), proposalDigest: "a".repeat(64), ...overrides });
const intent = operationId => ({ action: "start", operationId });
const operation = id(10);

function setup() {
  let now = new Date("2026-12-01T00:19:59.999Z");
  const native = createReconstructedNativeWork({ clock: () => now, scope });
  return { native, at: date => { now = new Date(date); } };
}

test("one accepted intent produces exactly one mark and completion across replay", async () => {
  const f = setup();
  const first = await f.native.start({ key: key(), cutoff, intent: intent(operation) });
  assert.equal(first.status, "completed");
  assert.deepEqual(f.native.counters(), { marks: 1, completions: 1, settlements: 0 });
  const replay = await f.native.start({ key: key(), cutoff, intent: intent(operation) });
  assert.equal(replay.status, "replayed");
  assert.deepEqual(replay.receipt, first.receipt);
  assert.deepEqual(f.native.counters(), { marks: 1, completions: 1, settlements: 0 });
  assert.equal((await f.native.start({ key: key(), cutoff, intent: intent(id(11)) })).status, "conflict");
  assert.deepEqual(f.native.counters(), { marks: 1, completions: 1, settlements: 0 });
});

test("the exclusive cutoff holds across a backward wall-clock step", async () => {
  const f = setup();
  assert.equal((await f.native.start({ key: key(), cutoff, intent: intent(operation) })).status, "completed");
  f.at(cutoff);
  assert.equal((await f.native.start({ key: key({ workId: id(20) }), cutoff, intent: intent(id(12)) })).status, "withheld");
  f.at("2026-12-01T00:10:00Z");
  assert.equal((await f.native.start({ key: key({ workId: id(20) }), cutoff, intent: intent(id(12)) })).status, "withheld");
  assert.deepEqual(f.native.counters(), { marks: 1, completions: 1, settlements: 0 });
});

test("a lost acknowledgment keeps the same durable outcome and adds no second effect", async () => {
  const f = setup();
  f.native.loseNextReply();
  await assert.rejects(() => f.native.start({ key: key(), cutoff, intent: intent(operation) }),
    /Simulated lost native acknowledgment/);
  assert.deepEqual(f.native.counters(), { marks: 1, completions: 1, settlements: 0 });
  const retry = await f.native.start({ key: key(), cutoff, intent: intent(operation) });
  assert.equal(retry.status, "replayed");
  assert.deepEqual(f.native.counters(), { marks: 1, completions: 1, settlements: 0 });
});

test("a substituted mark or reply settles nothing", async () => {
  const f = setup();
  const started = await f.native.start({ key: key(), cutoff, intent: intent(operation) });
  assert.equal(f.native.settle({ key: key(), mark: "mark:other", operationId: operation }).status, "withheld");
  assert.equal(f.native.settle({ key: key(), mark: started.receipt.mark, operationId: id(99) }).status, "withheld");
  assert.equal(f.native.settle({ key: key({ workId: id(20) }), mark: started.receipt.mark, operationId: operation }).status, "withheld");
  assert.deepEqual(f.native.counters(), { marks: 1, completions: 1, settlements: 0 });
  assert.equal(f.native.settle({ key: key(), mark: started.receipt.mark, operationId: operation }).status, "acknowledged");
  assert.deepEqual(f.native.counters(), { marks: 1, completions: 1, settlements: 1 });
});

test("a foreign scope or malformed attempt key reaches no native start", async () => {
  const f = setup();
  for (const foreign of [key({ organization: id(98) }), key({ project: "other" }), key({ application: "other" }),
    key({ environment: "preview" }), key({ attempt: 2 }), key({ proposalDigest: "short" }),
    { ...key(), extra: true }]) {
    assert.equal((await f.native.start({ key: foreign, cutoff, intent: intent(operation) })).status, "withheld");
  }
  assert.ok(canonicalWorkKey(key()));
  assert.equal(canonicalWorkKey(key({ attempt: 2 })), null);
  assert.deepEqual(f.native.counters(), { marks: 0, completions: 0, settlements: 0 });
});

test("the reconstructed outcome flows through the versioned envelope and reply ledger", async () => {
  const f = setup();
  const request = createWorkRequest({ ...scope, operationId: operation, attempt: 1, action: "read",
    validUntil: "2026-12-01T00:20:00Z" }, () => new Date("2026-12-01T00:19:00Z"));
  assert.ok(request);
  const started = await f.native.start({ key: key(), cutoff, intent: intent(operation) });
  const readback = { version: request.version, operationId: operation, workId: id(4),
    workVersion: started.receipt.workVersion, attempt: 1, status: "found" };
  const accepted = acceptWorkReadback(request, readback);
  assert.deepEqual(accepted, readback);
  const ledger = createWorkReplyLedger();
  assert.deepEqual(ledger.record(request, accepted), accepted);
  assert.deepEqual(ledger.record(request, accepted), accepted);
  assert.equal(ledger.record(request, { ...accepted, workVersion: "9" }), null);
  assert.deepEqual(f.native.counters(), { marks: 1, completions: 1, settlements: 0 });
});
