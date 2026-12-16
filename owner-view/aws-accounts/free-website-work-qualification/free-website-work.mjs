const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const positive = /^[1-9][0-9]{0,18}$/;
const githubId = /^[1-9][0-9]{0,15}$/;
const sha256 = /^[a-f0-9]{64}$/;
const commitId = /^[a-f0-9]{40}$/;
const scopeKeys = ['organization', 'project', 'application', 'environment'];
const sourceKeys = ['installationId', 'repositoryId', 'ref', 'commit', 'workflowId', 'runId', 'runAttempt'];
const workKeys = ['operationId', 'workId', 'workVersion', 'attempt', 'admissionReceiptId'];
const reservationKeys = ['reservationId', 'billingAccount', 'planRevision', 'ledgerEvidenceSha256'];

function matches(value, pattern) {
  return typeof value === 'string' && pattern.exec(value)?.[0] === value;
}

function fields(value, keys) {
  return Object.freeze(Object.fromEntries(keys.map(key => [key, value[key]])));
}

function same(value, expected, keys) {
  return value != null && keys.every(key => Object.hasOwn(value, key) && value[key] === expected[key]);
}

function instant(value) {
  const time = typeof value === 'string' && value.length === 24 ? Date.parse(value) : NaN;
  return Number.isFinite(time) && new Date(time).toISOString() === value ? time : NaN;
}

function pointer(value) {
  const { scope, operationId, workId } = value ?? {};
  if (!matches(operationId, uuid) || !matches(workId, uuid) || !matches(scope?.organization, uuid) ||
      !matches(scope.project, slug) || !matches(scope.application, slug) || scope.environment !== 'production') return null;
  return Object.freeze({ scope: fields(scope, scopeKeys), operationId, workId });
}

function joinedAdmission(record, target) {
  const { reservation, source, artifact } = record ?? {};
  if (record?.state !== 'committed' || !same(record, target, ['operationId', 'workId']) ||
      !same(record.scope, target.scope, scopeKeys) || ![record.actor, record.bindingId, record.admissionReceiptId].every(id => matches(id, uuid)) ||
      !matches(record.workVersion, positive) || BigInt(record.workVersion) > 9223372036854775807n || record.attempt !== 1 ||
      !source || !['installationId', 'repositoryId', 'workflowId', 'runId', 'runAttempt'].every(key => matches(source[key], githubId)) ||
      !matches(source.ref, /^refs\/heads\/[A-Za-z0-9][A-Za-z0-9._/-]{0,149}$/) ||
      !matches(source.commit, commitId) || source.commit === '0'.repeat(40) ||
      !matches(artifact?.id, githubId) || !matches(artifact.sha256, sha256)) return null;

  const cutoff = Math.min(instant(record.cutoffAt), instant(reservation?.validUntil));
  if (reservation?.state !== 'covered' || reservation.offer !== 'free-v1' ||
      !same(reservation, record, ['actor', 'operationId', 'bindingId']) || !same(reservation.scope, target.scope, scopeKeys) ||
      ![reservation.reservationId, reservation.billingAccount, reservation.planRevision].every(id => matches(id, uuid)) ||
      !matches(reservation.ledgerEvidenceSha256, sha256) || !Number.isFinite(cutoff)) return null;
  return Object.freeze({ ...target, ...fields(record, workKeys), actor: record.actor, bindingId: record.bindingId,
    source: fields(source, sourceKeys), artifact: fields(artifact, ['id', 'sha256']),
    reservation: fields(reservation, reservationKeys), cutoffAt: new Date(cutoff).toISOString() });
}

function sameAdmission(value, binding) {
  return same(value, binding, [...workKeys, 'actor', 'bindingId']) && same(value.scope, binding.scope, scopeKeys) &&
    same(value.source, binding.source, sourceKeys) && same(value.artifact, binding.artifact, ['id', 'sha256']) &&
    same(value.reservation, binding.reservation, reservationKeys);
}

function evidenceTime(value, now) {
  return matches(value?.receiptId, uuid) && instant(value.observedAt) <= now;
}

