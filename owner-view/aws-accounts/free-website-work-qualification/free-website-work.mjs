const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const positive = /^[1-9][0-9]{0,18}$/;
const githubId = /^[1-9][0-9]{0,15}$/;
const sha256 = /^[a-f0-9]{64}$/;
const commitId = /^[a-f0-9]{40}$/;
const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const httpsObservation = 'paige.cloud.production-website-https-observation.v1';
const scopeKeys = ['organization', 'project', 'application', 'environment'];
const sourceKeys = ['installationId', 'repositoryId', 'ref', 'commit', 'workflowId', 'runId', 'runAttempt'];
const workKeys = ['operationId', 'workId', 'workVersion', 'attempt', 'admissionReceiptId'];
const reservationKeys = ['reservationId', 'billingAccount', 'planRevision', 'ledgerEvidenceSha256'];
const periodKeys = ['periodId', 'catalogRevision', 'periodStartsAt', 'periodEndsAt'];
const opaque = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const catalogRevision = /^[0-9]{4}-[0-9]{2}-[0-9]{2}\.[1-9][0-9]*$/;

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

function periodEvidence(reservation) {
  const { periodId, catalogRevision: revision, periodStartsAt, periodEndsAt } = reservation;
  if ((periodId !== undefined && !matches(periodId, opaque)) ||
      (revision !== undefined && !matches(revision, catalogRevision))) return null;
  if (periodStartsAt === undefined && periodEndsAt === undefined) {
    return Object.freeze({ ...(periodId !== undefined && { periodId }),
      ...(revision !== undefined && { catalogRevision: revision }) });
  }
  if (!matches(periodId, opaque) || !matches(revision, catalogRevision) ||
      !(instant(periodStartsAt) < instant(periodEndsAt))) return null;
  return fields(reservation, periodKeys);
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

  if (reservation?.state !== 'covered' || reservation.offer !== 'free-v1' ||
      !same(reservation, record, ['actor', 'operationId', 'bindingId']) || !same(reservation.scope, target.scope, scopeKeys) ||
      ![reservation.reservationId, reservation.billingAccount, reservation.planRevision].every(id => matches(id, uuid)) ||
      !matches(reservation.ledgerEvidenceSha256, sha256)) return null;
  const period = periodEvidence(reservation);
  if (!period) return null;
  const cutoff = Math.min(instant(record.cutoffAt), instant(reservation.validUntil),
    period.periodEndsAt === undefined ? Infinity : instant(period.periodEndsAt));
  if (!Number.isFinite(cutoff)) return null;
  return Object.freeze({ ...target, ...fields(record, workKeys), actor: record.actor, bindingId: record.bindingId,
    source: fields(source, sourceKeys), artifact: fields(artifact, ['id', 'sha256']),
    reservation: Object.freeze({ ...fields(reservation, [...reservationKeys, 'state', 'offer']), ...period }),
    cutoffAt: new Date(cutoff).toISOString() });
}

function sameAdmission(value, binding) {
  return same(value, binding, [...workKeys, 'actor', 'bindingId']) && same(value.scope, binding.scope, scopeKeys) &&
    same(value.source, binding.source, sourceKeys) && same(value.artifact, binding.artifact, ['id', 'sha256']) &&
    same(value.reservation, binding.reservation, reservationKeys) &&
    periodKeys.every(key => value.reservation[key] === undefined || binding.reservation[key] === undefined ||
      value.reservation[key] === binding.reservation[key]);
}

