import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createFreeWebsiteWork } from './free-website-work.mjs';

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const clock = Date.parse('2026-12-16T19:00:00.000Z');
const iso = offset => new Date(clock + offset).toISOString();
const scope = { organization: id(1), project: 'neutral-project', application: 'website', environment: 'production' };
const pointer = { scope, operationId: id(2), workId: id(3) };
const actor = id(4);
const bindingId = id(5);
const reservation = { state: 'covered', offer: 'free-v1', actor, scope, bindingId, operationId: pointer.operationId,
  reservationId: id(6), billingAccount: id(7), planRevision: id(8), ledgerEvidenceSha256: 'd'.repeat(64), validUntil: iso(1000),
  periodId: 'original-period-1', catalogRevision: '2026-12-16.3', periodStartsAt: iso(-5000), periodEndsAt: iso(10000) };
const source = { installationId: '12', repositoryId: '34', workflowId: '56', runId: '78', runAttempt: '2',
  ref: 'refs/heads/main', commit: 'e'.repeat(40) };
const work = { ...pointer, state: 'committed', actor, bindingId, workVersion: '9007199254740993', attempt: 1,
  admissionReceiptId: id(9), cutoffAt: iso(5000), source, artifact: { id: '90', sha256: 'a'.repeat(64) }, reservation };
const signedArtifact = { ...work.artifact, state: 'verified', inventorySha256: 'b'.repeat(64) };
const build = { ...work, state: 'succeeded', receiptId: id(10), completedAt: iso(-2000), signedArtifact };
const target = { ...work, releaseId: id(12), registeredHostname: 'eligible-site.example' };
const observation = { contract: 'paige.cloud.production-website-https-observation.v1', receiptId: id(11),
  observedAt: iso(-900), releaseId: target.releaseId, workId: work.workId, buildReceiptId: build.receiptId,
  artifactId: signedArtifact.id, artifactSha256: signedArtifact.sha256, observedInventorySha256: signedArtifact.inventorySha256 };
const serving = { ...work, state: 'verified-serving', receiptId: observation.receiptId, recordedAt: iso(-800),
  releaseId: target.releaseId, servingRevision: signedArtifact.inventorySha256, liveUrl: 'https://eligible-site.example/', observation };
const settlement = { ...work, state: 'settled', receiptId: id(13), observationReceiptId: serving.receiptId,
  releaseId: serving.releaseId, quantity: 1, recordedAt: iso(-100) };

function fixture(overrides = {}) {
  let now = clock;
  let allowed = true;
  let taken = false;
  let existingWake = false;
  let row = { admission: work, build, target, publication: serving, settlement };
  const calls = { claim: 0, wake: 0, observe: 0, reads: 0 };
  const adapter = createFreeWebsiteWork({ clock: () => now, readCommittedAdmission: async () => work,
    claimOriginalDispatch: async binding => {
      calls.claim++;
      if (taken) return { ...binding, state: 'observe-only' };
      taken = true;
      return { ...binding, state: 'fresh', dispatchReceiptId: id(14) };
    },
    wakeOriginalWork: async (target, fence) => {
      assert.deepEqual(target, pointer);
      assert.equal(fence.binding.admissionReceiptId, work.admissionReceiptId);
      assert.equal(fence.cutoffAt, reservation.validUntil);
      assert.equal(fence.binding.reservation.periodId, reservation.periodId);
      assert.equal(fence.binding.reservation.catalogRevision, reservation.catalogRevision);
      calls.wake++;
      existingWake = true;
      return true;
    },
    readOriginalWake: async () => { calls.observe++; return existingWake; },
    authorizeRecovery: async () => allowed,
    readOriginalOutcome: async () => { calls.reads++; return row; }, ...overrides });
  return { ...adapter, calls, moveClock: offset => { now = clock + offset; }, replace: value => { row = value; },
    revoke: () => { allowed = false; } };
}

test('exact original committed Work and covered cutoff allow one dispatch across transport redelivery', async () => {
  const f = fixture();
  assert.equal(await f.wakeProductionWork(pointer), true);
  assert.equal(await f.wakeProductionWork(pointer), true);
  assert.deepEqual(f.calls, { claim: 2, wake: 1, observe: 1, reads: 0 });
});