// Mount at the existing production-run ingress wake port. Both joined reads
// and the dispatch claim belong to the original primary transaction owners.
// The claim returns a one-use right only after the current authority, retained
// reservation, original Work attempt and durable dispatch mark commit together.
export function createFreeWebsiteWork({ readCommittedAdmission, claimOriginalDispatch,
  wakeOriginalWork, readOriginalWake, authorizeRecovery, readOriginalOutcome, clock = Date.now }) {
  async function wakeProductionWork(value) {
    const target = pointer(value);
    if (!target) return false;
    try {
      const binding = joinedAdmission(await readCommittedAdmission(target), target);
      if (!binding) return false;
      const cutoff = instant(binding.cutoffAt);
      if (!(cutoff > clock())) return await readOriginalWake(binding) === true;
      const claim = await claimOriginalDispatch(binding);
      if (!sameAdmission(claim, binding)) return false;
      if (claim.state === 'observe-only') return await readOriginalWake(binding) === true;
      if (claim.state !== 'fresh' || !matches(claim.dispatchReceiptId, uuid) ||
          !(instant(claim.cutoffAt) > clock() && instant(claim.cutoffAt) <= cutoff)) return false;

      // The protected carrier verifies the committed fence at effect time and
      // passes the original pointer to the incumbent workflow.
      const fence = Object.freeze({ binding, dispatchReceiptId: claim.dispatchReceiptId, cutoffAt: claim.cutoffAt });
      try {
        if (await wakeOriginalWork(target, fence) === true) return true;
      } catch {
        // An uncertain send is resolved by reading the existing execution.
      }
      return await readOriginalWake(binding) === true;
    } catch {
      return false;
    }
  }

  async function readProductionRecovery(value) {
    const target = pointer(value);
    try {
      if (!target || await authorizeRecovery(target) !== true) return null;
      const row = await readOriginalOutcome(target);
      const binding = joinedAdmission(row?.admission, target);
      if (!binding) return null;
      const { build, publication, settlement } = row;
      const now = clock();
      const verifiedBuild = sameAdmission(build, binding) && evidenceTime(build, now) && ['succeeded', 'failed'].includes(build.state);
      const verifiedServing = sameAdmission(publication, binding) && evidenceTime(publication, now) &&
        publication.state === 'serving' && matches(publication.releaseId, uuid) && matches(publication.servingRevision, sha256) &&
        matches(publication.liveUrl, /^https:\/\/[a-z0-9][a-z0-9.-]*(?::443)?\/$/);
      const verifiedNoPublication = sameAdmission(publication, binding) && evidenceTime(publication, now) &&
        publication.state === 'not-published';
      const settled = (verifiedServing || verifiedNoPublication) && sameAdmission(settlement, binding) &&
        evidenceTime(settlement, now) && settlement.state === 'settled' &&
        settlement.observationReceiptId === publication.receiptId && instant(settlement.observedAt) >= instant(publication.observedAt);
      if (await authorizeRecovery(target, binding) !== true) return null;

      const status = verifiedServing ? 'serving' : verifiedNoPublication ? 'not-published' : 'publication-unconfirmed';
      return { ...target, source: fields(binding.source, ['commit', 'ref', 'runId', 'runAttempt']),
        workAttempt: binding.attempt, admissionReceiptId: binding.admissionReceiptId,
        build: verifiedBuild ? fields(build, ['state', 'receiptId', 'observedAt']) : { state: 'unverified' },
        publication: verifiedServing ? { state: status, ...fields(publication, ['receiptId', 'releaseId', 'servingRevision', 'liveUrl', 'observedAt']) }
          : verifiedNoPublication ? { state: status, ...fields(publication, ['receiptId', 'observedAt']) } : { state: status },
        coverage: settled ? { state: 'settled', receiptId: settlement.receiptId } : { state: 'held-for-reconciliation' } };
    } catch {
      return null;
    }
  }

  return Object.freeze({ wakeProductionWork, readProductionRecovery });
}
