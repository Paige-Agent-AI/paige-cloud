import assert from "node:assert/strict";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { projectCommittedFreeWebsiteAdmission } from "./free-website-committed-admission.mjs";

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope = { organization: id(1), project: "site-project", application: "site", environment: "production" };
const pointer = { scope, operationId: id(2), workId: id(3) };
const cutoff = "2026-12-16T20:00:00.000Z";
const context = { actor: id(4), scope, operationId: pointer.operationId, bindingId: id(5), reservationId: id(6),
  billingAccountId: id(7), periodId: "original-period-01", catalogRevision: "2026-12-16.3", planRevision: id(8), ledgerEvidenceSha256: "c".repeat(64) };
const source = { installationId: "12", repositoryId: "34", workflowId: "56", runId: "78", runAttempt: "2",
  ref: "refs/heads/main", commit: "a".repeat(40) };
const admission = { ...context, ...pointer, state: "committed", cutoffAt: "2026-12-16T21:00:00.000Z",
  admissionReceiptId: id(9), attempt: 1, workVersion: "9007199254740993", source, artifact: { id: "90", sha256: "b".repeat(64) } };
const hold = { ...context, state: "covered", offer: "free-v1",
  validUntil: cutoff, periodStartsAt: "2026-12-01T00:00:00.000Z", periodEndsAt: "2027-01-01T00:00:00.000Z" };

test("the committed read supplies the original Work and exact scoped hold without inventing a new reservation", () => {
  const actual = projectCommittedFreeWebsiteAdmission({ admission, hold }, pointer);
  assert.equal(actual.workVersion, "9007199254740993");
  assert.equal(actual.admissionReceiptId, admission.admissionReceiptId);
  assert.equal(actual.cutoffAt, cutoff);
  assert.deepEqual(actual.reservation, { state: "covered", offer: "free-v1", actor: context.actor, scope,
    operationId: pointer.operationId, bindingId: context.bindingId, reservationId: context.reservationId,
    billingAccount: context.billingAccountId, periodId: context.periodId, catalogRevision: context.catalogRevision,
    planRevision: hold.planRevision, ledgerEvidenceSha256: hold.ledgerEvidenceSha256, validUntil: cutoff });
});

test("foreign account, period, revision, scope or reservation identity is withheld", () => {
  for (const drift of [{ billingAccountId: id(22) }, { periodId: "different-period" }, { catalogRevision: "2026-12-16.4" },
    { scope: { ...scope, project: "other" } }, { reservationId: id(23) }, { actor: id(24) },
    { planRevision: id(25) }, { ledgerEvidenceSha256: "d".repeat(64) }]) {
    assert.equal(projectCommittedFreeWebsiteAdmission({ admission, hold: { ...hold, ...drift } }, pointer), null);
  }
});

test("an undefined protected hold, account display or invalid original period cannot supply a committed read", () => {
  const display = { state: "authorized", reservation: { state: "covered", reservationId: context.reservationId } };
  assert.equal(projectCommittedFreeWebsiteAdmission(null, pointer), null);
  for (const wrongHold of [undefined, display, { ...hold, ledgerEvidenceSha256: "missing" },
    { ...hold, periodStartsAt: "2027-02-29T00:00:00.000Z" }, { ...hold, periodEndsAt: hold.periodStartsAt }]) {
    assert.equal(projectCommittedFreeWebsiteAdmission({ admission, hold: wrongHold }, pointer), null);
  }
});

test("the original period end further bounds effect eligibility without dropping historical identity", () => {
  const oldPeriodEnd = "2026-12-16T19:59:00.000Z";
  const reconstructed = projectCommittedFreeWebsiteAdmission({ admission, hold: { ...hold, periodEndsAt: oldPeriodEnd } }, pointer);
  assert.equal(reconstructed.reservation.validUntil, oldPeriodEnd);
  assert.equal(reconstructed.reservation.periodId, context.periodId);
});

const workModule = process.env.PAIGE_FREE_WORK_RECEIVING_SOURCE;
test("the exact original Work receiver sends once and only observes an already expired admission", { skip: !workModule }, async () => {
  const { createFreeWebsiteWork } = await import(pathToFileURL(workModule).href);
  const record = projectCommittedFreeWebsiteAdmission({ admission, hold }, pointer);
  let now = Date.parse(cutoff) - 1;
  let claimed = false;
  const counts = { claims: 0, wakes: 0, reads: 0 };
  const adapter = createFreeWebsiteWork({ clock: () => now, readCommittedAdmission: async () => record,
    async claimOriginalDispatch(binding) {
      counts.claims++;
      if (claimed) return { ...binding, state: "observe-only" };
      claimed = true;
      return { ...binding, state: "fresh", dispatchReceiptId: id(32) };
    },
    async wakeOriginalWork() { counts.wakes++; return true; },
    async readOriginalWake() { counts.reads++; return claimed; }
  });
  assert.equal(await adapter.wakeProductionWork(pointer), true);
  assert.equal(await adapter.wakeProductionWork(pointer), true);
  now = Date.parse(cutoff);
  assert.equal(await adapter.wakeProductionWork(pointer), true);
  assert.deepEqual(counts, { claims: 2, wakes: 1, reads: 2 });
});
