import { createHash } from 'node:crypto';

// Receiving boundary for Journey 01, NOT an authority, receipt or history store.
// The original Accounts/Trust + Work/Knowledge/Rail joint reader must authorize
// the current session and bind the exact marked attempt and retained result in
// one protected read. A caller-side context guard alone is not authorization.
const uuid = x => typeof x === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(x);
const slug = x => typeof x === 'string' && /^[a-z0-9][a-z0-9-]{0,62}$/.test(x);
const record = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const positive = x => Number.isSafeInteger(x) && x > 0;
const version = x => typeof x === 'string' && /^[1-9][0-9]{0,18}$/.test(x) && BigInt(x) <= 9223372036854775807n;
const bounded = (x, max) => typeof x === 'string' && x.length > 0 && x.length <= max && !x.includes('\0');
const sha256 = x => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
const states = new Set(['claimed','succeeded','failed','blocked','cancelled','expired','outcome_unknown']);
const scopeKeys = ['organization','project','application','environment'];
const bindingKeys = ['operationId','workId','actorId','tenantId','documentId','workVersion','attempt','revision','sourceKind'];
const unavailable = () => ({status:'unavailable'});

function validBinding(x) {
  return record(x) && record(x.scope) && uuid(x.scope.organization) &&
    scopeKeys.slice(1).every(k => slug(x.scope[k])) &&
    ['operationId','workId','actorId','tenantId','documentId'].every(k => uuid(x[k])) &&
    version(x.workVersion) && positive(x.attempt) && x.attempt <= 25 &&
    positive(x.revision) && x.sourceKind === 'paste';
}

function sameBinding(a,b) {
  return validBinding(b) && bindingKeys.every(k => a[k] === b[k]) &&
    scopeKeys.every(k => a.scope[k] === b.scope[k]);
}

// Only a native, currently authorized exact Rail row can prove a receipt.
// Legacy Knowledge writes job_attempt_id=NULL; such a row is deliberately NOT
// evidence of a particular immutable attempt, even when extraction succeeded.
function exactReceipt(row,b) {
  return record(row) && uuid(row.id) && row.tenant_id === b.tenantId && row.actor_id === b.actorId &&
    row.source_kind === 'capability_run' && row.source_id === b.workId && row.source_revision === 0 &&
    row.capability_key === 'knowledge_extract' && row.outcome === 'capability_succeeded' &&
    row.job_attempt_id === `${b.workId}:${b.attempt}` && record(row.detail) &&
    row.detail.document_id === b.documentId && row.detail.revision === b.revision &&
    row.detail.phase === 'awaiting_review';
}

/**
 * Internal receiving port only. expectedBinding is an original-owner saved
 * selection, not a public request or a value derived from a latest Work row.
 * The supplied jointRead must be implemented by the original custodians; it
 * must perform one authorized, read-only disclosure of binding, original
 * read_tenant_knowledge_pending projection, the original Work terminal_outcome
 * completion fields, and exact unique Rail receipt (or null), refusing stale/
 * mismatched marks, grants, results and ambiguous rows. The terminal outcome
 * is from the same native Work as the retained result, not a reconstructed
 * receipt from a Rail lookup. Never return the raw terminal object to callers.
 * No fallback to independent RPCs, no execution, no retries or usage writes.
 */
