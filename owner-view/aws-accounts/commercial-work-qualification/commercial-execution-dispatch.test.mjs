import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createCommercialExecutionDispatch } from './commercial-execution-dispatch.mjs';

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const start = Date.parse('2026-12-16T20:44:00.000Z');
const iso = offset => new Date(start + offset).toISOString();
const scope = { organization: id(1), project: 'project', application: 'app', environment: 'production' };
const binding = { operationId: id(2), intentId: id(3), workId: id(4), actorId: id(5), tenantId: id(6),
  serviceId: 'cloud.event-job', workload: 'knowledge-paste', intentDigest: 'a'.repeat(64), scope };
const period = { id: 'original-period:1', startsAt: iso(-100000), endsAt: iso(10000) };
const account = { schema: 'paige.cloud.commercial-account.v1', billingAccountId: id(7), state: 'authorized', scope,
  catalogRevision: '2026-12-16.3', period: { ...period, verifiedUntil: iso(1000) } };
const hold = { state: 'held', binding, billingAccount: account.billingAccountId, planRevision: id(8),
  catalogRevision: account.catalogRevision, periodId: period.id, reservationId: id(9), validUntil: iso(3000),
  agentSlots: 0, vcpuMilli: null, memoryBytes: null };
const paste = { documentId: id(10), revision: 1 };
const mark = { workId: binding.workId, workVersion: '9007199254740993', attempt: 1 };
const committed = { state: 'committed', binding, account, period, hold, mark, paste, admissionReceiptId: id(11),
  admittedAt: iso(-10), cutoffAt: iso(2000) };

function fixture(options = {}) {
  let now = start;
  let consumed = false;
  let observed = null;
  const calls = { lookups: 0, claims: 0, wakes: 0, observations: 0 };
  const dispatch = createCommercialExecutionDispatch({ clock: () => now,
    readCommittedAdmission: async () => { calls.lookups++; return options.row ?? committed; },
    takeOriginalDispatch: async admitted => {
      calls.claims++;
      if (consumed) return { ...admitted, state: 'observe-only' };
      consumed = true;
      if (options.lostClaim) throw Error('claim acknowledgement lost');
      if (options.lateClaim) now += 1000;
      return { ...admitted, state: 'fresh', dispatchReceiptId: id(12), ...options.claimDrift };
    },
    wakeOriginalActionBus: async fence => {
      assert.equal(fence.mark.workId, committed.mark.workId);
      assert.equal(fence.hold.reservationId, (options.row ?? committed).hold.reservationId);
      calls.wakes++;
      observed = { ...fence, state: 'dispatched' };
      if (options.lostWake) throw Error('wake acknowledgement lost');
      return observed;
    },
    readOriginalDispatch: async () => {
      calls.observations++;
      return observed && { ...observed, ...options.observerDrift };
    }
  });
  return { dispatch, calls, moveClock: offset => { now = start + offset; } };
}

test('rejects hosting classification before touching a commercial execution port', async () => {
  const f = fixture();
  assert.deepEqual(await f.dispatch({ ...binding, serviceId: 'cloud.deployment' }), { state: 'not-applicable' });
  assert.deepEqual(f.calls, { lookups: 0, claims: 0, wakes: 0, observations: 0 });
});

test('uses the exact committed native mark and one Action Bus send across duplicate delivery', async () => {
  const f = fixture();
  assert.deepEqual(await f.dispatch(binding), { state: 'dispatched', dispatchReceiptId: id(12) });
  assert.deepEqual(await f.dispatch(binding), { state: 'dispatched', dispatchReceiptId: id(12) });
  assert.deepEqual(f.calls, { lookups: 2, claims: 2, wakes: 1, observations: 1 });
});

test('identical period dates cannot authorize a hold from a substituted opaque period', async () => {
  for (const row of [{ ...committed, account: { ...account, period: { ...account.period, id: 'another-period' } } },
    { ...committed, hold: { ...hold, periodId: 'another-period' } }, { ...committed, account: { ...account, billingAccountId: id(42) } }]) {
    const f = fixture({ row });
    assert.deepEqual(await f.dispatch(binding), { state: 'authority-unavailable' });
    assert.equal(f.calls.claims, 0);
  }
});

test('a fresh claimant cannot substitute the Work mark, paste revision, intent, or cutoff', async () => {
  for (const claimDrift of [{ mark: { ...mark, attempt: 2 } }, { paste: { ...paste, revision: 2 } },
    { binding: { ...binding, intentDigest: 'b'.repeat(64) } }, { cutoffAt: iso(1001) }]) {
    const f = fixture({ claimDrift });
    assert.equal((await f.dispatch(binding)).state, 'outcome-unknown');
    assert.equal(f.calls.wakes, 0);
  }
});

test('a fresh response that carries a settled or absent hold never reaches Action Bus', async () => {
  for (const state of ['settled', undefined]) {
    const f = fixture({ claimDrift: { hold: { ...hold, state } } });
    assert.equal((await f.dispatch(binding)).state, 'outcome-unknown');
    assert.deepEqual(f.calls, { lookups: 1, claims: 1, wakes: 0, observations: 1 });
  }
  const retained = fixture({ row: { ...committed, hold: { ...hold, state: 'settled' } } });
  assert.equal((await retained.dispatch(binding)).state, 'outcome-unknown');
  assert.deepEqual(retained.calls, { lookups: 1, claims: 0, wakes: 0, observations: 1 });
});

test('a claim acknowledged at the exclusive account snapshot cutoff produces no Action Bus send', async () => {
  const f = fixture({ lateClaim: true });
  assert.equal((await f.dispatch(binding)).state, 'outcome-unknown');
  assert.equal((await f.dispatch(binding)).state, 'outcome-unknown');
  assert.equal(f.calls.claims, 1);
  assert.equal(f.calls.wakes, 0);
});