test('missing admission receipt and foreign reservation scope cannot claim Work', async () => {
  for (const drift of [{ admissionReceiptId: null }, { reservation: { ...reservation, scope: { ...scope, application: 'other' } } },
    { reservation: { ...reservation, operationId: id(40) } }]) {
    const f = fixture({ readCommittedAdmission: async () => ({ ...work, ...drift }) });
    assert.equal(await f.wakeProductionWork(pointer), false);
    assert.equal(f.calls.claim, 0);
    assert.equal(f.calls.wake, 0);
  }
});

test('a different source, artifact, Work attempt or reservation receipt cannot consume a fresh wake', async () => {
  for (const drift of [{ source: { ...source, commit: 'f'.repeat(40) } }, { artifact: { ...work.artifact, id: '91' } },
    { attempt: 2 }, { reservation: { ...reservation, reservationId: id(40) } }]) {
    const f = fixture({ claimOriginalDispatch: async binding => ({ ...binding, ...drift, state: 'fresh', dispatchReceiptId: id(14) }) });
    assert.equal(await f.wakeProductionWork(pointer), false);
    assert.equal(f.calls.wake, 0);
  }
});

test('a late committed claim acknowledgment never causes dispatch or releases the hold', async () => {
  const f = fixture({ claimOriginalDispatch: async binding => {
    f.moveClock(1000);
    return { ...binding, state: 'fresh', dispatchReceiptId: id(14) };
  } });
  assert.equal(await f.wakeProductionWork(pointer), false);
  assert.equal(f.calls.wake, 0);
  f.replace({ admission: work, build });
  assert.deepEqual((await f.readProductionRecovery(pointer)).coverage, { state: 'held-for-reconciliation' });
});

test('uncertain incumbent wake reads the same operation and redelivery makes no second send', async () => {
  const f = fixture({ wakeOriginalWork: async () => { f.calls.wake++; throw Error('acknowledgment lost'); },
    readOriginalWake: async binding => { assert.equal(binding.workId, pointer.workId); f.calls.observe++; return false; } });
  assert.equal(await f.wakeProductionWork(pointer), false);
  assert.equal(await f.wakeProductionWork(pointer), false);
  assert.equal(f.calls.wake, 1);
  assert.equal(f.calls.observe, 2);
});

test('an expired admission can read the existing wake but cannot acquire a new right', async () => {
  const f = fixture();
  await f.wakeProductionWork(pointer);
  f.moveClock(1000);
  assert.equal(await f.wakeProductionWork(pointer), true);
  assert.equal(f.calls.claim, 1);
  assert.equal(f.calls.wake, 1);
});

test('fresh dispatch requires a started protected period and ends at its exclusive upper bound', async () => {
  const future = fixture({ readCommittedAdmission: async () => ({ ...work, reservation: { ...reservation, periodStartsAt: iso(1) } }) });
  assert.equal(await future.wakeProductionWork(pointer), false);
  assert.equal(future.calls.claim, 0);

  const beforeEnd = fixture({ readCommittedAdmission: async () => ({ ...work, reservation: { ...reservation, periodEndsAt: iso(50) } }),
    wakeOriginalWork: async (_target, fence) => { assert.equal(fence.cutoffAt, iso(50)); beforeEnd.calls.wake++; return true; } });
  beforeEnd.moveClock(49);
  assert.equal(await beforeEnd.wakeProductionWork(pointer), true);
  beforeEnd.moveClock(50);
  assert.equal(await beforeEnd.wakeProductionWork(pointer), false);
  assert.equal(beforeEnd.calls.claim, 1);
  assert.equal(beforeEnd.calls.wake, 1);
});

test('same-date substituted periods, revised catalog terms or a closed hold cannot acquire a fresh wake', async () => {
  for (const drift of [{ periodId: 'different-period' }, { catalogRevision: '2026-12-16.4' },
    { periodStartsAt: iso(-4000) }, { periodEndsAt: iso(11000) }, { state: 'settled' }, { periodId: undefined }]) {
    const f = fixture({ claimOriginalDispatch: async binding => ({ ...binding, state: 'fresh', dispatchReceiptId: id(14),
      reservation: { ...binding.reservation, ...drift } }) });
    assert.equal(await f.wakeProductionWork(pointer), false);
    assert.equal(f.calls.wake, 0);
  }
});

