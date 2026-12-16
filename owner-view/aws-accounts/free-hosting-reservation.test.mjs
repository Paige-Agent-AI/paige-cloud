import assert from "node:assert/strict";
import { test } from "node:test";
import { createFreeHostingReservation } from "./free-hosting-reservation.mjs";

const id = n => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const target = project => ({ organization: id(1), project, application: "website", environment: "production" });
const request = (operation, project = "first", actor = id(2)) => ({ actor, sessionRef: id(3), bindingId: id(4),
  operationId: id(operation), scope: target(project) });
const now = Date.parse("2026-12-16T18:00:00Z");
const cutoffAt = "2026-12-16T19:00:00.000Z";
const usage = { buildSeconds: 10, releases: 1, transferBytes: 50, storageBytes: 50 };

function fixture({ site = null, initial = 0, estimate = usage, response = receipt => receipt,
  authorityCutoff = cutoffAt, period = {}, advanceAfterPersist = 0, advanceAfterCommit = 0 } = {}) {
  const ledger = { billingAccount: id(5), site, periodStartsAt: "2026-12-01T00:00:00.000Z", periodEndsAt: "2027-01-01T00:00:00.000Z",
    encumbered: { buildSeconds: 0, releases: initial, transferBytes: 0, storageBytes: 0 }, ...period };
  const receipts = new Map();
  let chain = Promise.resolve();
  let denied = false;
  let time = now;

  // Only the fixture serializes in memory. Production must use the original
  // same-primary transaction across workers and all the account's targets.
  const port = (incoming, decide) => {
    const result = chain.then(() => decide({
      authority: denied ? { state: "denied" } : { ...incoming, offer: "free-v1", state: "eligible", cutoffAt: authorityCutoff,
        billingAccount: ledger.billingAccount, planRevision: id(6) },
      ledger, estimate, existing: receipts.get(incoming.operationId) ?? null,
      async persist(hold) {
        await Promise.resolve();
        ledger.site ??= hold.scope;
        for (const [meter, amount] of Object.entries(hold.amounts)) ledger.encumbered[meter] += amount;
        const receipt = { ...hold, state: "covered", reservationId: id(90 + receipts.size) };
        receipts.set(hold.operationId, receipt);
        time += advanceAfterPersist;
        return response(receipt);
      }
    })).then(decision => {
      time += advanceAfterCommit;
      return decision;
    });
    chain = result.then(() => undefined, () => undefined);
    return result;
  };
  return { reserve: createFreeHostingReservation(port, () => time), receipts, ledger, withdraw: () => { denied = true; } };
}

test("a second project and delegated actor cannot multiply the included site", async () => {
  const f = fixture();
  const [one, two] = await Promise.all([f.reserve(request(10)), f.reserve(request(11, "second", id(20)))]);
  assert.equal(one.state, "covered");
  assert.deepEqual(two, { state: "exhausted", limit: "sites" });
  assert.equal(f.receipts.size, 1);
});

test("one concurrent ordinary request gets the last included release", async () => {
  const f = fixture({ site: target("first"), initial: 9 });
  const [one, two] = await Promise.all([f.reserve(request(10)), f.reserve(request(11, "first", id(20)))]);
  assert.equal(one.state, "covered");
  assert.deepEqual(two, { state: "exhausted", limit: "releases" });
  assert.equal(f.ledger.encumbered.releases, 10);
});

test("an exact retry reuses its hold, with current authorization and original scope", async () => {
  const f = fixture();
  const one = await f.reserve(request(10));
  assert.deepEqual(await f.reserve(request(10)), one);
  assert.deepEqual(await f.reserve(request(10, "second")), { state: "conflict" });
  f.withdraw();
  assert.deepEqual(await f.reserve(request(10)), { state: "denied" });
  assert.equal(f.receipts.size, 1);
});

test("unknown measurement or site state is unavailable and does not reserve", async () => {
  for (const f of [fixture({ estimate: {} }), fixture({ site: { environment: "production" } })]) {
    assert.deepEqual(await f.reserve(request(10)), { state: "unavailable" });
    assert.equal(f.receipts.size, 0);
  }
});

test("incomplete returned amounts withhold coverage and retry reconciles the original hold", async () => {
  const f = fixture({ response: receipt => ({ ...receipt, amounts: { ...receipt.amounts, storageBytes: 0 } }) });
  assert.deepEqual(await f.reserve(request(10)), { state: "unavailable" });
  assert.equal(f.receipts.size, 1);
  assert.equal((await f.reserve(request(10))).state, "covered");
  assert.equal(f.ledger.encumbered.releases, 1);
});

test("noncanonical UTC in the authority, period or retained receipt withholds coverage", async () => {
  for (const f of [fixture({ authorityCutoff: "2027-02-29T00:00:00.000Z" }),
    fixture({ period: { periodStartsAt: "2026-11-31T00:00:00.000Z" } }),
    fixture({ period: { periodEndsAt: "2027-02-29T00:00:00.000Z" } })]) {
    assert.deepEqual(await f.reserve(request(10)), { state: "unavailable" });
    assert.equal(f.receipts.size, 0);
  }
  const f = fixture();
  assert.equal((await f.reserve(request(10))).state, "covered");
  f.receipts.get(id(10)).validUntil = "2027-02-29T00:00:00.000Z";
  assert.deepEqual(await f.reserve(request(10)), { state: "unavailable" });
  assert.equal(f.ledger.encumbered.releases, 1);
});

test("an acknowledgment at the exclusive cutoff keeps the original hold without granting coverage", async () => {
  const delay = Date.parse(cutoffAt) - now;
  for (const option of ["advanceAfterPersist", "advanceAfterCommit"]) {
    const f = fixture({ [option]: delay });
    assert.deepEqual(await f.reserve(request(10)), { state: "unavailable" });
    assert.equal(f.receipts.get(id(10)).validUntil, cutoffAt);
    assert.deepEqual(await f.reserve(request(10)), { state: "unavailable" });
    assert.equal(f.receipts.size, 1);
    assert.equal(f.ledger.encumbered.releases, 1);
  }
});
