import assert from 'node:assert/strict';
import { test } from 'node:test';
import { workspaceCompute, workspaceProfileSha256 } from './workspace-compute.mjs';

const id = number => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const scope = { organization: id(1), project: 'project', application: 'app', environment: 'preview' };
const create = { scope, operationId: id(2), workspaceId: id(3), action: 'create', expectedVersion: 0 };
const profile = { accountId: '123456789012', region: 'us-east-2', availabilityZone: 'us-east-2b',
  subnetId: 'subnet-0123456789abcdef0', launchTemplateId: 'lt-0123456789abcdef0', launchTemplateVersion: '7',
  templateSourceSha256: '05176cd5ef374c46e49c447dc4f730b4f3143c5cf6078200dd810d4abe76924e' };
const plan = { carrierId: id(4), incarnation: id(5), profileSha256: workspaceProfileSha256(profile),
  resourceUntil: '2026-12-15T17:30:00+00:00' };
const cutoff = '2026-12-15T17:29:59.444559+00:00';
const mark = { workId: id(6), workVersion: '9007199254740993', workAttempt: 1 };
const instanceId = 'i-0123456789abcdef0';
const key = { scope, operationId: create.operationId };
const checkpoint = { scope, workspaceId: create.workspaceId, incarnation: plan.incarnation, receiptId: id(7),
  objectVersion: 'opaque-version', sha256: 'a'.repeat(64), bytes: 262144 };
const start = Date.parse('2026-12-15T17:00:00Z');

function fixture(overrides = {}) {
  const effects = { launched: [], descriptors: [], terminations: [], settled: [], expiry: [] };
  let saved;
  let current = start;
  let authorized = true;
  let runtime = { state: 'running', receiptId: id(8), instanceId, observedAt: new Date(start).toISOString(), checkpoint };
  const claimed = async intent => {
    if (!authorized) return null;
    if (saved) return { state: 'found', intent: saved.intent, work: { ...saved.mark, status: 'accepted' } };
    saved = { intent, mark, plan };
    return { state: 'fresh', intent, work: { ...mark, status: 'accepted' }, plan, cutoff };
  };
  const api = workspaceCompute({ now: () => current, claimCommitted: claimed, resolveProfile: async () => profile,
    authorizeEffect: async () => authorized,
    readPriorCheckpoint: async () => ({ ...checkpoint, incarnation: id(10), releasedVersion: 2, cleanupReceiptId: id(11) }),
    writeLaunchDescriptor: async command => {
      effects.descriptors.push(command);
      return { state: 'committed', sha256: command.sha256, objectVersion: 'command-v1' };
    },
    sendLaunch: async command => { effects.launched.push(command); return { state: 'accepted' }; },
    sendTermination: async command => { effects.terminations.push(command); return { state: 'accepted' }; },
    readAuthorizedReservation: async () => authorized ? saved : null,
    readExpiredReservation: async () => saved,
    observeRuntime: async binding => runtime && { ...binding, ...runtime },
    endExpiredIncarnation: async command => {
      if (!effects.expiry.length) effects.expiry.push(command);
      return { state: effects.expiry.length ? 'in-progress' : 'accepted' };
    },
    settleOriginalWork: async ({ binding, evidence }) => {
      if (!effects.settled.length) effects.settled.push(evidence);
      return { ...binding, cleanupReceiptId: evidence.cleanupReceiptId, usageReceiptId: evidence.usage.receiptId };
    }, ...overrides });
  return { ...api, effects, claimed, get saved() { return saved; },
    setRuntime: value => { runtime = value; }, setNow: value => { current = value; }, revoke: () => { authorized = false; } };
}

test('canonical fresh commit sends exactly once across concurrent replay', async () => {
  const f = fixture();
  const results = await Promise.all([f.submitWorkspaceOperation(create), f.submitWorkspaceOperation({ ...create })]);
  assert.deepEqual(results.map(result => result.state), ['found', 'found']);
  assert.equal(f.effects.launched.length, 1);
  assert.equal(f.effects.descriptors.length, 1);
  const [command] = f.effects.launched;
  assert.equal(command.binding.mark.workVersion, '9007199254740993');
  assert.match(command.clientToken, /^[a-f0-9]{64}$/);
  assert.equal(command.deadline, '2026-12-15T17:29:59.444Z');
  assert.deepEqual([command.minCount, command.maxCount, command.profile.launchTemplateVersion], [1, 1, '7']);
  assert.equal(f.effects.descriptors[0].ifNoneMatch, '*');
  assert.equal(results.some(result => 'clientToken' in result || 'plan' in result), false);
});

