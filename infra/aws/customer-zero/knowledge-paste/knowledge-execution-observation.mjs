import { readSavedPasteResult } from "./knowledge-paste-history.mjs";
import { measureWorkExecution } from "./hvises-work-execution-evidence.mjs";

const scopeFields = ["organization", "project", "application", "environment"];
const boundedRevision = value => typeof value === "string" && value.length <= 128 && value.trim().length > 0;

// The original joint reader owns authorization and the attribution of any
// optional execution observations to the same immutable terminal receipt.
// The caller must supply the original reviewed source revision for that Work.
export async function readKnowledgeExecutionObservation(binding, sourceRevision, jointRead, isCurrent) {
  let selection;
  let original;
  const saved = await readSavedPasteResult(binding, async exact => {
    selection = exact;
    const response = await jointRead(exact);
    original = response?.executionObservation;
    return response;
  }, isCurrent);

  if (saved.status === "unavailable") return saved;
  try {
    if (isCurrent() !== true) return { status: "unavailable" };
  } catch {
    return { status: "unavailable" };
  }
  const result = {
    status: saved.status,
    workId: saved.workId,
    attempt: saved.attempt,
    receipt: saved.receipt,
    elapsedExecution: { state: "unverified" },
    consumption: saved.consumption
  };
  if (saved.status !== "succeeded" || saved.receipt.state !== "verified" ||
      original?.terminalReceiptId !== saved.receipt.receiptId || !boundedRevision(sourceRevision) ||
      original.sourceRevision !== sourceRevision || !Array.isArray(original.boundaries) ||
      original.boundaries.length < 2 || original.boundaries.length > 8) return result;

  // Native marks are decimal bigint strings. The existing timing helper
  // accepts safe JS integers. A larger mark cannot be rounded into a match.
  const workVersion = Number(selection.workVersion);
  if (!Number.isSafeInteger(workVersion) || workVersion < 1 ||
      String(workVersion) !== selection.workVersion) return result;
  const work = {
    operationId: selection.operationId,
    workId: selection.workId,
    workVersion,
    workAttempt: selection.attempt,
    scopeKey: scopeFields.map(field => selection.scope[field]).join("/"),
    sourceRevision
  };
  const rows = original.boundaries;
  if (!rows.every(row => row?.phase === "execution" &&
      Object.entries(work).every(([field, value]) => row[field] === value))) return result;
  const phase = measureWorkExecution(work, rows).find(item => item.phase === "execution");
  if (phase.elapsedMs === null) return result;
  return {
    ...result,
    elapsedExecution: {
      state: "observed",
      milliseconds: phase.elapsedMs,
      start: phase.start,
      end: phase.end
    }
  };
}