function servingEvidence(target, build, publication, binding, now) {
  const { signedArtifact } = build ?? {};
  const { observation } = publication ?? {};
  if (build?.state !== 'succeeded' || signedArtifact?.state !== 'verified' ||
      !same(signedArtifact, binding.artifact, ['id', 'sha256']) || !matches(signedArtifact.inventorySha256, sha256) ||
      !sameAdmission(target, binding) || !matches(target.releaseId, uuid) ||
      !matches(target.registeredHostname, domain) || target.registeredHostname.length > 253 ||
      !sameAdmission(publication, binding) || publication.state !== 'verified-serving' ||
      publication.releaseId !== target.releaseId || publication.liveUrl !== `https://${target.registeredHostname}/` ||
      !matches(publication.receiptId, uuid) || observation?.contract !== httpsObservation ||
      observation.receiptId !== publication.receiptId || observation.workId !== binding.workId ||
      observation.releaseId !== target.releaseId || observation.buildReceiptId !== build.receiptId ||
      observation.artifactId !== signedArtifact.id || observation.artifactSha256 !== signedArtifact.sha256 ||
      publication.servingRevision !== signedArtifact.inventorySha256 ||
      observation.observedInventorySha256 !== signedArtifact.inventorySha256) return null;

  const observed = instant(observation.observedAt);
  if (!(instant(build.completedAt) <= observed && observed <= now) ||
      (publication.recordedAt !== undefined && !(observed <= instant(publication.recordedAt) && instant(publication.recordedAt) <= now))) {
    return null;
  }
  return { state: 'serving', ...fields(publication, ['receiptId', 'releaseId', 'servingRevision', 'liveUrl']),
    observation: fields(observation, ['contract', 'receiptId', 'observedAt', 'workId', 'releaseId']),
    ...(publication.recordedAt !== undefined && { recordedAt: publication.recordedAt }) };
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
      const now = clock();
      if (!(instant(binding.reservation.periodStartsAt) <= now && now < cutoff)) return await readOriginalWake(binding) === true;
      const claim = await claimOriginalDispatch(binding);
      if (!sameAdmission(claim, binding)) return false;
      if (claim.state === 'observe-only') return await readOriginalWake(binding) === true;
      if (claim.state !== 'fresh' || !matches(claim.dispatchReceiptId, uuid) ||
          !same(claim.reservation, binding.reservation, [...periodKeys, 'state', 'offer']) ||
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
      const { build, publication, settlement, target: registeredTarget } = row;
      const now = clock();
      const verifiedBuild = sameAdmission(build, binding) && matches(build.receiptId, uuid) &&
        instant(build.completedAt) <= now && ['succeeded', 'failed'].includes(build.state);
      const serving = verifiedBuild ? servingEvidence(registeredTarget, build, publication, binding, now) : null;
      const noPublication = sameAdmission(publication, binding) && matches(publication.receiptId, uuid) &&
        instant(publication.recordedAt) <= now && publication.state === 'not-published';
      const recordedAt = sameAdmission(publication, binding) && matches(publication.receiptId, uuid) &&
        instant(publication.recordedAt) <= now ? publication.recordedAt : undefined;
      const outcomeTime = instant(serving?.recordedAt ?? serving?.observation.observedAt ?? publication?.recordedAt);
      const settled = (serving || noPublication) && sameAdmission(settlement, binding) &&
        matches(settlement.receiptId, uuid) && settlement.state === 'settled' &&
        settlement.observationReceiptId === publication.receiptId &&
        outcomeTime <= instant(settlement.recordedAt) && instant(settlement.recordedAt) <= now &&
        (serving ? settlement.releaseId === serving.releaseId && settlement.quantity === 1
          : settlement.releaseId === undefined && settlement.quantity === 0);
      if (await authorizeRecovery(target, binding) !== true) return null;

      return { ...target, source: fields(binding.source, ['commit', 'ref', 'runId', 'runAttempt']),
        workAttempt: binding.attempt, admissionReceiptId: binding.admissionReceiptId,
        build: verifiedBuild ? fields(build, ['state', 'receiptId', 'completedAt']) : { state: 'unverified' },
        publication: serving ?? (noPublication ? fields(publication, ['state', 'receiptId', 'recordedAt'])
          : { state: 'publication-unconfirmed', ...(recordedAt && { recordedAt }) }),
        coverage: settled ? { state: 'settled', receiptId: settlement.receiptId } : { state: 'held-for-reconciliation' } };
    } catch {
      return null;
    }
  }

  return Object.freeze({ wakeProductionWork, readProductionRecovery });
}
