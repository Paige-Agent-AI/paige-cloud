import { utcMillis } from "./hvises-utc-evidence.mjs";

// This projection consumes observations already selected by an authorized original Work reader.
// It neither looks up Work nor grants access, and never creates receipt identifiers.
export const executionPhases = Object.freeze([
  "queue", "admission", "source_verification", "environment_acquisition", "initialization",
  "execution", "verification", "artifact_attestation", "promotion", "serving", "recovery", "cleanup", "accepted_outcome"
]);

const identityFields = ["operationId", "workId", "workVersion", "workAttempt", "scopeKey", "sourceRevision"];
const observationFields = [...identityFields, "phase", "boundary", "observedAt", "source"];
const nonempty = value => typeof value === "string" && value.trim().length > 0;

export function measureWorkExecution(work, observations) {
  if (!work || ![work.workVersion, work.workAttempt].every(value => Number.isSafeInteger(value) && value > 0) ||
      ![work.operationId, work.workId, work.scopeKey, work.sourceRevision].every(nonempty)) {
    throw new TypeError("Original Work identity, authority scope and source revision are required.");
  }

  const receipts = new Map();
  const disputed = new Set();
  for (const observation of observations) {
    if (!observation || !nonempty(observation.receiptId)) continue;
    if (observation.receiptField !== undefined && !nonempty(observation.receiptField)) continue;
    // Two timestamps can come from distinct fields of one immutable provider receipt.
    const key = JSON.stringify([observation.receiptId, observation.receiptField ?? null]);
    const prior = receipts.get(key);
    if (prior && observationFields.some(field => prior[field] !== observation[field])) {
      disputed.add(key);
    } else if (!prior) receipts.set(key, observation);
  }

  return executionPhases.map(phase => {
    const eligible = [...receipts].filter(([key, receipt]) => receipt.phase === phase &&
      identityFields.every(field => receipt[field] === work[field]) && nonempty(receipt.source) &&
      Number.isFinite(utcMillis(receipt.observedAt)) && !disputed.has(key)).map(([, receipt]) => receipt);
    const starts = eligible.filter(receipt => receipt.boundary === "start");
    const ends = eligible.filter(receipt => receipt.boundary === "end");
    const start = starts.length === 1 ? receiptView(starts[0]) : null;
    const end = ends.length === 1 ? receiptView(ends[0]) : null;
    const elapsedMs = start && end && start.source === end.source
      ? utcMillis(end.observedAt) - utcMillis(start.observedAt) : null;
    return { phase, start, end, elapsedMs: elapsedMs !== null && elapsedMs >= 0 ? elapsedMs : null };
  });
}

function receiptView({ receiptId, receiptField, observedAt, source }) {
  return { receiptId, ...(receiptField === undefined ? {} : { receiptField }), observedAt, source };
}
