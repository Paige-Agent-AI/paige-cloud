// Versioned Cloud-side Work request/readback contract.
//
// The original Work/Harness native mark is authoritative. This module pins the
// envelope the Cloud adapters already exchange with it so a producer/consumer
// drift fails closed instead of being silently coerced. It never invents a
// Work identity, timestamp or receipt: a lost reply stays unknown until the
// same operation is re-read.

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const positiveInteger = /^[1-9][0-9]{0,18}$/;
const environments = ["development", "preview", "production"];
const actions = ["read", "register", "discover", "lifecycle", "rollback"];
const statuses = ["found", "absent", "unknown", "denied"];

export const WORK_CONTRACT_VERSION = "paige.cloud.work-contract.v1";
export const WORK_REQUEST_FIELDS = Object.freeze(["version", "organization", "project", "application",
  "environment", "operationId", "attempt", "action", "validUntil"]);
export const WORK_READBACK_FIELDS = Object.freeze(["version", "operationId", "workId", "workVersion",
  "attempt", "status"]);

function exactFields(value, fields) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
}

function validRequest(value) {
  return exactFields(value, WORK_REQUEST_FIELDS) && value.version === WORK_CONTRACT_VERSION &&
    uuid.test(value.organization ?? "") && [value.project, value.application].every(item => slug.test(item ?? "")) &&
    environments.includes(value.environment) && uuid.test(value.operationId ?? "") &&
    Number.isSafeInteger(value.attempt) && value.attempt > 0 && actions.includes(value.action) &&
    typeof value.validUntil === "string" && Number.isFinite(Date.parse(value.validUntil));
}

// Returns one frozen request, or null when the envelope is malformed or the
// authority has already expired at the supplied clock. No timestamp is added.
export function createWorkRequest(input, clock = () => new Date()) {
  // Unknown input is drift, not something to drop silently.
  if (input === null || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some(key => !WORK_REQUEST_FIELDS.includes(key))) return null;
  const request = {
    version: WORK_CONTRACT_VERSION,
    organization: input?.organization, project: input?.project, application: input?.application,
    environment: input?.environment, operationId: input?.operationId, attempt: input?.attempt,
    action: input?.action, validUntil: input?.validUntil
  };
  if (!validRequest(request) || Date.parse(request.validUntil) <= clock().getTime()) return null;
  return Object.freeze(request);
}

// A readback is accepted only for the exact request that produced it. A stale
// attempt, foreign operation, drifted version or unknown status is withheld.
export function acceptWorkReadback(request, readback) {
  if (!validRequest(request) || !exactFields(readback, WORK_READBACK_FIELDS) ||
      readback.version !== request.version || readback.operationId !== request.operationId ||
      readback.attempt !== request.attempt || !statuses.includes(readback.status)) return null;
  const identity = readback.status === "found"
    ? typeof readback.workId === "string" && uuid.test(readback.workId) &&
      typeof readback.workVersion === "string" && positiveInteger.test(readback.workVersion)
    : readback.workId === null && readback.workVersion === null;
  if (!identity) return null;
  return Object.freeze({ version: readback.version, operationId: readback.operationId,
    workId: readback.workId, workVersion: readback.workVersion, attempt: readback.attempt,
    status: readback.status });
}

// The reply ledger keeps one receipt per operation. A repeated identical reply
// is idempotent; a conflicting replay is refused; an unanswered operation stays
// explicitly unknown and is never synthesized.
export function createWorkReplyLedger() {
  const replies = new Map();
  return Object.freeze({
    record(request, readback) {
      const accepted = acceptWorkReadback(request, readback);
      // An unknown reply is not a receipt: keep the operation unanswered until
      // the same operation is re-read to a definitive status.
      if (!accepted || accepted.status === "unknown") return null;
      const prior = replies.get(request.operationId);
      if (prior) {
        return JSON.stringify(prior) === JSON.stringify(accepted) ? prior : null;
      }
      replies.set(request.operationId, accepted);
      return accepted;
    },
    read(operationId) {
      return replies.get(operationId) ?? Object.freeze({ status: "unknown" });
    }
  });
}
