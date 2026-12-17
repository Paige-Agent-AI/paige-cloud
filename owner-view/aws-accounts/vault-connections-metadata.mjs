const schema = "paige.cloud.vault-connections.metadata.v1";
const operation = "vault.connections.metadata.read";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const periodKey = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const scopeKeys = ["organization", "project", "application", "environment"];
const subjects = new Set(["customer", "agent"]);
const readRefusals = new Set(["denied", "revoked", "expired"]);
const recordedStatuses = new Set(["connected", "pending_verification", "unconfigured", "error"]);

function matches(pattern, value) {
  return typeof value === "string" && pattern.exec(value)?.[0] === value;
}

function utc(value) {
  if (typeof value !== "string" || value.length !== 24) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value ? time : NaN;
}

function count(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function sameScope(candidate, target) {
  return scopeKeys.every(key => candidate?.[key] === target[key]);
}

function response(state) {
  return { schema, state };
}

function nativeGeneration(value) {
  if (Number.isSafeInteger(value) && value > 0) return String(value);
  if (!matches(/^[1-9][0-9]{0,18}$/, value) || BigInt(value) > 9223372036854775807n) return null;
  return value;
}

function capacity(facts, scope, now, bindingCutoff) {
  const unknown = { state: "unavailable" };
  const { commercialAccount: snapshot, capacityAuthority: authority, billingAccountId } = facts;
  if (!matches(uuid, billingAccountId) || snapshot?.schema !== "paige.cloud.commercial-account.v1" ||
      snapshot.state !== "authorized" || snapshot.billingAccountId !== billingAccountId ||
      !sameScope(snapshot.scope, scope) || !Array.isArray(snapshot.balances)) return unknown;
  const period = snapshot.period;
  if (authority?.state !== "authorized" || authority.kind !== facts.kind ||
      authority.actor !== facts.actor || authority.sessionRef !== facts.sessionRef ||
      authority.billingAccountId !== billingAccountId || !sameScope(authority.scope, scope) ||
      authority.readReceiptId !== facts.receipt.id || authority.periodId !== period?.id ||
      !matches(periodKey, snapshot.catalogRevision) || authority.catalogRevision !== snapshot.catalogRevision) return unknown;
  const verifiedUntil = utc(period?.verifiedUntil);
  const cutoff = Math.min(utc(authority.accountValidUntil), utc(authority.entitlementsValidUntil),
    verifiedUntil, bindingCutoff);
  if (!matches(periodKey, period?.id) || !(utc(period.startsAt) <= now) ||
      !(verifiedUntil <= utc(period.endsAt)) || !(now < cutoff)) return unknown;
  const capacityRows = snapshot.balances.filter(row => row?.meter === "security.additionalSecrets");
  const [row] = capacityRows;
  if (capacityRows.length !== 1 || row.timing !== "capacity" || row.unit !== "count" ||
      !count(row.limit) || !count(row.used) || !count(row.held) || !count(row.used + row.held) ||
      row.remaining !== Math.max(0, row.limit - row.used - row.held)) return unknown;
  return { state: "observed", allowance: "additional", limit: row.limit, used: row.used, held: row.held,
    remaining: row.remaining, validUntil: new Date(cutoff).toISOString() };
}

function prepareConnectionMetadata(references, rows) {
  if (!Array.isArray(references) || !Array.isArray(rows) || references.length !== rows.length) return null;
  const expected = new Map();
  for (const item of references) {
    const generation = nativeGeneration(item?.generation);
    if (!matches(uuid, item?.reference) || !generation || expected.has(item.reference)) return null;
    expected.set(item.reference, generation);
  }
  const output = [];
  for (const row of rows) {
    if (!expected.has(row?.reference) || expected.get(row.reference) !== nativeGeneration(row.generation) ||
        typeof row.enabled !== "boolean") return null;
    expected.delete(row.reference);
    const expiresAt = row.credentialExpiresAt;
    const expiryTime = utc(expiresAt);
    if (expiresAt !== null && !Number.isFinite(expiryTime)) return null;
    const recordedStatus = !row.enabled ? "disabled" : recordedStatuses.has(row.status) ? row.status : "unverified";
    output.push({ reference: row.reference, recordedStatus, expiresAt, expiryTime });
  }
  return output;
}

// The original Accounts/Trust carrier derives the subject from the session or
// Agent admission. Its single protected snapshot joins the current four-scope
// binding, authoritative reference generations, explicit native columns and
// optional commercial usage. Capacity also carries the original Accounts and
// entitlement cutoffs bound to that receipt, scope, catalog and usage period.
// This component has no separate lookup by native tenant or connection ID.
export function createVaultConnectionsMetadataReader(readCurrent, clock = Date.now) {
  return async ({ kind, actor, sessionRef, scope } = {}) => {
    if (!subjects.has(kind) || !matches(uuid, actor) || !matches(uuid, sessionRef) ||
        !matches(uuid, scope?.organization) || !scopeKeys.slice(1).every(key => matches(slug, scope[key]))) {
      return response("denied");
    }
    const target = Object.freeze(Object.fromEntries(scopeKeys.map(key => [key, scope[key]])));
    const request = Object.freeze({ operation, kind, actor, sessionRef, scope: target });
    try {
      const facts = await readCurrent(request);
      if (facts?.operation !== operation || facts.kind !== kind || facts.actor !== actor ||
          facts.sessionRef !== sessionRef || !sameScope(facts.scope, target)) return response("unavailable");
      if (readRefusals.has(facts.state)) return response(facts.state);
      const now = clock();
      const validUntil = Math.min(utc(facts.validUntil), utc(facts.bindingValidUntil));
      const observedAt = utc(facts.receipt?.observedAt);
      if (facts.state !== "authorized" || !Number.isFinite(now) || !Number.isFinite(validUntil) ||
          !matches(uuid, facts.receipt?.id) || !(observedAt <= now && observedAt < validUntil)) {
        return response("unavailable");
      }
      if (validUntil <= now) return response("expired");
      const disclosureTime = clock();
      if (!(now <= disclosureTime && disclosureTime < validUntil)) return response("expired");
      const preparedConnections = prepareConnectionMetadata(facts.references, facts.connections);
      if (preparedConnections === null) return response("unavailable");
      const observedCapacity = capacity(facts, target, disclosureTime, validUntil);
      const responseTime = clock();
      if (!(disclosureTime <= responseTime && responseTime < validUntil)) return response("expired");
      const managedSecretCapacity = observedCapacity.state === "observed" &&
        utc(observedCapacity.validUntil) <= responseTime ? { state: "unavailable" } : observedCapacity;
      const connections = preparedConnections.map(({ reference, recordedStatus, expiresAt, expiryTime }) => {
        const expired = expiryTime <= responseTime;
        return {
          reference,
          state: expired && recordedStatus !== "disabled" ? "expired" : recordedStatus,
          availability: expired || ["disabled", "error", "unconfigured"].includes(recordedStatus)
            ? "unavailable" : "unverified",
          credentialExpiration: expiresAt === null ? { state: "unverified" }
            : { state: expired ? "expired" : "recorded", expiresAt },
        };
      });
      return {
        ...response("authorized"), scope: target, validUntil: new Date(validUntil).toISOString(), connections,
        managedSecretCapacity, evidence: { readReceiptId: facts.receipt.id, observedAt: facts.receipt.observedAt },
      };
    } catch {
      return response("unavailable");
    }
  };
}