test('legacy receipt without period bounds remains usable only for historical readback', async () => {
  const { periodStartsAt, periodEndsAt, ...oldReservation } = reservation;
  const historical = { ...work, reservation: oldReservation };
  const f = fixture({ readCommittedAdmission: async () => historical, readOriginalWake: async observed => {
    assert.equal(observed.reservation.periodId, oldReservation.periodId);
    assert.equal(observed.reservation.catalogRevision, oldReservation.catalogRevision);
    f.calls.observe++;
    return true;
  } });
  assert.equal(await f.wakeProductionWork(pointer), true);
  assert.equal(f.calls.claim, 0);
  assert.equal(f.calls.wake, 0);
  assert.equal(f.calls.observe, 1);
  f.replace({ admission: historical, build, target, publication: serving, settlement });
  assert.equal((await f.readProductionRecovery(pointer)).coverage.state, 'settled');
});

test('build success and a stray settlement do not establish serving or release the original hold', async () => {
  const f = fixture();
  const foreign = { ...serving, workId: id(54) };
  f.replace({ admission: work, build, target, publication: foreign, settlement });
  const state = await f.readProductionRecovery(pointer);
  assert.equal(state.build.state, 'succeeded');
  assert.equal(state.publication.state, 'publication-unconfirmed');
  assert.equal(state.coverage.state, 'held-for-reconciliation');
  assert.equal(f.calls.wake, 0);
});

test('verified serving can retain a hold pending the exact settlement receipt', async () => {
  const f = fixture();
  f.replace({ admission: work, build, target, publication: serving, settlement: { ...settlement, observationReceiptId: id(55) } });
  const state = await f.readProductionRecovery(pointer);
  assert.equal(state.publication.state, 'serving');
  assert.equal(state.coverage.state, 'held-for-reconciliation');
  assert.equal(state.source.commit, source.commit);
});

test('the authorized customer sees the original build, live release, and coverage receipts without effect', async () => {
  const f = fixture();
  const state = await f.readProductionRecovery(pointer);
  assert.equal(state.build.receiptId, build.receiptId);
  assert.equal(state.publication.releaseId, serving.releaseId);
  assert.equal(state.publication.observation.observedAt, iso(-900));
  assert.equal(state.publication.recordedAt, iso(-800));
  assert.equal(state.coverage.receiptId, settlement.receiptId);
  assert.equal(state.admissionReceiptId, work.admissionReceiptId);
  assert.equal(state.workAttempt, work.attempt);
  assert.equal(Object.hasOwn(state, 'billingAccount'), false);
  assert.deepEqual(f.calls, { claim: 0, wake: 0, observe: 0, reads: 1 });
});

test('settlement needs independently confirmed no publication when a build failed', async () => {
  const f = fixture();
  const failure = { ...build, state: 'failed' };
  f.replace({ admission: work, build: failure });
  assert.equal((await f.readProductionRecovery(pointer)).coverage.state, 'held-for-reconciliation');
  f.replace({ admission: work, build: failure, publication: { ...serving, state: 'not-published' },
    settlement: { ...settlement, releaseId: undefined, quantity: 0 } });
  const state = await f.readProductionRecovery(pointer);
  assert.equal(state.build.state, 'failed');
  assert.equal(state.publication.state, 'not-published');
  assert.equal(state.coverage.state, 'settled');
});

test('customer withdrawal at final disclosure hides the entire receipt chain', async () => {
  const f = fixture({ readOriginalOutcome: async () => { f.revoke(); return { admission: work, build, target, publication: serving, settlement }; } });
  assert.equal(await f.readProductionRecovery(pointer), null);
});

test('failed, absent or substitute build evidence cannot expose a serving release or settlement', async () => {
  const f = fixture();
  for (const selectedBuild of [null, { ...build, state: 'failed' }, { ...build, receiptId: id(41) },
    { ...build, signedArtifact: { ...signedArtifact, sha256: 'f'.repeat(64) } }]) {
    f.replace({ admission: work, build: selectedBuild, target, publication: serving, settlement });
    const result = await f.readProductionRecovery(pointer);
    assert.equal(result.publication.state, 'publication-unconfirmed');
    assert.equal(result.coverage.state, 'held-for-reconciliation');
  }
});

