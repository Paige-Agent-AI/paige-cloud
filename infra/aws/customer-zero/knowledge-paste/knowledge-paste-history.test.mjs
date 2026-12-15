import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { reopenKnowledgePaste } from './knowledge-paste-history.mjs';

const id = n => `90000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const scope = { organization: id(1), project: 'reference', application: 'knowledge', environment: 'qualification' };
const locator = { scope, operationId: id(2), workId: id(3) };
const other = { scope, operationId: id(4), workId: id(5) };

function saved(target, documentId, receiptId, content) {
  const sha256 = createHash('sha256').update(content, 'utf8').digest('hex');
  return { ...target, capability: 'knowledge.extract', source: 'paste', phase: 'awaiting_review',
    attempt: 2, revision: 7, documentId, outcome: 'capability_succeeded', result: { content, sha256 },
    receipt: { id: receiptId, operationId: target.operationId, workId: target.workId, attempt: 2,
      documentId, revision: 7, resultSha256: sha256 } };
}

const one = saved(locator, id(6), id(7), 'First saved objective, café.');
const two = saved(other, id(8), id(9), 'Second saved objective.');

test('two retained Work items reopen independently with their original attempt, revision and receipt', async () => {
  const reads = [];
  const rows = new Map([[one.workId, one], [two.workId, two]]);
  const read = async request => { reads.push(request); return rows.get(request.workId); };
  const a = await reopenKnowledgePaste(locator, read);
  assert.equal((await reopenKnowledgePaste(other, read)).receiptId, two.receipt.id);
  assert.deepEqual(await reopenKnowledgePaste(locator, read), a);
  assert.deepEqual(a, { ...locator, attempt: 2, revision: 7, documentId: one.documentId, phase: 'awaiting_review',
    result: one.result, receiptState: 'recorded', receiptId: one.receipt.id });
  assert.deepEqual(reads, [locator, locator, other, other, locator, locator]);
});

test('refuses foreign Work, scope, purpose or mismatching artifact digest', async () => {
  for (const row of [two, { ...one, scope: { ...scope, environment: 'foreign' } },
    { ...one, source: 'file' }, { ...one, capability: 'knowledge.publish' },
    { ...one, result: { ...one.result, content: 'Other bytes' } }]) {
    assert.equal(await reopenKnowledgePaste(locator, async () => row), null);
  }
});

test('missing or mismatched receipt preserves only the current authorized result', async () => {
  for (const receipt of [null, { ...one.receipt, attempt: 1 }, { ...one.receipt, operationId: other.operationId },
    { ...one.receipt, revision: 8 }, { ...one.receipt, resultSha256: two.result.sha256 }]) {
    const response = await reopenKnowledgePaste(locator, async () => ({ ...one, receipt }));
    assert.equal(response.receiptState, 'receipt_unavailable');
    assert.equal(response.receiptId, null);
    assert.deepEqual(response.result, one.result);
  }
  const retained = await reopenKnowledgePaste(locator, async () => ({ ...one, outcome: 'capability_completed_unrecorded' }));
  assert.equal(retained.receiptState, 'completed_unrecorded');
  assert.equal(retained.receiptId, null);
});

test('final authority denial, artifact drift or receipt drift withholds the read', async () => {
  for (const second of [null, { ...one, result: two.result }, { ...one, receipt: null },
    { ...one, attempt: 3 }, { ...one, receipt: { ...one.receipt, id: id(10) } }]) {
    const responses = [one, second];
    assert.equal(await reopenKnowledgePaste(locator, async () => responses.shift()), null);
    assert.equal(responses.length, 0);
  }
});

test('selects a stable locator and projects authorized fields without copying internal data', async () => {
  const request = structuredClone(locator);
  let calls = 0;
  const output = await reopenKnowledgePaste(request, async x => {
    if (++calls === 1) request.scope.environment = 'foreign';
    assert.deepEqual(x, locator);
    return { ...one, providerToken: 'synthetic', usage: 90, result: { ...one.result, serverKey: 'synthetic' } };
  });
  assert.equal(output.scope.environment, scope.environment);
  assert.equal(output.usage, undefined);
  assert.equal(output.providerToken, undefined);
  assert.equal(output.result.serverKey, undefined);
  await assert.rejects(reopenKnowledgePaste(locator, async () => { throw Error('read unavailable'); }), /read unavailable/);
});
