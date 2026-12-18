import assert from "node:assert/strict";
import test from "node:test";
import { acceptWorkReadback, createWorkReplyLedger, createWorkRequest, WORK_CONTRACT_VERSION,
  WORK_READBACK_FIELDS, WORK_REQUEST_FIELDS } from "./work-contract.mjs";

const organization = "00000000-0000-4000-8000-000000000001";
const operationId = "00000000-0000-4000-8000-000000000010";
const workId = "00000000-0000-4000-8000-000000000020";
const now = new Date("2026-12-01T00:00:00Z");
const clock = () => now;
const validUntil = "2026-12-01T00:20:00Z";

const request = overrides => createWorkRequest({ organization, project: "workspace", application: "app",
  environment: "production", operationId, attempt: 1, action: "read", validUntil, ...overrides }, clock);
const readback = overrides => ({ version: WORK_CONTRACT_VERSION, operationId, workId, workVersion: "2",
  attempt: 1, status: "found", ...overrides });

test("one request and readback round trip without inventing fields or timestamps", () => {
  const value = request();
  assert.ok(Object.isFrozen(value));
  assert.deepEqual(Object.keys(value), WORK_REQUEST_FIELDS);
  assert.equal(Object.values(value).some(item => item instanceof Date), false);
  const accepted = acceptWorkReadback(value, readback());
  assert.ok(Object.isFrozen(accepted));
  assert.deepEqual(Object.keys(accepted), WORK_READBACK_FIELDS);
  assert.deepEqual(accepted, readback());
});

test("foreign, malformed and drifted envelopes are withheld", () => {
  assert.equal(request({ organization: "not-a-uuid" }), null);
  assert.equal(request({ environment: "staging" }), null);
  assert.equal(request({ attempt: 0 }), null);
  assert.equal(request({ action: "execute-anything" }), null);
  assert.equal(request({ extra: "field" }), null);
  const value = request();
  assert.equal(acceptWorkReadback(value, { ...readback(), version: "paige.cloud.work-contract.v0" }), null);
  assert.equal(acceptWorkReadback(value, { ...readback(), operationId: "00000000-0000-4000-8000-000000000099" }), null);
  assert.equal(acceptWorkReadback(value, { ...readback(), attempt: 2 }), null);
  assert.equal(acceptWorkReadback(value, { ...readback(), status: "maybe" }), null);
  assert.equal(acceptWorkReadback(value, { ...readback(), workId: "not-a-uuid" }), null);
  assert.equal(acceptWorkReadback(value, { ...readback(), workVersion: 2 }), null);
  assert.equal(acceptWorkReadback(value, { ...readback(), status: "absent" }), null);
  assert.equal(acceptWorkReadback(value, { ...readback(), extra: true }), null);
  assert.deepEqual(acceptWorkReadback(value, readback({ status: "absent", workId: null, workVersion: null })),
    { ...readback(), status: "absent", workId: null, workVersion: null });
});

test("expired or stale authority never reaches the producer", () => {
  assert.equal(request({ validUntil: "2026-11-30T23:59:59Z" }), null);
  assert.ok(request({ validUntil: "2026-12-01T00:00:01Z" }));
  let later = now;
  const changingClock = () => later;
  const value = createWorkRequest({ organization, project: "workspace", application: "app",
    environment: "preview", operationId, attempt: 1, action: "lifecycle", validUntil }, changingClock);
  assert.ok(value);
  later = new Date("2026-12-01T00:20:00Z");
  assert.equal(createWorkRequest(value, changingClock), null);
});

test("lost reply stays unknown and replay is idempotent or refused", () => {
  const ledger = createWorkReplyLedger();
  const value = request();
  assert.deepEqual(ledger.read(operationId), { status: "unknown" });
  assert.equal(ledger.record(value, { ...readback(), status: "unknown", workId: null, workVersion: null }),
    null);
  assert.deepEqual(ledger.read(operationId), { status: "unknown" });
  const first = ledger.record(value, readback());
  assert.deepEqual(first, readback());
  assert.equal(ledger.record(value, readback()), first);
  assert.equal(ledger.record(value, readback({ workVersion: "3" })), null);
  assert.deepEqual(ledger.read(operationId), first);
  assert.deepEqual(ledger.read("00000000-0000-4000-8000-000000000098"), { status: "unknown" });
});
