const scopeFields = ["organization", "project", "application", "environment"];
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const sha = /^[a-f0-9]{40}$/;
const sha256 = /^[a-f0-9]{64}$/;
const decimalId = /^[1-9][0-9]{0,19}$/;
const grossUsd = /^(?:0|[1-9][0-9]{0,8})(?:\.[0-9]{1,12})?$/;
const unavailable = Object.freeze({ state: "unavailable" });
const unverified = Object.freeze({ state: "unverified" });

// Matches Accounts' Free v1.0 counters. HTTPS requests are a measured quantity,
// with no approved Free request quota. Preview occupancy includes uncertain expiry.
export const freeLimits = Object.freeze({
  buildSeconds: 3000,
  releases: 10,
  transferBytes: 5_000_000_000,
  storageBytes: 1_000_000_000,
  privatePreviews: 2,
});

export const protectionUnits = Object.freeze({
  logIngestBytes: "bytes",
  logScanBytes: "bytes",
  customMetricSeries: "series",
  standardAlarms: "alarms",
  emailAlerts: "delivered-emails",
  retainedBackupBytes: "bytes",
  additionalLogicalBackups: "verified-backups",
  isolatedRestoreValidations: "verified-restores",
});

function matches(pattern, value) {
  return typeof value === "string" && pattern.exec(value)?.[0] === value;
}

function validCommit(value) {
  return matches(sha, value) && value !== "0".repeat(40);
}

function millis(value) {
  if (typeof value !== "string" || value.length !== 24) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value ? time : NaN;
}

