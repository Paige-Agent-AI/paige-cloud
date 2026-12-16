import { commercialCatalog } from "./commercial-catalog-v1.mjs";
import { createCommercialAccountReader } from "./commercial-account.mjs";

const unavailable = Object.freeze({ state: "unavailable", reason: "work-admission-unverified" });
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const scopeKeys = ["organization", "project", "application", "environment"];

function timestamp(value) {
  if (typeof value !== "string" || value.length !== 24) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value ? time : NaN;
}

function sameOperation(result, operation) {
  return result?.catalogRevision === operation.catalogRevision && result.billingAccountId === operation.billingAccountId &&
    result.periodId === operation.periodId &&
    result.actor === operation.actor && result.operationId === operation.operationId && result.bindingId === operation.bindingId &&
    result.reservationId === operation.reservationId && scopeKeys.every(key => result.scope?.[key] === operation.scope[key]);
}

// Use the original #156 evaluator as createHostingEligibility. The original
// managed Work port must open one primary transaction, lock the same Accounts
// and reservation rows, and return only after an idempotent Work commit. A
// network call to Work after this callback cannot substitute for that port.
export function createCommercialWorkAdmission(withLockedAdmission, createHostingEligibility, clock = Date.now) {
  return async input => {
    if (input?.scope?.environment !== "production" || !input.operationId) return { state: "denied", reason: "production-operation-required" };
    const request = Object.freeze({ actor: input.actor, sessionRef: input.sessionRef, bindingId: input.bindingId,
      operationId: input.operationId, scope: Object.freeze(Object.fromEntries(scopeKeys.map(key => [key, input.scope[key]]))) });
    let verified;
    try {
      const outcome = await withLockedAdmission(request, async ({ readCommercial, readHostingAuthority, commitWorkOnce }) => {
        const account = await createCommercialAccountReader(readCommercial, clock)(request);
        if (account.state !== "authorized") return { state: account.state, reason: account.reason };
        if (account.reservation.state !== "covered") return account.reservation;
        const { reservationId, validUntil } = account.reservation;
        let cutoff = NaN;
        const assess = createHostingEligibility(async current => {
          const facts = await readHostingAuthority(current);
          if (facts?.state === "denied" || facts?.state === "session-denied") return facts;
          if (facts?.funding?.reservationId !== reservationId || facts.funding.billingAccountId !== account.billingAccountId ||
              facts.funding.periodId !== account.period.id || facts.funding.catalogRevision !== commercialCatalog.revision ||
              facts.binding?.id !== request.bindingId) return null;
          cutoff = Math.min(timestamp(validUntil), timestamp(facts.cutoffAt), timestamp(facts.policy?.validUntil),
            timestamp(facts.entitlement?.validUntil), timestamp(facts.funding.validUntil));
          return facts;
        }, clock);
        const eligible = await assess(request);
        if (eligible.state === "denied" || eligible.state === "session-denied") return { state: "denied", reason: "current-authority-denied" };
        if (eligible.financialCoverage !== "covered" || !(cutoff > clock())) return unavailable;
        const operation = Object.freeze({ ...request, billingAccountId: account.billingAccountId, periodId: account.period.id, reservationId,
          catalogRevision: commercialCatalog.revision, cutoffAt: new Date(cutoff).toISOString() });
        const record = await commitWorkOnce(operation);
        if (!["committed", "replayed"].includes(record?.state) || !sameOperation(record, operation) ||
            typeof record.workId !== "string" || uuid.exec(record.workId)?.[0] !== record.workId) return unavailable;
        verified = Object.freeze({ state: record.state, workId: record.workId, reservationId });
        return verified;
      });
      if (!["committed", "replayed"].includes(outcome?.state)) return outcome ?? unavailable;
      return verified && outcome.state === verified.state && outcome.workId === verified.workId &&
        outcome.reservationId === verified.reservationId ? verified : unavailable;
    } catch {
      return unavailable;
    }
  };
}
