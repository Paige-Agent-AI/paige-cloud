import assert from "node:assert/strict";
import test from "node:test";
import { createReconstructedNativeWork } from "./work-native-conformance.mjs";
import { createWorkReceiving } from "./work-receiving.mjs";

// Synthetic integration of the implemented receiving adapter with the
// reconstructed native model. This is not managed production evidence.
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope = { organization: id(1), project: "workspace", application: "app", environment: "production" };
const cutoff = "2026-12-01T00:20:00Z";
const validUntil = "2026-12-01T00:20:00Z";
const operationId = id(10);
const key = { ...scope, sponsorId: id(2), connectionId: id(3), workId: id(4), workVersion: "2",
  attempt: 1, threadId: id(5), proposalId: id(6), proposalDigest: "a".repeat(64) };

function setup() {
  let now = new Date("2026-12-01T00:19:00Z");
  const native = createReconstructedNativeWork({ clock: () => now, scope });
  const receiving = createWorkReceiving({ native, clock: () => now });
  return { native, receiving, at: date => { now = new Date(date); } };
}

test("one receive completes, settles and replays the same readback", async () => {
  const f = setup();
  const first = await f.receiving.receive({ key, cutoff, operationId, validUntil });
  assert.equal(first.status, "completed");
  assert.equal(first.readback.status, "found");
  assert.equal(first.readback.workVersion, "3");
  assert.deepEqual(f.native.counters(), { marks: 1, completions: 1, settlements: 1 });
  const replay = await f.receiving.receive({ key, cutoff, operationId, validUntil });
  assert.equal(replay.status, "replayed");
  assert.deepEqual(replay.readback, first.readback);
  assert.deepEqual(f.native.counters(), { marks: 1, completions: 1, settlements: 1 });
});

test("concurrent duplicates join one operation and settle one mark once", async () => {
  const f = setup();
  const [first, second] = await Promise.all([
    f.receiving.receive({ key, cutoff, operationId, validUntil }),
    f.receiving.receive({ key, cutoff, operationId, validUntil })
  ]);
  assert.deepEqual(first, second);
  assert.equal(first.readback.workVersion, "3");
  assert.deepEqual(f.native.counters(), { marks: 1, completions: 1, settlements: 1 });
});

test("a lost acknowledgment is reconciled once without a second mark", async () => {
  const f = setup();
  f.native.loseNextReply();
  const result = await f.receiving.receive({ key, cutoff, operationId, validUntil });
  assert.equal(result.status, "replayed");
  assert.equal(result.readback.status, "found");
  assert.deepEqual(f.native.counters(), { marks: 1, completions: 1, settlements: 1 });
});

function memoryStore() {
  const entries = new Map();
  return { entries,
    async read(id) { return entries.get(id) ?? null; },
    async write(id, value) {
      const prior = entries.get(id);
      if (prior) return JSON.stringify(prior) === JSON.stringify(value);
      entries.set(id, value);
      return true;
    } };
}

test("a durable operation identity survives a process restart", async () => {
  const f = setup();
  const store = memoryStore();
  const first = createWorkReceiving({ native: f.native, store, clock: () => new Date("2026-12-01T00:19:00Z") });
  const completed = await first.receive({ key, cutoff, operationId, validUntil });
  assert.equal(completed.status, "completed");
  assert.ok(store.entries.has(operationId));
  const counters = f.native.counters();
  // A new process with the same durable store replays without touching Work.
  const restarted = createWorkReceiving({ native: f.native, store, clock: () => new Date("2026-12-01T00:19:30Z") });
  const replay = await restarted.receive({ key, cutoff, operationId, validUntil });
  assert.equal(replay.status, "replayed");
  assert.deepEqual(replay.readback, completed.readback);
  assert.deepEqual(f.native.counters(), counters);
});

test("an unpersisted outcome stays unknown and is reconciled once on retry", async () => {
  const f = setup();
  let failWrite = true;
  const entries = new Map();
  const store = {
    async read(id) { return entries.get(id) ?? null; },
    async write(id, value) {
      if (failWrite) return false;
      entries.set(id, value);
      return true;
    }
  };
  const receiving = createWorkReceiving({ native: f.native, store,
    clock: () => new Date("2026-12-01T00:19:00Z") });
  const uncertain = await receiving.receive({ key, cutoff, operationId, validUntil });
  assert.equal(uncertain.status, "unknown");
  assert.equal(f.native.counters().marks, 1);
  failWrite = false;
  const recovered = await receiving.receive({ key, cutoff, operationId, validUntil });
  assert.equal(recovered.status, "replayed");
  assert.ok(entries.has(operationId));
  assert.equal(f.native.counters().marks, 1);
});

test("expired authority, foreign scope and a passed cutoff never start native work", async () => {
  const expired = setup();
  expired.at("2026-12-01T00:20:00Z");
  assert.equal((await expired.receiving.receive({ key, cutoff, operationId, validUntil })).status, "denied");
  assert.deepEqual(expired.native.counters(), { marks: 0, completions: 0, settlements: 0 });

  const foreign = setup();
  assert.equal((await foreign.receiving.receive({ key: { ...key, organization: id(98) }, cutoff, operationId, validUntil })).status, "withheld");
  assert.deepEqual(foreign.native.counters(), { marks: 0, completions: 0, settlements: 0 });

  const late = setup();
  late.at(cutoff);
  assert.equal((await late.receiving.receive({ key, cutoff, operationId,
    validUntil: "2026-12-01T00:30:00Z" })).status, "withheld");
  assert.deepEqual(late.native.counters(), { marks: 0, completions: 0, settlements: 0 });
});