function count(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function sameScope(actual, expected) {
  return scopeFields.every(key => actual?.[key] === expected[key]);
}

function publicScope(scope) {
  return Object.fromEntries(scopeFields.map(key => [key, scope[key]]));
}

function sameAccountScope(receipt, selection) {
  return receipt?.billingAccount === selection.billingAccount && sameScope(receipt.scope, selection.scope);
}

function isCurrent(evidence, selection, now) {
  const scope = selection?.scope;
  return matches(uuid, selection?.actor) && matches(uuid, selection?.billingAccount) &&
    matches(uuid, scope?.organization) && scopeFields.slice(1).every(key => matches(slug, scope[key])) &&
    evidence?.state === "verified" && evidence.actor === selection.actor && sameAccountScope(evidence, selection) &&
    Number.isFinite(now) && millis(evidence.validUntil) > now;
}

function projectCapacity(snapshot, selection, now) {
  if (!sameAccountScope(snapshot, selection)) return unavailable;
  const start = millis(snapshot?.periodStartsAt);
  const end = millis(snapshot?.periodEndsAt);
  const observed = millis(snapshot?.observedAt);
  if (!(start <= observed && observed <= now && now < end && now < millis(snapshot?.validUntil))) return unavailable;

  const meters = Object.entries(freeLimits).map(([meter, limit]) => {
    const value = snapshot.meters?.[meter];
    const pending = count(value?.encumbered);
    const known = count(value?.measured) && pending && value.measured <= value.encumbered;
    return {
      meter, limit,
      measured: known ? value.measured : null,
      encumbered: pending ? value.encumbered : null,
      remaining: known && value.complete === true ? Math.max(0, limit - value.encumbered) : null,
    };
  });
  const viewerRequests = snapshot.viewerRequests;
  return { state: "observed", observedAt: snapshot.observedAt,
    periodStartsAt: snapshot.periodStartsAt, periodEndsAt: snapshot.periodEndsAt, meters,
    viewerRequests: viewerRequests?.complete === true && count(viewerRequests.measured) ? viewerRequests.measured : null };
}

function sameAttempt(receipt, work) {
  return receipt?.operationId === work.operationId && sameAccountScope(receipt, work) && receipt.workId === work.workId &&
    receipt.workVersion === work.workVersion && receipt.attempt === work.attempt &&
    receipt.commit === work.commit && receipt.buildId === work.buildId && receipt.buildAttempt === work.buildAttempt;
}

function verifiedBuild(build, work, now) {
  if (!sameAttempt(build, work) || !["succeeded", "failed", "cancelled"].includes(build.state) ||
      !matches(uuid, build.receiptId) || !(millis(build.completedAt) <= now)) return null;
  return { id: build.buildId, attempt: build.buildAttempt, state: build.state, completedAt: build.completedAt,
    measuredSeconds: count(build.measuredSeconds) ? build.measuredSeconds : null,
    billedSeconds: build.providerBillingVerified === true && count(build.billedSeconds) ? build.billedSeconds : null };
}

function verifiedServing(observation, work, build, now) {
  const observed = millis(observation?.observedAt);
  if (build?.state !== "succeeded" || !sameAttempt(observation, work) ||
      observation.state !== "verified-serving" || !matches(uuid, work.releaseId) ||
      observation.contract !== "paige.cloud.production-website-https-observation.v1" ||
      observation.buildReceiptId !== build.receiptId ||
      observation.releaseId !== work.releaseId || !matches(uuid, observation.receiptId) ||
      !(millis(build.completedAt) <= observed && observed <= now)) return null;
  // The original publisher and independent observer must agree on the exact
  // attested artifact and the SHA-256 of the versioned serving inventory.
  const { signedArtifact } = build;
  if (signedArtifact?.state !== "verified" || !sameAttempt(signedArtifact, work) ||
      !matches(decimalId, signedArtifact.id) ||
      !matches(sha256, signedArtifact.sha256) || !matches(sha256, signedArtifact.inventorySha256) ||
      observation.artifactId !== signedArtifact.id || observation.artifactSha256 !== signedArtifact.sha256 ||
      observation.servingRevision !== signedArtifact.inventorySha256 ||
      observation.observedInventorySha256 !== signedArtifact.inventorySha256) return null;
  // The native Work observer pins the registered hostname. Paths, query strings,
  // aliases and browser-provided hostnames cannot change the observed destination.
  const host = work.registeredHostname;
  if (!matches(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/, host) ||
      host.length > 253 ||
      observation.liveUrl !== `https://${host}/`) return null;
  return { deploymentId: observation.releaseId, revision: observation.servingRevision,
    url: observation.liveUrl, observedAt: observation.observedAt,
    receiptId: observation.receiptId, status: "serving-when-observed" };
}

function releaseUsage(records, work, serving) {
  if (!serving || !Array.isArray(records) || !records.length || records.length > 16 ||
      work.action !== "publish") return unverified;
  const first = records[0];
  const matchesServing = record => sameAttempt(record, work) && record.state === "settled" &&
    record.releaseId === serving.deploymentId && record.observationReceiptId === serving.receiptId &&
    record.quantity === 1 && matches(uuid, record.settlementId);
  // Repeated reads of the same original entry are one unit. Different entries
  // for one operation require reconciliation at the original writer.
  if (!records.every(record => matchesServing(record) && record.settlementId === first.settlementId)) return unverified;
  return { state: "measured", deployments: 1 };
}

function projectRecovery(recovery, selection, serving) {
  if (!serving || recovery?.state !== "available" || !sameAccountScope(recovery, selection) ||
      recovery.expectedReleaseId !== serving.deploymentId || !matches(uuid, recovery.targetReleaseId) ||
      recovery.targetReleaseId === serving.deploymentId || !validCommit(recovery.commit)) return unavailable;
  const { organization, project, application } = selection.scope;
  return { state: "available", previousDeploymentId: recovery.targetReleaseId, commit: recovery.commit,
    path: `/api/cloud/v1/organizations/${organization}/projects/${project}/applications/${application}/environments/production/deployments/lifecycle` };
}

function projectFinancial(customer, provider, selection) {
  const matchesOperation = row => row?.operationId === selection.operationId && row.currency === "USD" &&
    sameAccountScope(row, selection) &&
    matches(grossUsd, row.amountUsd) && matches(uuid, row.receiptId);
  const customerAmount = matchesOperation(customer) && ["quote", "settled"].includes(customer.state)
    ? { state: customer.state, amountUsd: customer.amountUsd, currency: "USD" } : unverified;
  const providerCost = matchesOperation(provider) && provider.state === "reconciled"
    ? { state: "reconciled", amountUsd: provider.amountUsd, currency: "USD" } : unverified;
  return { customerCharge: customerAmount, providerCost };
}

function projectCoverage(reservation, selection, now) {
  if (reservation?.operationId !== selection.operationId || !sameAccountScope(reservation, selection) ||
      !(now < millis(reservation.validUntil))) return unverified;
  if (reservation.state === "covered" && matches(uuid, reservation.reservationId)) return { state: "reserved" };
  if (reservation.state === "exhausted" && (reservation.limit === "sites" ||
      Object.hasOwn(freeLimits, reservation.limit))) return { state: "exhausted", limit: reservation.limit };
  return unverified;
}

// Input is the existing protected read's normalized evidence, bound to a
// currently authorized Accounts actor, scope and billing account. This pure
// receiver does not obtain authority, start Work, settle quota or query AWS.
export function projectCommercialDeployment(selection, evidence, now = Date.now()) {
  if (selection?.scope?.environment !== "production" || !matches(uuid, selection?.operationId) ||
      !validCommit(selection?.commit) || !isCurrent(evidence, selection, now) ||
      evidence.operationId !== selection.operationId || evidence.commit !== selection.commit) return unavailable;

  const { operationId, commit, scope } = selection;
  const capacity = projectCapacity(evidence.capacity, selection, now);
  const { customerCharge, providerCost } = projectFinancial(evidence.customer, evidence.provider, selection);
  const coverage = projectCoverage(evidence.reservation, selection, now);
  const status = { state: "available", scope: publicScope(scope), operationId, commit, capacity, coverage,
    customerCharge, providerCost };

  const work = evidence.work;
  if (work?.operationId !== operationId || work.commit !== commit || !sameAccountScope(work, selection) ||
      !matches(uuid, work.workId) || !matches(decimalId, work.workVersion) ||
      BigInt(work.workVersion) > 9223372036854775807n ||
      !Number.isSafeInteger(work.attempt) || work.attempt < 1 ||
      !matches(decimalId, work.buildId) || !Number.isSafeInteger(work.buildAttempt) ||
      work.buildAttempt < 1 || !["publish", "rollback"].includes(work.action)) return status;

  const build = verifiedBuild(evidence.build, work, now);
  const serving = verifiedServing(evidence.serving, work, build && evidence.build, now);
  return { ...status, work: { id: work.workId, attempt: work.attempt }, build,
    serving: serving ? { deploymentId: serving.deploymentId, revision: serving.revision,
      url: serving.url, status: serving.status,
      observedAt: serving.observedAt } : null,
    deploymentUsage: releaseUsage(evidence.deploymentSettlements, work, serving),
    recovery: projectRecovery(evidence.recovery, selection, serving) };
}

// Each returned row is one original, complete aggregate for this exact
// scope, coverage bucket and interval. Standing quantities (alarms, series,
// bytes retained) are gauges supplied by the producer, not additive events.
export function projectProtectionUsage(selection, evidence, now = Date.now()) {
  if (!isCurrent(evidence, selection, now)) return unavailable;
  const { observedAt, periodStartsAt, periodEndsAt, meters } = evidence;
  if (!(millis(periodStartsAt) <= millis(observedAt) && millis(observedAt) <= now &&
        now < millis(periodEndsAt)) || !Array.isArray(meters) || meters.length > 32) return unavailable;

  const byKey = new Map();
  const byReceipt = new Map();
  const byMeasurement = new Map();
  for (const row of meters) {
    if (!Object.hasOwn(protectionUnits, row?.meter) || row.unit !== protectionUnits[row.meter] ||
        !["included", "plus"].includes(row.coverage) || !count(row.quantity) ||
        !sameAccountScope(row, selection) || row.periodStartsAt !== periodStartsAt || row.periodEndsAt !== periodEndsAt ||
        !matches(uuid, row.receiptId) || !matches(uuid, row.measurementId) || row.state !== "verified" ||
        (row.meter === "isolatedRestoreValidations" && row.cleanupAndIntegrityVerified !== true)) return unavailable;
    const key = `${row.meter}/${row.coverage}`;
    const item = { meter: row.meter, coverage: row.coverage, unit: row.unit, quantity: row.quantity };
    const previous = byKey.get(key);
    if ((byReceipt.has(row.receiptId) && byReceipt.get(row.receiptId) !== key) ||
        (byMeasurement.has(row.measurementId) && byMeasurement.get(row.measurementId) !== key) ||
        (previous && (previous.receiptId !== row.receiptId || previous.measurementId !== row.measurementId ||
          previous.item.quantity !== item.quantity))) return unavailable;
    byReceipt.set(row.receiptId, key);
    byMeasurement.set(row.measurementId, key);
    byKey.set(key, { receiptId: row.receiptId, measurementId: row.measurementId, item });
  }
  return { state: "observed", scope: publicScope(selection.scope), observedAt, periodStartsAt, periodEndsAt,
    meters: [...byKey.values()].map(entry => entry.item) };
}