test('serving requires the registered host and the observer to match the signed inventory', async () => {
  const f = fixture();
  for (const publication of [{ ...serving, liveUrl: 'https://foreign.example/' },
    { ...serving, servingRevision: 'f'.repeat(64) },
    { ...serving, observation: { ...observation, observedInventorySha256: undefined } },
    { ...serving, observation: { ...observation, observedInventorySha256: 'f'.repeat(64) } }]) {
    f.replace({ admission: work, build, target, publication, settlement });
    const result = await f.readProductionRecovery(pointer);
    assert.equal(result.publication.state, 'publication-unconfirmed');
    assert.equal(result.coverage.state, 'held-for-reconciliation');
  }
  f.replace({ admission: work, build, target: { ...target, releaseId: id(41) }, publication: serving, settlement });
  assert.equal((await f.readProductionRecovery(pointer)).publication.state, 'publication-unconfirmed');
});

test('legacy or impossible observation time does not replace authenticated HTTPS time', async () => {
  const f = fixture();
  for (const changed of [undefined, { ...observation, contract: undefined },
    { ...observation, observedAt: iso(-3000) }, { ...observation, observedAt: iso(-750) },
    { ...observation, receiptId: id(42) }]) {
    f.replace({ admission: work, build, target, publication: { ...serving, observation: changed, observedAt: iso(-900) }, settlement });
    const result = await f.readProductionRecovery(pointer);
    assert.deepEqual(result.publication, { state: 'publication-unconfirmed', recordedAt: iso(-800) });
    assert.equal(result.coverage.state, 'held-for-reconciliation');
  }
});

test('replayed or mismatched deployment quantity cannot claim coverage settlement', async () => {
  const f = fixture();
  for (const drift of [{ quantity: 2 }, { releaseId: id(42) }, { recordedAt: iso(-2500) }, { recordedAt: iso(-850) }]) {
    f.replace({ admission: work, build, target, publication: serving, settlement: { ...settlement, ...drift } });
    const result = await f.readProductionRecovery(pointer);
    assert.equal(result.publication.state, 'serving');
    assert.equal(result.coverage.state, 'held-for-reconciliation');
  }
});

const operationsSource = process.env.PAIGE_OPERATIONS_DEPLOYMENT_SOURCE;
test('exact Operations and Work agree on positive serving and withhold both after evidence drift',
  { skip: !operationsSource }, async () => {
    const bytes = await readFile(operationsSource);
    assert.equal(createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'),
      'b8ab385cdfbb1e076745a0cc172c195fb0caac5a');
    const { projectCommercialDeployment } = await import(pathToFileURL(operationsSource).href);
    const selection = { actor, billingAccount: reservation.billingAccount, operationId: pointer.operationId, scope, commit: source.commit };
    const attempt = { ...selection, workId: work.workId, workVersion: work.workVersion,
      attempt: work.attempt, buildId: source.runId, buildAttempt: Number(source.runAttempt) };
    const operationsWork = { ...attempt, action: 'publish', releaseId: target.releaseId, registeredHostname: target.registeredHostname };
    for (const [chosenBuild, publication, expected] of [
      [build, serving, true],
      [null, serving, false],
      [{ ...build, state: 'failed' }, serving, false],
      [build, { ...serving, liveUrl: 'https://foreign.example/' }, false],
      [build, { ...serving, servingRevision: 'f'.repeat(64) }, false],
      [build, { ...serving, observation: { ...observation, observedInventorySha256: 'f'.repeat(64) } }, false]
    ]) {
      const f = fixture();
      f.replace({ admission: work, build: chosenBuild, target, publication, settlement });
      const result = await f.readProductionRecovery(pointer);
      const operations = projectCommercialDeployment(selection, { ...selection, state: 'verified', validUntil: iso(5000),
        work: operationsWork,
        build: chosenBuild && { ...attempt, state: chosenBuild.state, completedAt: chosenBuild.completedAt,
          signedArtifact: { ...attempt, ...signedArtifact } },
        serving: { ...attempt, ...publication.observation, state: publication.state, liveUrl: publication.liveUrl,
          servingRevision: publication.servingRevision },
        deploymentSettlements: [{ ...attempt, state: 'settled', releaseId: settlement.releaseId,
          observationReceiptId: settlement.observationReceiptId, settlementId: settlement.receiptId, quantity: settlement.quantity }]
      }, clock);
      assert.equal(Boolean(operations.serving), expected);
      assert.equal(operations.deploymentUsage.state, expected ? 'measured' : 'unverified');
      assert.equal(result.publication.state === 'serving', expected);
      assert.equal(result.coverage.state === 'settled', expected);
    }
  });