test('a lost claim acknowledgment leaves the committed operation observable without launching', async () => {
  let first = true;
  const f = fixture({ claimCommitted: async intent => {
    const saved = await f.claimed(intent);
    if (first) { first = false; throw Error('lost commit acknowledgment'); }
    return saved;
  } });
  assert.equal((await f.submitWorkspaceOperation(create)).state, 'unverified');
  assert.equal((await f.submitWorkspaceOperation(create)).state, 'found');
  assert.equal(f.effects.descriptors.length, 0);
});

test('unknown provider outcome never sends again for that operation', async () => {
  const f = fixture({ sendLaunch: async value => { f.effects.launched.push(value); throw Error('unknown provider effect'); } });
  assert.equal((await f.submitWorkspaceOperation(create)).state, 'unverified');
  assert.equal((await f.submitWorkspaceOperation(create)).state, 'found');
  assert.equal(f.effects.launched.length, 1);
});

test('scope, action, exact mark, reservation hash and descriptor drift fail closed', async t => {
  await t.test('rejects customer payload extension and unsupported action', async () => {
    const f = fixture();
    for (const input of [{ ...create, carrier: 'user-supplied' }, { ...create, action: 'stop' },
      { ...create, scope: { ...scope, environment: 'allowed\n' } }]) {
      assert.equal((await f.submitWorkspaceOperation(input)).state, 'unverified');
    }
    assert.equal(f.saved, undefined);
  });
  await t.test('rejects an unbound fresh reply', async () => {
    const f = fixture({ claimCommitted: async intent => ({ ...await f.claimed(intent), intent: { ...intent, operationId: id(9) } }) });
    assert.equal((await f.submitWorkspaceOperation(create)).state, 'unverified');
    assert.equal(f.effects.descriptors.length, 0);
  });
  await t.test('rejects provider placement drift', async () => {
    const f = fixture({ resolveProfile: async () => ({ ...profile, availabilityZone: 'us-east-2c' }) });
    assert.equal((await f.submitWorkspaceOperation(create)).state, 'unverified');
    assert.equal(f.effects.descriptors.length, 0);
  });
  await t.test('rejects unverified descriptor commit', async () => {
    const f = fixture({ writeLaunchDescriptor: async () => ({ state: 'committed', sha256: '0'.repeat(64), objectVersion: 'v1' }) });
    assert.equal((await f.submitWorkspaceOperation(create)).state, 'unverified');
    assert.equal(f.effects.launched.length, 0);
  });
});

test('cutoff is checked again after command receipt and is passed to effect-time authority', async () => {
  const f = fixture({ writeLaunchDescriptor: async command => {
    f.setNow(Date.parse(command.deadline));
    return { state: 'committed', sha256: command.sha256, objectVersion: 'v1' };
  } });
  assert.equal((await f.submitWorkspaceOperation(create)).state, 'unverified');
  assert.equal(f.effects.launched.length, 0);
});

test('withdrawal after descriptor commit stops launch without reopening the right', async () => {
  const f = fixture({ writeLaunchDescriptor: async command => {
    f.revoke();
    return { state: 'committed', sha256: command.sha256, objectVersion: 'v1' };
  } });
  assert.equal((await f.submitWorkspaceOperation(create)).state, 'unverified');
  assert.equal(f.effects.launched.length, 0);
});

test('resume requires the released version and immutable checkpoint of a different incarnation', async () => {
  const f = fixture();
  const resume = { ...create, operationId: id(12), action: 'resume', expectedVersion: 2 };
  assert.equal((await f.submitWorkspaceOperation(resume)).state, 'found');
  const restore = f.effects.descriptors[0].descriptor.restore;
  assert.deepEqual(restore, { receiptId: checkpoint.receiptId, incarnation: id(10),
    objectVersion: checkpoint.objectVersion, sha256: checkpoint.sha256, bytes: 262144 });
  const invalid = fixture({ readPriorCheckpoint: async () => ({ ...checkpoint, releasedVersion: 2, cleanupReceiptId: id(11) }) });
  assert.equal((await invalid.submitWorkspaceOperation(resume)).state, 'unverified');
  assert.equal(invalid.effects.descriptors.length, 0);
});