test('a lost fresh claim receipt cannot be reconstructed by a second request', async () => {
  const f = fixture({ lostClaim: true });
  assert.equal((await f.dispatch(binding)).state, 'outcome-unknown');
  assert.equal((await f.dispatch(binding)).state, 'outcome-unknown');
  assert.equal(f.calls.wakes, 0);
});

test('uncertain Action Bus send is read back across expiry and never sent twice', async () => {
  const f = fixture({ lostWake: true });
  assert.deepEqual(await f.dispatch(binding), { state: 'dispatched', dispatchReceiptId: id(12) });
  f.moveClock(1000);
  assert.deepEqual(await f.dispatch(binding), { state: 'dispatched', dispatchReceiptId: id(12) });
  assert.equal(f.calls.claims, 1);
  assert.equal(f.calls.wakes, 1);
});

test('a substituted observer receipt stays unconfirmed and cannot cause a replay send', async () => {
  const f = fixture({ lostWake: true, observerDrift: { period: { ...period, id: 'swapped' } } });
  assert.equal((await f.dispatch(binding)).state, 'outcome-unknown');
  assert.equal((await f.dispatch(binding)).state, 'outcome-unknown');
  assert.equal(f.calls.wakes, 1);
});

test('Agent Execution retains the original bounded resource profile across its dispatch claim', async () => {
  const agentBinding = { ...binding, serviceId: 'cloud.agent-execution', workload: 'agent-work' };
  const agentHold = { ...hold, binding: agentBinding, agentSlots: 1, vcpuMilli: 500, memoryBytes: 1000000000 };
  const row = { ...committed, binding: agentBinding, hold: agentHold, paste: null };
  const f = fixture({ row });
  assert.deepEqual(await f.dispatch(agentBinding), { state: 'dispatched', dispatchReceiptId: id(12) });
  const wrongClaim = fixture({ row, claimDrift: { hold: { ...agentHold, vcpuMilli: 1000 } } });
  assert.equal((await wrongClaim.dispatch(agentBinding)).state, 'outcome-unknown');
  assert.equal(wrongClaim.calls.wakes, 0);
  const invalid = fixture({ row: { ...row, hold: { ...agentHold, agentSlots: 2 } } });
  assert.equal((await invalid.dispatch(agentBinding)).state, 'authority-unavailable');
  assert.equal(invalid.calls.claims, 0);
});

const allowanceSource = process.env.PAIGE_COMMERCIAL_ALLOWANCE_SOURCE;
test('exact #159 allowance commits one hold before the original Work gate consumes its dispatch right',
  { skip: !allowanceSource }, async () => {
    const gitHash = async path => {
      const b = await readFile(path);
      return createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');
    };
    assert.equal(await gitHash(allowanceSource), 'f0bb96ed68db2dc9cf02b5ecd424876eb7da88c4');
    assert.equal(await gitHash(join(dirname(allowanceSource), 'knowledge-paste-history.mjs')),
      '2bf012b393abc45e2d8560135e0512d005b1468e');
    const { createExecutionAllowance } = await import(pathToFileURL(allowanceSource).href);

    const meterNames = ['completedJobs', 'workflowActions', 'computeGbMs', 'logBytes', 'resultBytes'];
    const exact = Object.fromEntries(meterNames.map(key => [key, 0]));
    const meterLimits = { 'automation.completedJobs': [5000, 'count'], 'automation.workflowActions': [50000, 'count'],
      'automation.gbSeconds': [5000, 'gb-seconds'], 'automation.logBytes': [500000000, 'bytes'],
      'automation.resultBytes': [1000000000, 'bytes'] };
    const originalAccount = { ...account, includedOfferIds: ['automation'],
      balances: Object.entries(meterLimits).map(([meter, [limit, unit]]) => ({ meter, limit, unit, timing: 'month',
        used: 0, held: 0, remaining: limit })) };
    const catalog = { schema: 'paige.cloud.environment-service-catalog.v1', catalogVersion: 1, scope,
      services: ['cloud.event-job', 'cloud.agent-execution'].map(id => ({ id, family: 'intelligence-automation' })) };
    const estimate = { amounts: { ...exact, completedJobs: 1, computeGbMs: 100 } };
    let saved = null;
    let writes = 0;
    const reserve = createExecutionAllowance(async ({ binding }, apply) => apply({
      authority: { ...hold, binding, state: 'eligible', cutoffAt: committed.cutoffAt }, isCurrent: () => true,
      catalog, commercialAccount: originalAccount, estimate, existing: saved,
      ledger: { billingAccount: account.billingAccountId, periodId: period.id, periodStartsAt: period.startsAt,
        periodEndsAt: period.endsAt, agentActiveSlots: 0, encumbered: { 'cloud.event-job': exact,
          'cloud.agent-execution': { completedWorkItems: 0, executionMs: 0, logBytes: 0, resultBytes: 0 } } },
      persist: async change => { writes++; saved = { ...change.record, state: 'held', reservationId: hold.reservationId }; return saved; }
    }), () => start);

    assert.deepEqual(await reserve('reserve', binding), { state: 'held', reservationId: hold.reservationId, validUntil: iso(1000) });
    assert.equal((await reserve('reserve', binding)).reservationId, hold.reservationId);
    const f = fixture({ row: { ...committed, account: originalAccount, hold: saved } });
    assert.equal((await f.dispatch(binding)).state, 'dispatched');
    f.moveClock(1000);
    assert.equal((await f.dispatch(binding)).state, 'dispatched');
    assert.equal(writes, 1);
    assert.equal(f.calls.wakes, 1);
  });
