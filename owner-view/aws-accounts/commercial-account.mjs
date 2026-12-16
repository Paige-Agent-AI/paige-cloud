import { commercialCatalog, commercialCoverage } from "./commercial-catalog-v1.mjs";

const scopeKeys = ["organization", "project", "application", "environment"];
const capacityMeters = new Set(["hosting.sites", "hosting.storageBytes", "hosting.previews", "hosting.historyBytes",
  "postgresql.databases", "postgresql.storageBytes", "objects.storageBytes", "workspace.concurrent", "workspace.savedStateBytes",
  "compute.concurrent", "agents.concurrent", "security.additionalSecrets", "observability.customMetricSeries", "observability.standardAlarms",
  "recovery.eligibleDatabases", "recovery.maxDatabaseBytes", "recovery.backupBytes"]);
const exhaustionMeters = new Set(["sites", "buildSeconds", "releases", "transferBytes", "storageBytes"]);
const scopeSlug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const periodKey = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

function matches(pattern, value) {
  return typeof value === "string" && pattern.exec(value)?.[0] === value;
}

function utc(value) {
  if (typeof value !== "string" || value.length !== 24) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value ? time : NaN;
}

function sameScope(a, b) {
  return scopeKeys.every(key => a?.[key] === b[key]);
}

function units(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function meterUnit(meter) {
  if (meter.endsWith("Bytes")) return "bytes";
  if (meter.endsWith("gbMilliseconds")) return "gb-milliseconds";
  if (meter.endsWith("gbSeconds")) return "gb-seconds";
  if (meter.endsWith("Seconds")) return "seconds";
  if (meter.endsWith("Hours")) return "hours";
  return "count";
}

const reply = (state, reason) => ({ schema: "paige.cloud.commercial-account.v1", catalogRevision: commercialCatalog.revision, state, ...(reason ? { reason } : {}) });

export function priceProtection(firstPaidAt, now) {
  const activation = utc(firstPaidAt);
  if (!Number.isFinite(activation) || !Number.isFinite(now) || activation > now) return { state: "unavailable" };
  const start = new Date(activation);
  const year = start.getUTCFullYear() + 1;
  const month = start.getUTCMonth();
  const expires = new Date(activation);
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  expires.setUTCFullYear(year, month, Math.min(start.getUTCDate(), lastDay));
  return { state: now < +expires ? "beta-protected" : "agreement-required", betaProtectedUntil: expires.toISOString() };
}

function reservationDecision(facts, request, period, now) {
  if (request.operationId === null) return { state: "not-requested" };
  const data = facts.reservation;
  if (data?.catalogRevision !== commercialCatalog.revision || data.operationId !== request.operationId || data.actor !== request.actor ||
      data.billingAccountId !== facts.billingAccountId || data.bindingId !== request.bindingId || !sameScope(data.scope, request.scope)) {
    return { state: "unavailable", reason: "reservation-unverified" };
  }
  if (data.state === "revoked" || data.state === "denied") return { state: "unavailable", reason: "reservation-revoked" };
  if (!period || data.periodId !== period.id) return { state: "unavailable", reason: "reservation-period-unverified" };
  const cutoff = Math.min(utc(data.validUntil), utc(facts.validUntil), utc(facts.entitlements.validUntil), utc(period.verifiedUntil));
  if (!Number.isFinite(cutoff)) return { state: "unavailable", reason: "reservation-unverified" };
  if (cutoff <= now) return { state: "unavailable", reason: "reservation-expired" };
  if (data.state === "exhausted" && exhaustionMeters.has(data.limit)) return { state: "exhausted", limit: data.limit, reason: "allowance-exhausted" };
  if (data.state === "covered" && matches(uuid, data.reservationId)) {
    return { state: "covered", reservationId: data.reservationId, validUntil: new Date(cutoff).toISOString() };
  }
  return { state: "unavailable", reason: "reservation-unverified" };
}

// The Accounts route, Work or delegated service derives the requester from
// the original session. The protected reader resolves the billing account
// from that scope and returns one authenticated primary snapshot. This API
// has no client-supplied billing account, price transition or grant writer.
export function createCommercialAccountReader(readCurrent, clock = Date.now) {
  return async ({ actor, sessionRef, scope, bindingId = null, operationId = null } = {}) => {
    if (!matches(uuid, actor) || !matches(uuid, sessionRef) || !matches(uuid, scope?.organization) ||
        !scopeKeys.slice(1).every(key => matches(scopeSlug, scope[key])) ||
        (operationId !== null && (!matches(uuid, operationId) || !matches(uuid, bindingId))) ||
        (operationId === null && bindingId !== null)) return reply("denied", "invalid-scope");
    const target = Object.freeze(Object.fromEntries(scopeKeys.map(key => [key, scope[key]])));
    const request = Object.freeze({ actor, sessionRef, scope: target, bindingId, operationId });
    try {
      const facts = await readCurrent(request);
      if (facts?.state === "denied" || facts?.state === "session-denied") return reply("denied", "current-authority-denied");
      const now = clock();
      if (facts?.state !== "authorized" || facts.actor !== actor || facts.sessionRef !== sessionRef || !sameScope(facts.scope, target) ||
          !(utc(facts.validUntil) > now)) return reply("unavailable", "current-authority-unverified");
      if (!matches(uuid, facts.billingAccountId)) return reply("unavailable", "billing-account-unverified");
      const grant = facts.entitlements;
      if (grant?.catalogRevision !== commercialCatalog.revision || grant.billingAccountId !== facts.billingAccountId ||
          !(utc(grant.validUntil) > now)) return reply("unavailable", "entitlement-unverified");
      const coverage = commercialCoverage(grant.purchases, grant.freeEligible);
      if (!coverage) return reply("unavailable", "entitlement-unverified");

      const usage = facts.usage;
      const usageCurrent = usage?.billingAccountId === facts.billingAccountId && matches(periodKey, usage.periodId) && utc(usage.periodStartsAt) <= now &&
        Math.min(utc(usage.periodEndsAt), utc(usage.validUntil)) > now;
      const period = usageCurrent ? { id: usage.periodId, startsAt: usage.periodStartsAt, endsAt: usage.periodEndsAt,
        verifiedUntil: new Date(Math.min(utc(usage.periodEndsAt), utc(usage.validUntil))).toISOString() } : null;
      const balances = Object.entries(coverage.limits).map(([meter, limit]) => {
        const measured = usageCurrent ? usage.meters?.[meter] : null;
        const timing = capacityMeters.has(meter) ? "capacity" : meter === "recovery.additionalWeeklyBackups" ? "week" : "month";
        const snapshot = { meter, timing, unit: meterUnit(meter), limit };
        if (meter.startsWith("recovery.") && grant.eligibleManagedDatabase !== true) {
          return { ...snapshot, remaining: null, reason: "managed-database-unverified" };
        }
        if (timing === "week" && !(utc(measured?.periodStartsAt) <= now && utc(measured?.periodEndsAt) > now)) {
          return { ...snapshot, remaining: null, reason: "weekly-window-unverified" };
        }
        if (!units(measured?.used) || !units(measured?.held) || !units(measured.used + measured.held)) {
          return { ...snapshot, remaining: null, reason: "meter-unverified" };
        }
        return { ...snapshot, used: measured.used, held: measured.held, remaining: Math.max(0, limit - measured.used - measured.held) };
      });
      return { ...reply("authorized"), scope: target, billingAccountId: facts.billingAccountId,
        period,
        includedOfferIds: coverage.includedOfferIds, overlappingOfferIds: coverage.overlappingOfferIds, balances,
        reservation: reservationDecision(facts, request, period, now),
        priceProtection: grant.firstPaidAt === null && grant.purchases.length === 0
          ? { state: "free" } : priceProtection(grant.firstPaidAt, now) };
    } catch {
      return reply("unavailable", "current-authority-unverified");
    }
  };
}

// Original financial quotes are required because approved prices do not give
// the account's effective beta price, contract terms or transition consent.
export function recommendEquivalentCoverage(current, candidates, now) {
  if (!validQuote(current, now) || !Array.isArray(candidates)) return { state: "unavailable" };
  let best = current;
  for (const option of candidates) {
    if (!validQuote(option, now) || option.billingAccountId !== current.billingAccountId ||
        option.monthlyUsdMicros >= best.monthlyUsdMicros || !sameAllowance(option, current)) continue;
    best = option;
  }
  return best === current ? { state: "no-lower-equivalent" } : { state: "recommendation", quoteId: best.quoteId,
    monthlyUsdMicros: best.monthlyUsdMicros, savingsUsdMicros: current.monthlyUsdMicros - best.monthlyUsdMicros, requiresExplicitAgreement: true };
}

function validQuote(quote, now) {
  return quote?.state === "verified" && quote.catalogRevision === commercialCatalog.revision && matches(uuid, quote.billingAccountId) &&
    matches(uuid, quote.quoteId) && units(quote.monthlyUsdMicros) && utc(quote.validUntil) > now &&
    Array.isArray(quote.features) && quote.features.every(feature => typeof feature === "string") &&
    quote.limits && typeof quote.limits === "object" && !Array.isArray(quote.limits) && Object.values(quote.limits).every(units);
}

function sameAllowance(a, b) {
  const x = new Set(a.features);
  const y = new Set(b.features);
  const meters = Object.keys(a.limits);
  return x.size === y.size && [...x].every(feature => y.has(feature)) && meters.length === Object.keys(b.limits).length &&
    meters.every(meter => a.limits[meter] === b.limits[meter]);
}
