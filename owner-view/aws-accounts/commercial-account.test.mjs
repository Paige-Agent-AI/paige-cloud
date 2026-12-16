import assert from "node:assert/strict";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { commercialCatalog } from "./commercial-catalog-v1.mjs";
import { createCommercialAccountReader, priceProtection, recommendEquivalentCoverage } from "./commercial-account.mjs";
import { createCommercialWorkAdmission } from "./commercial-work-admission.mjs";

const exact = process.env.PAIGE_HOSTING_AUTHORITY_SOURCE;
const original = exact ? (await import(pathToFileURL(exact).href)).createHostingEligibility : null;
const id = n => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const scope = { organization: id(1), project: "site-project", application: "site", environment: "production" };
const input = { actor: id(2), sessionRef: id(3), scope, operationId: id(4), bindingId: id(5) };
const billingAccountId = id(6);
const reservationId = id(7);
const periodId = "2026-12";
const validUntil = "2026-12-16T20:00:00.000Z";
const now = Date.parse("2026-12-16T19:00:00.000Z");
const catalogRevision = commercialCatalog.revision;

function facts({ reservationState = "covered", reservationUntil = validUntil, changes = {}, receipts = [], measured = true } = {}) {
  return { ...input, state: "authorized", billingAccountId, validUntil,
    entitlements: { billingAccountId, catalogRevision, validUntil, freeEligible: true, purchases: receipts, firstPaidAt: null },
    usage: measured ? { billingAccountId, periodId, validUntil, periodStartsAt: "2026-12-01T00:00:00.000Z", periodEndsAt: "2027-01-01T00:00:00.000Z",
      meters: { "hosting.releases": { used: 9, held: 1 }, "hosting.buildSeconds": { used: 60, held: 120 } } } : null,
    reservation: { ...input, state: reservationState, limit: "releases", billingAccountId, periodId, catalogRevision, reservationId, validUntil: reservationUntil },
    ...changes };
}

test("a single current billing-account snapshot returns shared Free limits, holds and explicit unknown meters", async () => {
  const read = createCommercialAccountReader(async request => {
    assert.equal(Object.hasOwn(request, "billingAccountId"), false);
    return facts();
  }, () => now);
  const value = await read({ ...input, billingAccountId: id(9) });
  assert.equal(value.schema, "paige.cloud.commercial-account.v1");
  assert.equal(value.catalogRevision, catalogRevision);
  assert.equal(value.billingAccountId, billingAccountId);
  assert.equal(value.period.id, periodId);
  assert.deepEqual(value.balances.find(row => row.meter === "hosting.releases"), { meter: "hosting.releases", timing: "month", unit: "count", limit: 10, used: 9, held: 1, remaining: 0 });
  assert.equal(value.balances.find(row => row.meter === "hosting.buildSeconds").remaining, 2820);
  assert.deepEqual(value.balances.find(row => row.meter === "hosting.storageBytes"), { meter: "hosting.storageBytes", timing: "capacity", unit: "bytes", limit: 1_000_000_000, remaining: null, reason: "meter-unverified" });
  assert.deepEqual(value.reservation, { state: "covered", reservationId, validUntil });
  const shorter = facts();
  shorter.usage.validUntil = "2026-12-16T19:30:00.000Z";
  const earlier = await createCommercialAccountReader(async () => shorter, () => now)(input);
  assert.equal(earlier.reservation.validUntil, shorter.usage.validUntil);
});

test("foreign, missing, revoked, expired and exhausted coverage remain distinct without positive authority", async () => {
  const read = f => createCommercialAccountReader(async () => f, () => now)(input);
  assert.equal((await read(facts({ changes: { billingAccountId: null } }))).reason, "billing-account-unverified");
  assert.equal((await read(facts({ changes: { scope: { ...scope, project: "other" } } }))).reason, "current-authority-unverified");
  assert.equal((await read(facts({ changes: { reservation: { ...facts().reservation, billingAccountId: id(11) } } }))).reservation.reason, "reservation-unverified");
  assert.equal((await read(facts({ changes: { reservation: { ...facts().reservation, catalogRevision: "foreign" } } }))).reservation.reason, "reservation-unverified");
  assert.equal((await read(facts({ changes: { reservation: { ...facts().reservation, periodId: "foreign" } } }))).reservation.reason, "reservation-period-unverified");
  assert.equal((await read(facts({ reservationState: "revoked" }))).reservation.reason, "reservation-revoked");
  assert.equal((await read(facts({ reservationUntil: new Date(now).toISOString() }))).reservation.reason, "reservation-expired");
  assert.deepEqual((await read(facts({ reservationState: "exhausted" }))).reservation, { state: "exhausted", limit: "releases", reason: "allowance-exhausted" });
  assert.equal((await read(facts({ measured: false }))).balances.every(meter => meter.remaining === null), true);
});

test("Backend uses exact original function GB-milliseconds without rounding remaining balances", async () => {
  const snapshot = facts({ receipts: [{ receiptId: "eligible-backend", offerId: "backend", units: 1 }] });
  snapshot.usage.meters["functions.gbMilliseconds"] = { used: 1, held: 999 };
  const read = createCommercialAccountReader(async () => snapshot, () => now);
  assert.deepEqual((await read(input)).balances.find(meter => meter.meter === "functions.gbMilliseconds"), {
    meter: "functions.gbMilliseconds", timing: "month", unit: "gb-milliseconds", limit: 50_000_000, used: 1, held: 999, remaining: 49_999_000
  });
});