export async function readSavedPasteResult(expectedBinding, jointRead, isCurrent) {
  if (!validBinding(expectedBinding) || typeof jointRead !== 'function' || typeof isCurrent !== 'function') return unavailable();
  // Snapshot only the exact original identity; never forward extra fields.
  const scope = Object.freeze(Object.fromEntries(scopeKeys.map(k=>[k,expectedBinding.scope[k]])));
  const expected = Object.freeze({...Object.fromEntries(bindingKeys.map(k=>[k,expectedBinding[k]])),scope});
  try {
    if (isCurrent() !== true) return unavailable();
    const response = await jointRead(expected);
    if (isCurrent() !== true || !record(response) || response.status !== 'authorized' ||
        !sameBinding(expected,response.binding)) return unavailable();
    const p = response.pending, w = p?.work;
    if (!record(p) || p.contract_version !== 1 || p.tenant_id !== expected.tenantId ||
        p.document_id !== expected.documentId || p.revision !== expected.revision ||
        p.extraction_work_id !== expected.workId || p.record_state !== 'draft' ||
        p.source_binding !== null || p.extraction_source_binding !== null ||
        !record(w) || w.work_id !== expected.workId || w.work_kind !== 'knowledge_extract' ||
        w.capability_key !== 'knowledge.extract' || !states.has(w.work_status) ||
        w.attempt_count !== expected.attempt || !positive(w.max_attempts) ||
        w.attempt_count > w.max_attempts || w.max_attempts > 25) return unavailable();
    const base = {status:w.work_status,workId:expected.workId,attempt:expected.attempt};
    if (w.work_status !== 'succeeded') {
      if (p.extraction_outcome !== 'unknown' || p.review_available !== false || p.pending_review !== null) return unavailable();
      return {...base,result:null,receipt:{state:'unverified'},consumption:{state:'unverified'}};
    }
    const review = p.pending_review;
    // Only the retained original paste extraction, not a changed reviewed
    // draft, published artefact, binary source or repeated execution.
    if (p.review_available !== true || !record(review) || review.schema_version !== 1 ||
        review.reviewed_content !== null || review.extraction_version !== 'utf8-v1' ||
        review.coverage !== 'complete' || !bounded(review.extracted_content,480000) ||
        new TextEncoder().encode(review.extracted_content).length > 2097152 || !bounded(p.title,300) ||
        !['capability_succeeded','capability_completed_unrecorded'].includes(p.extraction_outcome)) return unavailable();
    // A native outcome marker is not itself receipt verification. Preserve
    // the known unrecorded completion and never invent measurement or cost.
    const recorded = p.extraction_outcome === 'capability_succeeded';
    const candidateReceipt = recorded && exactReceipt(response.receipt,expected) ? response.receipt : null;
    const digest = candidateReceipt?.detail.result_sha256;
    const resultDigest = createHash('sha256').update(review.extracted_content,'utf8').digest('hex');
    // Bind the receipt to the exact retained UTF-8 result, including when a
    // damaged projection claims the original document revision.
    if (digest != null && (!sha256(digest) || digest !== resultDigest)) {
      return unavailable();
    }
    // Work successor 6751fd26 attaches receipt_id, receipt_attempt and
    // result_sha256 only after the original append-only Rail row is read back.
    // A matching Rail row, even with a digest, is not by itself proof that
    // the Work terminal transition recorded that row. Missing legacy linkage
    // stays unverified; contradictory supplied linkage is refused.
    const terminal = response.terminal_outcome;
    let terminalLinked = false;
    if (terminal != null) {
      if (!record(terminal) || terminal.verified_readback !== true ||
          terminal.work_id !== expected.workId || terminal.document_id !== expected.documentId ||
          terminal.revision !== expected.revision || terminal.phase !== 'awaiting_review' ||
          terminal.outcome !== p.extraction_outcome) return unavailable();
      const linked = ['receipt_id','receipt_attempt','result_sha256'].some(k=>Object.hasOwn(terminal,k));
      if (linked) {
        if (!recorded || !uuid(terminal.receipt_id) || terminal.receipt_attempt !== expected.attempt ||
            !sha256(terminal.result_sha256) || terminal.result_sha256 !== resultDigest) return unavailable();
        if (candidateReceipt && (candidateReceipt.id !== terminal.receipt_id ||
            (digest != null && digest !== terminal.result_sha256))) return unavailable();
        terminalLinked = candidateReceipt !== null && digest != null;
      }
    }
    const receipt = !recorded ? {state:'unrecorded'} : terminalLinked
      ? {state:'verified',receiptId:candidateReceipt.id} : {state:'unverified'};
    return {...base,extractionOutcome:p.extraction_outcome,
      result:{documentId:expected.documentId,revision:expected.revision,title:p.title,content:review.extracted_content},
      receipt,consumption:{state:'unverified'}};
  } catch {
    // Do not leak native errors, customer data or stale authorization details.
    return unavailable();
  }
}