test('reopening is authorized and read-only with the retained checkpoint within the lease', async () => {
  const f = fixture();
  await f.submitWorkspaceOperation(create);
  assert.deepEqual(await f.readWorkspace(key), { state: 'running', checkpoint: { receiptId: checkpoint.receiptId,
    incarnation: plan.incarnation, objectVersion: checkpoint.objectVersion, sha256: checkpoint.sha256, bytes: 262144 } });
  assert.equal(f.effects.launched.length, 1);
  assert.equal(f.effects.settled.length, 0);
  f.revoke();
  assert.deepEqual(await f.readWorkspace(key), { state: 'unverified' });
});

test('expiry with no authenticated runtime holds the reservation without launching or ending anything', async () => {
  const f = fixture();
  await f.submitWorkspaceOperation(create);
  f.setNow(Date.parse(plan.resourceUntil));
  assert.deepEqual(await f.readWorkspace(key), { state: 'expiry-reconciliation-required', checkpoint: null });
  f.setRuntime(null);
  assert.deepEqual(await f.reconcileWorkspace(key, { expiry: true }), { state: 'unverified' });
  assert.equal(f.effects.expiry.length, 0);
  assert.equal(f.effects.launched.length, 1);
});

test('protected expiry sends cleanup for the exact observed instance after customer withdrawal', async () => {
  const f = fixture();
  await f.submitWorkspaceOperation(create);
  f.revoke();
  assert.equal((await f.reconcileWorkspace(key, { expiry: true })).state, 'unverified');
  f.setNow(Date.parse(plan.resourceUntil));
  assert.equal((await f.reconcileWorkspace(key, { expiry: true })).state, 'awaiting-cleanup');
  assert.equal((await f.reconcileWorkspace(key, { expiry: true })).state, 'awaiting-cleanup');
  assert.equal(f.effects.expiry.length, 1);
  assert.equal(f.effects.expiry[0].instanceId, instanceId);
  assert.equal(f.effects.launched.length, 1);
});

test('verified termination, cleanup and same-attempt consumption settle the original Work once', async () => {
  const f = fixture();
  const terminate = { ...create, action: 'terminate', expectedVersion: 1 };
  await f.submitWorkspaceOperation(terminate);
  assert.equal(f.effects.terminations.length, 1);
  assert.equal(f.effects.descriptors.length, 0);
  const terminated = { state: 'terminated', receiptId: id(13), instanceId, observedAt: new Date(start).toISOString(),
    cleanup: { receiptId: id(14), rootVolumeDeleted: true, networkInterfaceDeleted: true } };
  const usage = { ...f.saved, receiptId: id(15), instanceId, observationReceiptId: id(13), runtimeMilliseconds: 173000 };
  f.setRuntime({ ...terminated, usage: { ...usage, mark: { ...mark, workId: id(20) } } });
  assert.equal((await f.reconcileWorkspace(key)).state, 'unverified');
  f.setRuntime({ ...terminated, usage: { ...usage, observationReceiptId: id(17) } });
  assert.equal((await f.reconcileWorkspace(key)).state, 'unverified');
  f.setRuntime({ ...terminated, usage, cleanup: { ...terminated.cleanup, rootVolumeDeleted: false } });
  assert.equal((await f.reconcileWorkspace(key)).state, 'unverified');
  f.setRuntime({ ...terminated, usage });
  assert.equal((await f.readWorkspace(key)).state, 'termination-observed');
  assert.equal(f.effects.settled.length, 0);
  assert.equal((await f.reconcileWorkspace(key)).state, 'settled');
  assert.equal((await f.reconcileWorkspace(key)).state, 'settled');
  assert.equal(f.effects.settled.length, 1);
});

test('original recovery Work and runtime ports withhold a different mark and all withdrawn reads', async () => {
  const f = fixture();
  await f.submitWorkspaceOperation(create);
  const read = f.recoveryPorts;
  assert.deepEqual(await read.readAuthorizedWork(key), { ...key, ...mark });
  assert.deepEqual(await read.readRuntime({ ...key, work: mark }), { ...key, ...mark, state: 'running', cleanup: { state: 'unverified' } });
  assert.equal(await read.readRuntime({ ...key, work: { ...mark, workId: id(18) } }), null);
  f.revoke();
  assert.equal(await read.readAuthorizedWork(key), null);
  assert.equal(await read.readRuntime({ ...key, work: mark }), null);
});