test("Recovery Plus lists the limit but withholds availability without an eligible registered database", async () => {
  const read = createCommercialAccountReader(async () => facts({ receipts: [{ receiptId: "known", offerId: "protect", units: 1 }] }), () => now);
  const value = await read(input);
  assert.deepEqual(value.balances.find(row => row.meter === "recovery.isolatedRestoreValidations"), {
    meter: "recovery.isolatedRestoreValidations", timing: "month", unit: "count", limit: 1, remaining: null, reason: "managed-database-unverified"
  });
});

test("beta is protected for twelve calendar months and a transition still requires agreement", () => {
  const start = "2024-02-29T12:30:00.000Z";
  const end = "2025-02-28T12:30:00.000Z";
  assert.deepEqual(priceProtection(start, Date.parse(end) - 1), { state: "beta-protected", betaProtectedUntil: end });
  assert.deepEqual(priceProtection(start, Date.parse(end)), { state: "agreement-required", betaProtectedUntil: end });
  assert.deepEqual(priceProtection("2025-02-29T00:00:00.000Z", Date.parse(end)), { state: "unavailable" });
});

test("recommended savings require a cheaper current, same-account quote with exactly equivalent coverage", () => {
  const paid = { state: "verified", catalogRevision, billingAccountId, validUntil, quoteId: id(8), monthlyUsdMicros: 26_000_000,
    features: ["managed-tls", "static-website"], limits: { "hosting.sites": 3, "hosting.releases": 50 } };
  const candidate = (n, price, changes = {}) => ({ ...paid, quoteId: id(n), monthlyUsdMicros: price, ...changes });
  const result = recommendEquivalentCoverage(paid, [candidate(9, 10_000_000, { billingAccountId: id(99) }),
    candidate(10, 12_000_000, { limits: { "hosting.sites": 2, "hosting.releases": 50 } }), candidate(11, 24_000_000),
    candidate(12, 22_000_000), candidate(13, 21_000_000, { validUntil: new Date(now).toISOString() })], now);
  assert.deepEqual(result, { state: "recommendation", quoteId: id(12), monthlyUsdMicros: 22_000_000, savingsUsdMicros: 4_000_000, requiresExplicitAgreement: true });
});

function witness({ reservationState = "covered", reservationUntil = validUntil, workDenied = false,
  wrongReservation = false, wrongBillingAccount = false, wrongPeriod = false, expireAtAuthority = false } = {}) {
  let time = now;
  let saved;
  const trace = [];
  const workPort = (request, decide) => decide({
    readCommercial: async () => { trace.push("commercial"); return facts({ reservationState, reservationUntil }); },
    readHostingAuthority: async current => {
      trace.push("#156");
      if (expireAtAuthority) time = Date.parse(validUntil);
      if (workDenied) return { state: "session-denied" };
      return { ...current, state: "authorized", cutoffAt: validUntil, mayStart: true,
        binding: { id: input.bindingId, scope }, policy: { id: id(9), bindingId: input.bindingId, scope, validUntil },
        entitlement: { state: "eligible", service: "cloud.deployment", actor: input.actor, bindingId: input.bindingId, policyId: id(9), scope, planRevision: id(10), validUntil },
        funding: { ...input, state: "covered", billingAccountId: wrongBillingAccount ? id(18) : billingAccountId, catalogRevision,
          periodId: wrongPeriod ? "foreign" : periodId, reservationId: wrongReservation ? id(19) : reservationId, validUntil }
      };
    },
    async commitWorkOnce(operation) {
      trace.push("commit");
      assert.equal(operation.reservationId, reservationId);
      assert.equal(operation.billingAccountId, billingAccountId);
      assert.equal(operation.periodId, periodId);
      assert.deepEqual(operation.scope, scope);
      if (saved) return { ...saved, state: "replayed" };
      saved = { ...operation, workId: id(11), state: "committed" };
      return saved;
    }
  });
  const localEvaluator = (read, clock) => async request => {
    const value = await read(request);
    if (value?.state !== "authorized") return value ?? { state: "authority-unavailable" };
    return { financialCoverage: Date.parse(value.cutoffAt) > clock() ? "covered" : "unverified" };
  };
  const admit = createCommercialWorkAdmission(workPort, original ?? localEvaluator, () => time);
  return { trace, admit };
}

test("Work uses the exact billing account and original reservation and rechecks #156 just before commit", async () => {
  const { trace, admit } = witness();
  assert.deepEqual(await admit(input), { state: "committed", workId: id(11), reservationId });
  assert.deepEqual(trace, ["commercial", "#156", "commit"]);
  assert.deepEqual(await admit(input), { state: "replayed", workId: id(11), reservationId });
});

test("Work does not attempt admission with revoked, expired, unknown, or exhausted coverage", async () => {
  const examples = [{ reservationState: "revoked" }, { reservationUntil: new Date(now).toISOString() },
    { reservationState: "unavailable" }, { reservationState: "exhausted" }, { workDenied: true }, { wrongReservation: true },
    { wrongBillingAccount: true }, { wrongPeriod: true }, { expireAtAuthority: true }];
  for (const example of examples) {
    const { trace, admit } = witness(example);
    const result = await admit(input);
    assert.ok(["unavailable", "exhausted", "denied"].includes(result.state));
    assert.equal(trace.includes("commit"), false, JSON.stringify(example));
  }
});
