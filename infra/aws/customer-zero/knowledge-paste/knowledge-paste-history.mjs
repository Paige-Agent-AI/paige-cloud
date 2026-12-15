import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha256 = /^[a-f0-9]{64}$/;
const positive = value => Number.isSafeInteger(value) && value > 0;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isUuid = value => typeof value === 'string' && uuid.test(value);
const scopeFields = ['organization', 'project', 'application', 'environment'];

function validScope(scope) {
  return record(scope) && Object.keys(scope).length === scopeFields.length &&
    Object.hasOwn(scope, 'organization') && isUuid(scope.organization) &&
    scopeFields.slice(1).every(key => Object.hasOwn(scope, key) && typeof scope[key] === 'string' &&
      /^[a-z0-9][a-z0-9-]{0,47}$/.test(scope[key]));
}

function snapshot(row, locator) {
  if (!record(row) || !validScope(row.scope) || !isDeepStrictEqual(row.scope, locator.scope) ||
      row.operationId !== locator.operationId || row.workId !== locator.workId ||
      row.capability !== 'knowledge.extract' || row.source !== 'paste' || row.phase !== 'awaiting_review' ||
      !positive(row.attempt) || !isUuid(row.documentId) || !positive(row.revision) ||
      !['capability_succeeded', 'capability_completed_unrecorded'].includes(row.outcome)) return null;

  const artifact = row.result;
  if (!record(artifact) || typeof artifact.sha256 !== 'string' || !sha256.test(artifact.sha256) ||
      typeof artifact.content !== 'string' || artifact.content.length === 0 || artifact.content.includes('\0') ||
      Buffer.byteLength(artifact.content, 'utf8') > 2_097_152 ||
      createHash('sha256').update(artifact.content, 'utf8').digest('hex') !== artifact.sha256) return null;

  const receipt = row.receipt;
  const recorded = row.outcome === 'capability_succeeded' && record(receipt) && isUuid(receipt.id) &&
    receipt.operationId === row.operationId && receipt.workId === row.workId && receipt.attempt === row.attempt &&
    receipt.documentId === row.documentId && receipt.revision === row.revision && receipt.resultSha256 === artifact.sha256;
  const receiptState = recorded ? 'recorded' :
    row.outcome === 'capability_completed_unrecorded' ? 'completed_unrecorded' : 'receipt_unavailable';

  return { scope: locator.scope, operationId: row.operationId, workId: row.workId, attempt: row.attempt,
    documentId: row.documentId, revision: row.revision, phase: row.phase,
    result: { content: artifact.content, sha256: artifact.sha256 }, receiptState, receiptId: recorded ? receipt.id : null };
}

// Supply the original Accounts/Work authorized read of the exact saved result and
// Rail receipt. That port authenticates the current actor and checks the full Cloud
// scope before returning a row. This consumer makes only those read calls.
export async function reopenKnowledgePaste(locator, readAuthorizedCompletion) {
  if (!record(locator) || !validScope(locator.scope) || !isUuid(locator.operationId) || !isUuid(locator.workId) ||
      typeof readAuthorizedCompletion !== 'function') return null;
  const scope = Object.freeze(Object.fromEntries(scopeFields.map(key => [key, locator.scope[key]])));
  const target = Object.freeze({ scope, operationId: locator.operationId, workId: locator.workId });
  const first = snapshot(await readAuthorizedCompletion(target), target);
  if (!first) return null;
  const finalRead = snapshot(await readAuthorizedCompletion(target), target);
  return isDeepStrictEqual(first, finalRead) ? finalRead : null;
}