test('recovery projects verified cleanup and retained consumption independently', async () => {
  let recorded = null;
  const f = fixture({ readRecordedUsage: async () => recorded,
    readRuntimeObservation: async () => ({ ...f.saved, ...terminated, usage: measured }) });
  await f.submitWorkspaceOperation(create);
  const read = f.recoveryPorts;
  const query = { ...key, work: mark };
  const terminated = { state: 'terminated', receiptId: id(19), instanceId, observedAt: new Date(start).toISOString(),
    cleanup: { receiptId: id(20), rootVolumeDeleted: true, networkInterfaceDeleted: true } };
  f.setRuntime(terminated);
  assert.deepEqual((await read.readRuntime(query)).cleanup, { state: 'verified', receiptId: id(20) });
  assert.equal(await read.readUsage(query), null);
  const measured = { ...f.saved, receiptId: id(21), instanceId, runtimeMilliseconds: 173000, observationReceiptId: id(19) };
  recorded = measured;
  assert.deepEqual(await read.readUsage(query), { ...key, ...mark, receiptId: id(21), runtimeMilliseconds: 173000 });
  recorded = { ...recorded, plan: { ...plan, incarnation: id(22) } };
  assert.equal(await read.readUsage(query), null);
  assert.equal(f.effects.settled.length, 0);
  assert.equal(f.effects.launched.length, 1);
});

test('recovery rejects plausible usage references to a different instance or observation', async () => {
  let recorded;
  const f = fixture({ readRecordedUsage: async () => recorded, readRuntimeObservation: async (binding, receiptId) => {
    assert.equal(receiptId, recorded.observationReceiptId);
    return { ...binding, state: 'terminated', receiptId: id(19), instanceId, observedAt: new Date(start).toISOString(), usage: valid };
  } });
  await f.submitWorkspaceOperation(create);
  const query = { ...key, work: mark };
  const valid = { ...f.saved, receiptId: id(21), instanceId, runtimeMilliseconds: 1000, observationReceiptId: id(19) };
  for (const skew of [{ instanceId: 'i-1123456789abcdef0' }, { observationReceiptId: id(20) }]) {
    recorded = { ...valid, ...skew };
    assert.equal(await f.recoveryPorts.readUsage(query), null);
  }
  recorded = valid;
  assert.equal((await f.recoveryPorts.readUsage(query)).receiptId, valid.receiptId);
});

test('usage-only recovery requires the authenticated terminal observation and its exact usage receipt and amount', async () => {
  let recorded;
  let observed;
  const f = fixture({ readRecordedUsage: async () => recorded, readRuntimeObservation: async () => observed });
  await f.submitWorkspaceOperation(create);
  const query = { ...key, work: mark };
  const measured = { ...f.saved, receiptId: id(21), instanceId, runtimeMilliseconds: 59000, observationReceiptId: id(19) };
  const terminal = { ...f.saved, state: 'terminated', receiptId: id(19), instanceId,
    observedAt: new Date(start).toISOString(), usage: measured };

  recorded = measured;
  for (const invalid of [{ ...terminal, state: 'running' }, { ...terminal, usage: undefined }]) {
    observed = invalid;
    assert.equal(await f.recoveryPorts.readUsage(query), null);
  }

  observed = terminal;
  for (const skew of [{ runtimeMilliseconds: 59001 }, { receiptId: id(22) }]) {
    recorded = { ...measured, ...skew };
    assert.equal(await f.recoveryPorts.readUsage(query), null);
  }

  recorded = measured;
  f.setRuntime(terminal);
  assert.deepEqual(await f.recoveryPorts.readUsage(query), { ...key, ...mark, receiptId: id(21), runtimeMilliseconds: 59000 });
  assert.deepEqual((await f.recoveryPorts.readRuntime(query)).cleanup, { state: 'unverified' });
  assert.equal((await f.reconcileWorkspace(key)).state, 'unverified');
  assert.equal(f.effects.settled.length, 0);
  assert.equal(f.effects.expiry.length, 0);
});

test('composed recovery distinguishes physical running from a lease at and after expiry', async () => {
  const f = fixture();
  await f.submitWorkspaceOperation(create);
  const recover = f.withRecoveryLease(async input => ({ operationId: input.operationId, work: mark, runtime: 'running' }));
  const before = await recover(key);
  assert.equal(before.runtime, 'running');
  assert.deepEqual(before.lease, { state: 'active', resourceUntil: '2026-12-15T17:30:00.000Z' });
  f.setNow(Date.parse(plan.resourceUntil));
  const expired = await recover(key);
  assert.equal(expired.runtime, 'running');
  assert.equal(expired.lease.state, 'expired');
  const withdraw = f.withRecoveryLease(async () => { f.revoke(); return expired; });
  assert.equal(await withdraw(key), null);
  assert.equal(f.effects.launched.length, 1);
  assert.equal(f.effects.expiry.length, 0);
});