const accountsSource = process.env.PAIGE_FREE_ACCOUNTS_SOURCE;
test('exact #157 account-wide reservation and Work preserve one hold when the acknowledgment expires',
  { skip: !accountsSource }, async () => {
    const bytes = await readFile(accountsSource);
    assert.equal(createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'),
      'a2fb4c1e077f71d52d77dea0e6e026ac08ae90ee');
    const { createFreeHostingReservation } = await import(pathToFileURL(accountsSource).href);
    const sessionRef = id(30);
    const amounts = { buildSeconds: 50, releases: 1, transferBytes: 0, storageBytes: 100 };
    let now = clock;
    let hold;
    let writes = 0;
    const reserve = createFreeHostingReservation(async (request, apply) => apply({ authority: { ...request,
      state: 'eligible', offer: 'free-v1', billingAccount: reservation.billingAccount, planRevision: reservation.planRevision,
      cutoffAt: reservation.validUntil }, ledger: { billingAccount: reservation.billingAccount, site: null,
      periodStartsAt: iso(-5000), periodEndsAt: iso(10000), encumbered: { buildSeconds: 0, releases: 0, transferBytes: 0, storageBytes: 0 } },
      estimate: amounts, existing: hold ?? null,
      persist: async binding => { writes++; hold = { ...binding, state: 'covered', reservationId: reservation.reservationId }; return hold; }
    }), () => now);
    const request = { actor, scope, sessionRef, bindingId, operationId: pointer.operationId };
    const accepted = await reserve(request);
    assert.equal(accepted.state, 'covered');
    const readCommittedAdmission = async () => ({ ...work, reservation: { ...reservation, ...hold } });
    const dispatched = fixture({ readCommittedAdmission });
    assert.equal(await dispatched.wakeProductionWork(pointer), true);
    assert.equal(dispatched.calls.wake, 1);

    now += 1000;
    assert.equal((await reserve(request)).state, 'unavailable');
    dispatched.moveClock(1000);
    assert.equal(await dispatched.wakeProductionWork(pointer), true);
    assert.equal(dispatched.calls.wake, 1);

    const unstarted = fixture({ readCommittedAdmission });
    unstarted.moveClock(1000);
    assert.equal(await unstarted.wakeProductionWork(pointer), false);
    assert.equal(unstarted.calls.claim, 0);
    assert.equal(writes, 1);
  });

const accountsAdmission = process.env.PAIGE_FREE_COMMITTED_ADMISSION_SOURCE;
test('exact #162 projection retains history and needs the original interval for a fresh claim',
  { skip: !accountsAdmission }, async () => {
    const bytes = await readFile(accountsAdmission);
    assert.equal(createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'),
      'c0304269947694234f0cec05f79631bfccbae214');
    const { projectCommittedFreeWebsiteAdmission } = await import(pathToFileURL(accountsAdmission).href);
    const payer = { ...reservation, billingAccountId: reservation.billingAccount };
    const projected = projectCommittedFreeWebsiteAdmission({ admission: { ...payer, ...work }, hold: payer }, pointer);
    assert.equal(projected.reservation.periodId, reservation.periodId);
    assert.equal(projected.reservation.catalogRevision, reservation.catalogRevision);
    assert.equal(projected.reservation.periodStartsAt, undefined);
    const unchanged = fixture({ readCommittedAdmission: async () => projected, readOriginalWake: async () => true });
    assert.equal(await unchanged.wakeProductionWork(pointer), true);
    assert.equal(unchanged.calls.claim, 0);
    assert.equal(unchanged.calls.wake, 0);

    // The original locked record supplies the interval. Dates never come from
    // the event or from the customer projection.
    const full = { ...projected, reservation: { ...projected.reservation,
      periodStartsAt: payer.periodStartsAt, periodEndsAt: payer.periodEndsAt } };
    const joined = fixture({ readCommittedAdmission: async () => full });
    assert.equal(await joined.wakeProductionWork(pointer), true);
    assert.equal(joined.calls.claim, 1);
    assert.equal(joined.calls.wake, 1);
  });
