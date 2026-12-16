import assert from "node:assert/strict";
import { test } from "node:test";
import { freeLimits, projectCommercialDeployment, projectProtectionUsage } from "./commercial-operations.mjs";
import { renderCommercialDeployment } from "./commercial-operations-view.mjs";

const id = n => `c0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope = { organization: id(1), project: "site", application: "website", environment: "production" };
const selection = { actor: id(2), billingAccount: id(3), operationId: id(4), scope, commit: "ab".repeat(20) };
const accountScope = { scope, billingAccount: selection.billingAccount };
const now = Date.parse("2026-12-16T19:35:00.000Z");
const period = { periodStartsAt: "2026-12-01T00:00:00.000Z", periodEndsAt: "2027-01-01T00:00:00.000Z" };
const completedAt = "2026-12-16T19:30:00.000Z";
const observedAt = "2026-12-16T19:32:00.000Z";
const current = { ...selection, state: "verified", validUntil: "2026-12-16T19:40:00.000Z" };
const capacity = {
  ...accountScope, ...period, observedAt, validUntil: current.validUntil,
  meters: Object.fromEntries(Object.keys(freeLimits).map(m => [m, { complete: true, measured: 1, encumbered: 1 }])),
  viewerRequests: { complete: true, measured: 21 },
};
capacity.meters.transferBytes = { complete: false, measured: 51, encumbered: 200 };
const attempt = { ...accountScope, operationId: selection.operationId, commit: selection.commit, workId: id(5), workVersion: "2",
  attempt: 1, buildId: "50111", buildAttempt: 2 };
const work = { ...attempt, scope, releaseId: id(6), action: "publish", registeredHostname: "site.example.com" };
const signedArtifact = { ...attempt, state: "verified", id: "71234", sha256: "c1".repeat(32), inventorySha256: "d8".repeat(32) };
const build = { ...attempt, state: "succeeded", receiptId: id(12), completedAt, measuredSeconds: 20, providerBillingVerified: false,
  signedArtifact };
const serving = { ...attempt, state: "verified-serving", releaseId: work.releaseId, receiptId: id(7),
  contract: "paige.cloud.production-website-https-observation.v1", buildReceiptId: build.receiptId,
  observedAt, liveUrl: "https://site.example.com/", artifactId: signedArtifact.id, artifactSha256: signedArtifact.sha256,
  servingRevision: signedArtifact.inventorySha256, observedInventorySha256: signedArtifact.inventorySha256 };
const settlement = { ...attempt, state: "settled", releaseId: work.releaseId,
  observationReceiptId: serving.receiptId, settlementId: id(8), quantity: 1 };
const recovery = { ...accountScope, state: "available", expectedReleaseId: work.releaseId,
  targetReleaseId: id(9), commit: "cd".repeat(20) };
const money = { operationId: selection.operationId, billingAccount: selection.billingAccount, scope, currency: "USD" };
const customer = { ...money, amountUsd: "0.00", receiptId: id(10), state: "settled" };
const evidence = { ...current, capacity, work, build, serving, recovery, customer,
  deploymentSettlements: [settlement] };
const read = v => projectCommercialDeployment(selection, v, now);
const datum = (view, meter) => view.capacity.meters.find(row => row.meter === meter);

test("before publishing shows current remaining Free capacity and quote from Accounts", () => {
  const result = read({ ...current, capacity,
    customer: { ...customer, state: "quote" },
    reservation: { ...accountScope, state: "covered", operationId: selection.operationId, reservationId: id(11),
      validUntil: current.validUntil } });
  assert.equal(result.coverage.state, "reserved");
  assert.equal(datum(result, "buildSeconds").remaining, 2999);
  assert.equal(datum(result, "transferBytes").remaining, null);
  assert.equal(datum(result, "transferBytes").encumbered, 200);
  assert.equal(result.capacity.viewerRequests, 21);
  assert.deepEqual(result.customerCharge, { state: "quote", amountUsd: "0.00", currency: "USD" });
  assert.deepEqual(result.providerCost, { state: "unverified" });
});

test("only a current original decision can report exhaustion", () => {
  const exhausted = { ...accountScope, state: "exhausted", operationId: selection.operationId, limit: "sites",
    validUntil: current.validUntil };
  assert.deepEqual(read({ ...current, capacity, reservation: exhausted }).coverage, { state: "exhausted", limit: "sites" });
  assert.equal(read({ ...current, capacity, reservation: { ...exhausted, operationId: id(90) } }).coverage.state,
    "unverified");
});

test("joins the same commit, build attempt, Work attempt, serving URL and original time", () => {
  const after = structuredClone(capacity);
  after.meters.releases = { complete: true, measured: 2, encumbered: 2 };
  const result = read({ ...evidence, capacity: after, deploymentSettlements: [settlement, { ...settlement }] });
  assert.equal(result.commit, selection.commit);
  assert.deepEqual(result.work, { id: work.workId, attempt: 1 });
  assert.deepEqual(result.build, { id: build.buildId, attempt: 2, state: "succeeded", completedAt,
    measuredSeconds: 20, billedSeconds: null });
  assert.deepEqual(result.serving, { deploymentId: work.releaseId, revision: serving.servingRevision, url: serving.liveUrl,
    status: "serving-when-observed", observedAt });
  assert.deepEqual(result.deploymentUsage, { state: "measured", deployments: 1 });
  assert.equal(datum(result, "releases").remaining, 8);
  assert.equal(result.recovery.previousDeploymentId, recovery.targetReleaseId);
  assert.match(result.recovery.path, /\/environments\/production\/deployments\/lifecycle$/);
});

test("withholds foreign or withdrawn scope before showing usage or receipts", () => {
  for (const overrides of [{ scope: { ...scope, project: "foreign" } }, { actor: id(20) },
    { billingAccount: id(20) }, { validUntil: "2026-12-16T19:35:00.000Z" }, { commit: "de".repeat(20) }]) {
    assert.deepEqual(read({ ...evidence, ...overrides }), { state: "unavailable" });
  }
});

test("holds each foreign or unbound producer result independently of a correct envelope", () => {
  for (const foreign of [{ billingAccount: id(91) }, { scope: { ...scope, application: "foreign" } },
    { scope: undefined }, { billingAccount: undefined }]) {
    assert.equal(read({ ...evidence, work: { ...work, ...foreign } }).work, undefined);
    assert.equal(read({ ...evidence, build: { ...build, ...foreign } }).build, null);
    assert.equal(read({ ...evidence, serving: { ...serving, ...foreign } }).serving, null);
    assert.equal(read({ ...evidence, deploymentSettlements: [{ ...settlement, ...foreign }] }).deploymentUsage.state,
      "unverified");
    const reservation = { ...accountScope, state: "covered", operationId: selection.operationId,
      reservationId: id(11), validUntil: current.validUntil, ...foreign };
    assert.equal(read({ ...evidence, reservation }).coverage.state, "unverified");
    assert.equal(read({ ...evidence, capacity: { ...capacity, ...foreign } }).capacity.state, "unavailable");
    assert.equal(read({ ...evidence, recovery: { ...recovery, ...foreign } }).recovery.state, "unavailable");
  }
});

test("a serving receipt must prove independently observed inventory of the same signed artifact", () => {
  for (const changes of [{ artifactId: "1234" }, { artifactSha256: "aa".repeat(32) },
    { observedInventorySha256: undefined }, { observedInventorySha256: "ff".repeat(32) },
    { servingRevision: "cd".repeat(32) }]) {
    const result = read({ ...evidence, serving: { ...serving, ...changes } });
    assert.equal(result.build.state, "succeeded");
    assert.equal(result.serving, null);
    assert.equal(result.deploymentUsage.state, "unverified");
  }
  for (const artifact of [undefined, { ...signedArtifact, buildAttempt: 1 },
    { ...signedArtifact, billingAccount: id(98) }, { ...signedArtifact, inventorySha256: undefined }]) {
    const result = read({ ...evidence, build: { ...build, signedArtifact: artifact } });
    assert.equal(result.serving, null);
    assert.equal(result.deploymentUsage.state, "unverified");
  }
});

test("failed attempts can carry verified billed duration without a deployment unit", () => {
  const failed = read({ ...evidence, build: { ...build, state: "failed", billedSeconds: 60, providerBillingVerified: true } });
  assert.equal(failed.build.billedSeconds, 60);
  assert.equal(failed.serving, null);
  assert.equal(failed.deploymentUsage.state, "unverified");
  assert.equal(failed.recovery.state, "unavailable");
});

test("a journal timestamp or substituted build receipt cannot establish serving or settle a deployment", () => {
  for (const changes of [
    { contract: undefined, recordedAt: observedAt },
    { contract: "paige.cloud.production-website-https-observation.v2" },
    { buildReceiptId: undefined },
    { buildReceiptId: id(40) },
  ]) {
    const result = read({ ...evidence, serving: { ...serving, ...changes } });
    assert.equal(result.build.state, "succeeded");
    assert.equal(result.serving, null, JSON.stringify(changes));
    assert.equal(result.deploymentUsage.state, "unverified");
    assert.equal(result.recovery.state, "unavailable");
  }
});

test("an absent or invalid original build receipt cannot establish a deployment", () => {
  for (const receiptId of [undefined, "unverified", id(40)]) {
    const result = read({ ...evidence, build: { ...build, receiptId } });
    assert.equal(result.serving, null);
    assert.equal(result.deploymentUsage.state, "unverified");
  }
});

test("refuses hard-coded now, native journal-only time and mismatched build, Work or website evidence", () => {
  for (const x of [{ observedAt: undefined, recordedAt: observedAt }, { observedAt: "2026-02-30T12:00:00.000Z" },
    { observedAt: "2026-12-16T19:35:00.001Z" }, { observedAt: "2026-12-16T19:29:59.999Z" },
    { buildAttempt: 1 }, { workVersion: "3" }, { releaseId: id(99) }, { liveUrl: "https://foreign.example.com/" }]) {
    assert.equal(read({ ...evidence, serving: { ...serving, ...x } }).serving, null);
  }
});

test("withholds duplicate settlements, an unresolved reservation, and rollback quota classification", () => {
  const conflict = read({ ...evidence, deploymentSettlements: [settlement, { ...settlement, settlementId: id(22) }] });
  assert.equal(conflict.deploymentUsage.state, "unverified");
  const missing = read({ ...evidence, deploymentSettlements: [], customer: undefined, reservation: {
    ...accountScope, state: "covered", operationId: selection.operationId, reservationId: id(11),
    validUntil: "2026-12-16T19:35:00.000Z",
  } });
  assert.equal(missing.coverage.state, "unverified");
  assert.equal(missing.customerCharge.state, "unverified");
  assert.equal(missing.deploymentUsage.state, "unverified");
  const rollback = read({ ...evidence, work: { ...work, action: "rollback" } });
  assert.equal(rollback.deploymentUsage.state, "unverified");
});

test("remaining capacity is unavailable for a delayed or stale retained-volume or preview snapshot", () => {
  const partial = structuredClone(capacity);
  partial.meters.storageBytes = { complete: false, measured: 39, encumbered: 500 };
  partial.meters.privatePreviews = { complete: true, measured: 1, encumbered: 2 };
  const result = read({ ...current, capacity: partial });
  assert.equal(datum(result, "storageBytes").remaining, null);
  assert.equal(datum(result, "privatePreviews").remaining, 0);
  assert.equal(result.capacity.viewerRequests, 21);
  assert.equal(read({ ...current, capacity: { ...partial, observedAt: "2026-11-30T12:00:00.000Z" } }).capacity.state, "unavailable");
  assert.equal(read({ ...current, capacity: { ...partial, validUntil: "2026-12-16T19:35:00.000Z" } }).capacity.state, "unavailable");
});

test("provider settlement is separate from an actual customer zero charge", () => {
  const provider = { ...money, amountUsd: "0.000125", receiptId: id(13), state: "reconciled" };
  const result = read({ ...evidence, provider });
  assert.deepEqual(result.providerCost, { state: "reconciled", amountUsd: "0.000125", currency: "USD" });
  assert.equal(result.customerCharge.amountUsd, "0.00");
  assert.equal(read({ ...evidence, provider: { ...provider, billingAccount: id(99) } }).providerCost.state, "unverified");
  assert.equal(read({ ...evidence, provider: { ...provider, state: "estimated" } }).providerCost.state, "unverified");
});

const log = { ...accountScope, ...period, meter: "logIngestBytes", coverage: "included", unit: "bytes", quantity: 800,
  receiptId: id(14), measurementId: id(15), state: "verified" };
const restore = { ...accountScope, ...period, meter: "isolatedRestoreValidations", coverage: "plus", unit: "verified-restores", quantity: 1,
  receiptId: id(16), measurementId: id(17), state: "verified", cleanupAndIntegrityVerified: true };

test("projects included and additional protection quantities exactly once without adding prices", () => {
  const result = projectProtectionUsage(selection, { ...current, ...period, observedAt, meters: [log, { ...log }, restore] }, now);
  assert.deepEqual(result.meters, [
    { meter: "logIngestBytes", coverage: "included", unit: "bytes", quantity: 800 },
    { meter: "isolatedRestoreValidations", coverage: "plus", unit: "verified-restores", quantity: 1 },
  ]);
  assert.equal(Object.hasOwn(result, "charge"), false);
});

test("refuses duplicate protection classification or unverified isolated restoration", () => {
  for (const meters of [
    [log, { ...log, coverage: "plus" }], [log, { ...log, receiptId: id(50), coverage: "plus" }],
    [restore, { ...restore, quantity: 2 }], [{ ...restore, cleanupAndIntegrityVerified: false }],
    [{ ...log, meter: "toString" }], [{ ...log, quantity: -5 }],
    [{ ...log, billingAccount: id(100) }], [{ ...log, periodEndsAt: "2027-02-01T00:00:00.000Z" }],
  ]) {
    assert.deepEqual(projectProtectionUsage(selection, { ...current, ...period, observedAt, meters }, now),
      { state: "unavailable" });
  }
});

test("renders a compact read-only observation and distinct customer and provider amounts", () => {
  const document = {
    createElement(tag) {
      return { tag, textContent: "", children: [], append(...parts) { this.children.push(...parts); } };
    },
  };
  const view = renderCommercialDeployment(document, read(evidence));
  assert.equal(view.tag, "dl");
  const rows = new Map(view.children.filter((_, index) => index % 2 === 0)
    .map((item, index) => [item.textContent, view.children[index * 2 + 1].children[0]]));
  assert.equal(rows.get("Website").href, serving.liveUrl);
  assert.equal(rows.get("Observed at").dateTime, observedAt);
  assert.equal(rows.get("Customer charge"), "$0.00 USD (settled)");
  assert.equal(rows.get("Provider cost"), "Unverified");
  assert.equal(renderCommercialDeployment(document, { state: "unavailable" }).tag, "p");
});
