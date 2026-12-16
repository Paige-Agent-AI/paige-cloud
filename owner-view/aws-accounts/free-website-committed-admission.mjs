const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha256 = /^[a-f0-9]{64}$/;
const periodKey = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const revisionKey = /^[0-9]{4}-[0-9]{2}-[0-9]{2}\.[1-9][0-9]*$/;
const scopeKeys = ["organization", "project", "application", "environment"];
const originalSourceKeys = ["installationId", "repositoryId", "ref", "commit", "workflowId", "runId", "runAttempt"];
const reservationKeys = ["actor", "operationId", "bindingId", "billingAccountId", "periodId", "catalogRevision", "reservationId",
  "planRevision", "ledgerEvidenceSha256"];

const exact = (expression, value) => typeof value === "string" && expression.exec(value)?.[0] === value;
const matches = (value, expected, keys) => value && expected && keys.every(key => Object.hasOwn(value, key) && value[key] === expected[key]);
const pick = (value, keys) => Object.freeze(Object.fromEntries(keys.map(key => [key, value[key]])));

function utc(value) {
  if (typeof value !== "string" || value.length !== 24) return NaN;
  const result = Date.parse(value);
  return Number.isFinite(result) && new Date(result).toISOString() === value ? result : NaN;
}

// The original same-primary reader returns a committed Work row and the
// matching immutable allowance hold. A display balance or a new reservation
// decision cannot serve as either record. This projection never claims Work,
// consumes allowances, or restores authority after the original cutoff.
export function projectCommittedFreeWebsiteAdmission(records, pointer) {
  const { admission, hold } = records ?? {};
  if (admission?.state !== "committed" || hold?.state !== "covered" || hold.offer !== "free-v1" ||
      !matches(admission, pointer, ["operationId", "workId"]) || !matches(admission.scope, pointer.scope, scopeKeys) ||
      admission.scope.environment !== "production" || !matches(hold, admission, reservationKeys) || !matches(hold.scope, admission.scope, scopeKeys) ||
      ![admission.actor, admission.workId, admission.operationId, admission.bindingId, admission.admissionReceiptId,
        hold.billingAccountId, hold.reservationId, hold.planRevision].every(value => exact(uuid, value)) ||
      !exact(periodKey, hold.periodId) || !exact(revisionKey, hold.catalogRevision) || !exact(sha256, hold.ledgerEvidenceSha256) ||
      !admission.source || !admission.artifact) return null;

  const originalPeriodEnds = utc(hold.periodEndsAt);
  const cutoff = Math.min(utc(admission.cutoffAt), utc(hold.validUntil), originalPeriodEnds);
  if (!Number.isFinite(cutoff) || !(utc(hold.periodStartsAt) < cutoff)) return null;
  const cutoffAt = new Date(cutoff).toISOString();
  const scope = pick(admission.scope, scopeKeys);
  return Object.freeze({ ...pick(admission, ["state", "actor", "bindingId", "operationId", "workId", "workVersion", "attempt", "admissionReceiptId"]),
    scope, source: pick(admission.source, originalSourceKeys), artifact: pick(admission.artifact, ["id", "sha256"]), cutoffAt,
    reservation: Object.freeze({ ...pick(hold, ["state", "offer", "actor", "operationId", "bindingId", "reservationId", "periodId",
      "catalogRevision", "planRevision", "ledgerEvidenceSha256"]), scope, billingAccount: hold.billingAccountId, validUntil: cutoffAt }) });
}
