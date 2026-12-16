const limits = Object.freeze({ buildSeconds: 3_000, releases: 10, transferBytes: 5_000_000_000, storageBytes: 1_000_000_000 });
const meters = Object.keys(limits);
const scopeFields = ["organization", "project", "application", "environment"];
const unavailable = Object.freeze({ state: "unavailable" });
const slug = value => typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,47}$/.exec(value)?.[0] === value;

const sameScope = (a, b) => !!a && !!b && scopeFields.every(field => a[field] === b[field]);
const sameOperation = (a, b) => a?.operationId === b.operationId && a.actor === b.actor &&
  a.billingAccount === b.billingAccount && a.planRevision === b.planRevision &&
  a.bindingId === b.bindingId && sameScope(a.scope, b.scope);
const count = value => Number.isSafeInteger(value) && value >= 0;
const identity = value => typeof value === "string" && value.length === 36 && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const production = scope => identity(scope?.organization) && slug(scope.project) && slug(scope.application) && scope.environment === "production";

function until(value) {
  if (typeof value !== "string" || value.length !== 24) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value ? time : NaN;
}

// The original Accounts authority resolves the billing account and locks its
// site, period totals, pending holds and operation receipts on the primary.
// persist() must commit there before granting coverage. A per-target lock,
// a local queue, or an asynchronously updated usage cache cannot back this port.
export function createFreeHostingReservation(withLockedAccount, clock = Date.now) {
  return async ({ actor, sessionRef, bindingId, operationId, scope } = {}) => {
    if (![actor, sessionRef, bindingId, operationId].every(identity) || !production(scope)) return { state: "denied" };
    const target = Object.freeze(Object.fromEntries(scopeFields.map(field => [field, scope[field]])));
    const request = Object.freeze({ actor, sessionRef, bindingId, operationId, scope: target });
    let coverage;
    const verifyCoverage = (reservationId, validUntil) => {
      coverage = Object.freeze({ state: "covered", reservationId, validUntil });
      return coverage;
    };
    try {
      const result = await withLockedAccount(request, async ({ authority, ledger, estimate, existing, persist }) => {
        if (authority?.state === "denied" || authority?.state === "session-denied") return { state: "denied" };
        if (authority?.state !== "eligible" || authority.offer !== "free-v1" || authority.sessionRef !== sessionRef ||
            authority.actor !== actor || authority.bindingId !== bindingId || authority.operationId !== operationId ||
            !sameScope(authority.scope, target) || !identity(authority.billingAccount) ||
            !identity(authority.planRevision) || ledger?.billingAccount !== authority.billingAccount) return unavailable;
        const deadline = Math.min(until(authority.cutoffAt), until(ledger.periodEndsAt));
        const now = clock();
        if (!(until(ledger.periodStartsAt) <= now && deadline > now)) return unavailable;

        const operation = Object.freeze({ actor, bindingId, operationId, scope: target,
          billingAccount: authority.billingAccount, planRevision: authority.planRevision });
        if (existing) {
          if (!sameOperation(existing, operation)) return { state: "conflict" };
          const retainedDeadline = until(existing.validUntil);
          return existing.state === "covered" && identity(existing.reservationId) && retainedDeadline > now &&
              existing.amounts?.releases === 1 && meters.every(meter => count(existing.amounts?.[meter]))
            ? verifyCoverage(existing.reservationId, new Date(Math.min(deadline, retainedDeadline)).toISOString())
            : unavailable;
        }
        if (existing !== null || (ledger.site !== null && !production(ledger.site)) ||
            !meters.every(meter => count(ledger.encumbered?.[meter]) && count(estimate?.[meter])) || estimate.releases !== 1 ||
            typeof persist !== "function") return unavailable;
        if (ledger.site && !sameScope(ledger.site, target)) return { state: "exhausted", limit: "sites" };
        const exhausted = meters.find(meter => estimate[meter] > limits[meter] - ledger.encumbered[meter]);
        if (exhausted) return { state: "exhausted", limit: exhausted };
        if (!(deadline > clock())) return unavailable;

        const validUntil = new Date(deadline).toISOString();
        const amounts = Object.freeze(Object.fromEntries(meters.map(meter => [meter, estimate[meter]])));
        const receipt = await persist(Object.freeze({ ...operation, amounts, validUntil }));
        return receipt?.state === "covered" && sameOperation(receipt, operation) &&
          identity(receipt.reservationId) && receipt.validUntil === validUntil &&
          meters.every(meter => receipt.amounts?.[meter] === amounts[meter])
          ? verifyCoverage(receipt.reservationId, validUntil)
          : unavailable;
      });
      if (result?.state !== "covered") return result ?? unavailable;
      // The original hold can outlive the admission deadline. A late reply
      // withholds coverage without releasing or creating another hold.
      return coverage && result.reservationId === coverage.reservationId && result.validUntil === coverage.validUntil &&
        until(coverage.validUntil) > clock() ? coverage : unavailable;
    } catch {
      return unavailable;
    }
  };
}
