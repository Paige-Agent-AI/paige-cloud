import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createPreviewWorkTransition } from './private-preview-work-transition.mjs';

const accountsSource = process.env.PAIGE_PREVIEW_ACCOUNTS_SOURCE;
let createPreviewManagement;
if (accountsSource) {
  const bytes = await readFile(accountsSource);
  const gitBlob = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  assert.equal(gitBlob, '042c3ecdb5859e5f94bf0725cf25e2474fae83fc');
  ({ createPreviewManagement } = await import(pathToFileURL(accountsSource).href));
}

const check = (name, run) => test(name, { skip: !createPreviewManagement }, run);
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const time = Date.parse('2026-12-16T18:30:00.000Z');
const iso = offset => new Date(time + offset).toISOString();
const scope = { organization: id(1), project: 'project', application: 'app', environment: 'preview' };
const input = { actor: id(2), sessionRef: id(3), scope, unitId: id(4), intent: {
  action: 'share', operationId: id(5), account: id(6), grantActions: ['metadata', 'content'], expiresAt: iso(30000)
} };
const receiptId = id(7);
const grantId = id(8);
const workId = id(9);
const snapshot = { id: input.unitId, scope, tag: 'unit-revision-6', revokedAt: null, expiresAt: iso(80000),
  grants: [{ account: id(6), scope }] };

function fixture({ failAfterCommit = false, readUnknown = false, driftReceipt = {}, advanceOnRead = 0, loseRecipient = false } = {}) {
  let now = time;
  let denied = false;
  let receipt;
  let queue = Promise.resolve();
  const effects = { reads: 0, commits: 0, operations: [] };
  const withTransaction = (request, callback) => {
    const run = queue.then(async () => {
      let proposed;
      const result = await callback({ unit: snapshot,
        authority: denied ? { state: 'session-denied' } : { ...request, state: 'authorized', grantId,
          cutoffAt: iso(60000), recipient: { account: request.account, scope, unitId: request.unitId,
            state: loseRecipient ? 'ineligible' : 'eligible', validUntil: iso(60000), delegableActions: ['metadata', 'content'] } },
        readOperation: async () => {
          effects.reads++;
          now += advanceOnRead;
          return readUnknown ? null : receipt ? { state: 'found', receipt } : { state: 'absent' };
        },
        commitWorkAndUnit: async operation => {
          proposed = { ...operation, state: 'committed', receiptId, workId, workVersion: '9007199254740993', workAttempt: 1,
            ...driftReceipt };
          return proposed;
        }
      });
      if (proposed) {
        effects.commits++;
        effects.operations.push(proposed);
        receipt = proposed;
        if (failAfterCommit) throw new Error('commit reply lost');
      }
      return result;
    });
    queue = run.catch(() => {});
    return run;
  };
  const manage = createPreviewManagement(createPreviewWorkTransition(withTransaction, () => now), () => now);
  return { manage, effects, deny: () => { denied = true; } };
}

for (const action of ['share', 'revoke', 'close']) {
  check(`exact Accounts ${action} binds one original Work receipt and replays it without an effect`, async () => {
    const f = fixture();
    const intent = action === 'share' ? input.intent : { action, operationId: input.intent.operationId,
      ...(action === 'revoke' && { account: input.intent.account }) };
    const request = { ...input, intent };
    assert.deepEqual(await f.manage(request), { state: 'committed', receiptId });
    assert.deepEqual(await f.manage(request), { state: 'replayed', receiptId });
    assert.equal(f.effects.commits, 1);
    const committed = f.effects.operations[0];
    assert.equal(committed.sessionRef, input.sessionRef);
    assert.equal(committed.unitTag, snapshot.tag);
    assert.equal(committed.grantId, grantId);
    assert.equal(committed.cutoffAt, iso(60000));
  });
}

check('concurrent delivery serialized by the original transaction retains one terminal attempt', async () => {
  const f = fixture();
  assert.deepEqual(await Promise.all([f.manage(input), f.manage(input)]), [
    { state: 'committed', receiptId }, { state: 'replayed', receiptId }
  ]);
  assert.equal(f.effects.commits, 1);
});

check('an uncertain commit recovers by original operation ID without writing again', async () => {
  const f = fixture({ failAfterCommit: true });
  assert.deepEqual(await f.manage(input), { state: 'authority-unavailable' });
  assert.deepEqual(await f.manage(input), { state: 'replayed', receiptId });
  assert.equal(f.effects.commits, 1);
});

check('withdrawal withholds the existing receipt before lookup', async () => {
  const f = fixture();
  await f.manage(input);
  f.deny();
  assert.deepEqual(await f.manage(input), { state: 'session-denied' });
  assert.equal(f.effects.reads, 1);
  assert.equal(f.effects.commits, 1);
});

check('operation reuse with changed immutable intent leaves the original transition intact', async () => {
  const f = fixture();
  await f.manage(input);
  assert.deepEqual(await f.manage({ ...input, intent: { ...input.intent, expiresAt: iso(20000) } }), { state: 'conflict' });
  assert.deepEqual(await f.manage(input), { state: 'replayed', receiptId });
  assert.equal(f.effects.commits, 1);
});

check('unconfirmed absence, expired authority and ineligible recipient cannot write', async () => {
  for (const options of [{ readUnknown: true }, { advanceOnRead: 60000 }, { loseRecipient: true }]) {
    const f = fixture(options);
    assert.equal((await f.manage(input)).state, options.loseRecipient ? 'denied' : 'authority-unavailable');
    assert.equal(f.effects.commits, 0);
  }
});

check('malformed terminal receipt leaves the original transaction uncommitted', async () => {
  const f = fixture({ driftReceipt: { workAttempt: 2 } });
  assert.deepEqual(await f.manage(input), { state: 'authority-unavailable' });
  assert.equal(f.effects.commits, 0);
});
