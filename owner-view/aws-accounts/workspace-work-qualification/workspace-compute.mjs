import { createHash } from 'node:crypto';

const scopeKeys = ['organization', 'project', 'application', 'environment'];
const intentKeys = ['scope', 'action', 'operationId', 'workspaceId', 'expectedVersion'];
const markKeys = ['workId', 'workVersion', 'workAttempt'];
const planKeys = ['carrierId', 'incarnation', 'profileSha256', 'resourceUntil'];
const profileKeys = ['accountId', 'region', 'availabilityZone', 'subnetId', 'launchTemplateId', 'launchTemplateVersion', 'templateSourceSha256'];
const templateSource = '05176cd5ef374c46e49c447dc4f730b4f3143c5cf6078200dd810d4abe76924e';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,63}$/;
const sha = /^[a-f0-9]{64}$/;
const decimal = /^[1-9][0-9]{0,18}$/;
const reference = /^[A-Za-z0-9_+/=.-]{1,1024}$/;
const instance = /^i-(?:[a-f0-9]{8}|[a-f0-9]{17})$/;
const unverified = () => ({ state: 'unverified' });

function matches(value, pattern) {
  return typeof value === 'string' && pattern.exec(value)?.[0] === value;
}

function hasKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function copy(value, keys) {
  return Object.freeze(Object.fromEntries(keys.map(key => [key, value[key]])));
}

function same(value, expected, keys) {
  return value != null && keys.every(key => Object.hasOwn(value, key) && value[key] === expected[key]);
}

function hash(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function validScope(scope) {
  return hasKeys(scope, scopeKeys) && matches(scope.organization, uuid) &&
    scopeKeys.slice(1).every(key => matches(scope[key], slug));
}

function validMark(value) {
  return matches(value?.workId, uuid) && matches(value.workVersion, decimal) &&
    BigInt(value.workVersion) <= 9223372036854775807n && value.workAttempt === 1;
}

function time(value) {
  if (!matches(value, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/)) return NaN;
  const [year, month, day] = value.slice(0, 10).split('-').map(Number);
  if (day > new Date(Date.UTC(year, month, 0)).getUTCDate() || month < 1 || month > 12 || day < 1 ||
      Number(value.slice(11, 13)) > 23) return NaN;
  return Date.parse(value);
}

function readIntent(value) {
  if (!hasKeys(value, intentKeys) || !validScope(value.scope) ||
      !matches(value.operationId, uuid) || !matches(value.workspaceId, uuid) ||
      !['create', 'resume', 'terminate'].includes(value.action) ||
      !Number.isSafeInteger(value.expectedVersion) ||
      (value.action === 'create' ? value.expectedVersion !== 0 : value.expectedVersion < 1)) return null;
  return Object.freeze({ ...copy(value, intentKeys), scope: copy(value.scope, scopeKeys) });
}

function sameIntent(value, intent) {
  return hasKeys(value, intentKeys) && hasKeys(value.scope, scopeKeys) &&
    same(value.scope, intent.scope, scopeKeys) && same(value, intent, intentKeys.slice(1));
}

export function workspaceProfileSha256(profile) {
  if (!hasKeys(profile, profileKeys) || profile.region !== 'us-east-2' ||
      profile.templateSourceSha256 !== templateSource || !matches(profile.accountId, /^\d{12}$/) ||
      !matches(profile.availabilityZone, /^us-east-2[a-z]$/) ||
      !matches(profile.subnetId, /^subnet-(?:[a-f0-9]{8}|[a-f0-9]{17})$/) ||
      !matches(profile.launchTemplateId, /^lt-[a-f0-9]{17}$/) || !matches(profile.launchTemplateVersion, decimal)) return null;
  return hash(copy(profile, profileKeys));
}

function validPlan(plan) {
  return hasKeys(plan, planKeys) && matches(plan.carrierId, uuid) && matches(plan.incarnation, uuid) &&
    matches(plan.profileSha256, sha) && Number.isFinite(time(plan.resourceUntil));
}

function checkpoint(value, intent, incarnation) {
  if (!same(value, intent, ['workspaceId']) || !same(value.scope, intent.scope, scopeKeys) ||
      value.incarnation !== incarnation || !matches(value.receiptId, uuid) ||
      !matches(value.objectVersion, reference) || !matches(value.sha256, sha) ||
      !Number.isSafeInteger(value.bytes) || value.bytes < 1 || value.bytes > 262144) return null;
  return copy(value, ['receiptId', 'incarnation', 'objectVersion', 'sha256', 'bytes']);
}

function sameBinding(value, binding) {
  return sameIntent(value?.intent, binding.intent) && same(value.mark, binding.mark, markKeys) &&
    same(value.plan, binding.plan, planKeys);
}

function verifiedObservation(observed, binding, now) {
  return sameBinding(observed, binding) && matches(observed.receiptId, uuid) &&
    matches(observed.instanceId, instance) && time(observed.observedAt) <= now;
}

function terminalUsage(observed, binding) {
  const usage = observed.usage;
  if (observed.state !== 'terminated' || !sameBinding(usage, binding) || usage.instanceId !== observed.instanceId ||
      usage.observationReceiptId !== observed.receiptId || !matches(usage.receiptId, uuid) ||
      !Number.isSafeInteger(usage.runtimeMilliseconds) || usage.runtimeMilliseconds < 0) return null;
  return copy(usage, ['receiptId', 'runtimeMilliseconds']);
}

function runtimeEvidence(observed, binding) {
  if (!sameBinding(observed, binding) || !matches(observed.instanceId, instance) ||
      !matches(observed.receiptId, uuid) || !Number.isFinite(time(observed.observedAt))) return null;
  if (!['running', 'terminated'].includes(observed.state)) return null;
  const evidence = copy(observed, ['state', 'receiptId', 'instanceId', 'observedAt']);
  const retained = checkpoint(observed.checkpoint, binding.intent, binding.plan.incarnation);
  if (observed.state === 'running') return Object.freeze({ ...evidence, checkpoint: retained });

  const usage = terminalUsage(observed, binding);
  if (observed.cleanup?.rootVolumeDeleted !== true || observed.cleanup?.networkInterfaceDeleted !== true ||
      !matches(observed.cleanup.receiptId, uuid) || !usage) return null;
  return Object.freeze({ ...evidence, checkpoint: retained, cleanupReceiptId: observed.cleanup.receiptId, usage });
}

function reservationBinding(row, lookup) {
  const intent = readIntent(row?.intent);
  if (!intent || !same(intent.scope, lookup.scope, scopeKeys) || intent.operationId !== lookup.operationId ||
      !validMark(row.mark) || !validPlan(row.plan)) return null;
  return Object.freeze({ intent, mark: copy(row.mark, markKeys), plan: copy(row.plan, planKeys) });
}

function lookupKey(query) {
  if (!validScope(query?.scope) || !matches(query.operationId, uuid)) return null;
  return Object.freeze({ scope: copy(query.scope, scopeKeys), operationId: query.operationId });
}

// These ports mount only inside the existing protected Harness. The native claim
// must return after COMMIT. The effect adapter rechecks authority at consumption.
export function workspaceCompute({ claimCommitted, resolveProfile, readPriorCheckpoint,
  authorizeEffect, writeLaunchDescriptor, sendLaunch, sendTermination, readAuthorizedReservation,
  observeRuntime, readRuntimeObservation, readRecordedUsage, settleOriginalWork, readExpiredReservation,
  endExpiredIncarnation, now = Date.now }) {
  async function submitWorkspaceOperation(value) {
    const intent = readIntent(value);
    if (!intent) return unverified();
    try {
      const admitted = await claimCommitted(intent);
      if (!sameIntent(admitted?.intent, intent) || !validMark(admitted?.work)) return unverified();
      const work = copy(admitted.work, [...markKeys, 'status']);
      if (admitted.state === 'found' && ['accepted', 'settled'].includes(work.status)) {
        return { state: 'found', intent, work };
      }
      if (admitted.state !== 'fresh' || work.status !== 'accepted' || !validPlan(admitted.plan)) return unverified();

      const plan = copy(admitted.plan, planKeys);
      const cutoff = time(admitted.cutoff);
      const until = time(plan.resourceUntil);
      if (!(cutoff > now()) || (intent.action !== 'terminate' && (cutoff > until || until - now() > 1800000))) return unverified();
      const binding = Object.freeze({ intent, mark: copy(work, markKeys), plan });
      const deadline = new Date(cutoff).toISOString();
      if (intent.action === 'terminate') {
        const command = Object.freeze({ binding, deadline });
        if (await authorizeEffect('terminate', command) !== true || now() >= cutoff) return unverified();
        return (await sendTermination(command))?.state === 'accepted' ? { state: 'found', intent, work } : unverified();
      }

      const selected = await resolveProfile(binding);
      if (workspaceProfileSha256(selected) !== plan.profileSha256) return unverified();
      const profile = copy(selected, profileKeys);
      let retained = null;
      if (intent.action === 'resume') {
        const prior = await readPriorCheckpoint(binding);
        if (!matches(prior?.incarnation, uuid) || prior.incarnation === plan.incarnation ||
            prior.releasedVersion !== intent.expectedVersion || !matches(prior.cleanupReceiptId, uuid)) return unverified();
        retained = checkpoint(prior, intent, prior.incarnation);
        if (!retained) return unverified();
      }

      const clientToken = hash(['workspace-ec2-v1', binding]);
      const descriptor = Object.freeze({ binding, clientToken, restore: retained });
      const sha256 = hash(descriptor);
      const write = Object.freeze({ descriptor, sha256, deadline, ifNoneMatch: '*' });
      if (await authorizeEffect('write-launch-descriptor', write) !== true || now() >= cutoff) return unverified();
      const saved = await writeLaunchDescriptor(write);
      if (saved?.state !== 'committed' || saved.sha256 !== sha256 ||
          !matches(saved.objectVersion, reference) || now() >= cutoff) return unverified();
      const command = Object.freeze({ binding, profile, clientToken, deadline, minCount: 1, maxCount: 1,
        descriptor: Object.freeze({ sha256, objectVersion: saved.objectVersion }) });
      if (await authorizeEffect('launch', command) !== true || now() >= cutoff) return unverified();
      return (await sendLaunch(command))?.state === 'accepted' ? { state: 'found', intent, work } : unverified();
    } catch {
      // A lost commit or send acknowledgment can be observed under the same
      // operation. This path never reconstructs a fresh dispatch right.
      return unverified();
    }
  }

  async function settle(binding, evidence) {
    const saved = await settleOriginalWork(Object.freeze({ binding, evidence }));
    return sameBinding(saved, binding) && saved.cleanupReceiptId === evidence.cleanupReceiptId &&
      saved.usageReceiptId === evidence.usage.receiptId;
  }

  async function observe(query) {
    const lookup = lookupKey(query);
    if (!lookup) return unverified();
    try {
      const binding = reservationBinding(await readAuthorizedReservation(lookup), lookup);
      if (!binding) return unverified();
      const evidence = runtimeEvidence(await observeRuntime(binding), binding);
      if (!evidence || time(evidence.observedAt) > now() ||
          !sameBinding(await readAuthorizedReservation(lookup), binding)) return unverified();
      if (evidence.state === 'running') {
        const state = now() < time(binding.plan.resourceUntil) ? 'running' : 'expiry-reconciliation-required';
        return { state, checkpoint: state === 'running' ? evidence.checkpoint : null };
      }
      return { state: 'termination-observed', checkpoint: evidence.checkpoint };
    } catch {
      return unverified();
    }
  }

  // Protected Operations routes. The private expiry reader verifies service
  // authority and the current reservation. The cleanup effect port consumes
  // the original reservation's expiry fence and can end only this instance.
  async function reconcileWorkspace(query, { expiry = false } = {}) {
    const lookup = lookupKey(query);
    if (!lookup) return unverified();
    try {
      const read = expiry ? readExpiredReservation : readAuthorizedReservation;
      const binding = reservationBinding(await read(lookup), lookup);
      if (!binding || (expiry && now() < time(binding.plan.resourceUntil))) return unverified();
      const evidence = runtimeEvidence(await observeRuntime(binding), binding);
      if (!evidence || time(evidence.observedAt) > now() || !sameBinding(await read(lookup), binding)) return unverified();
      if (evidence.state === 'terminated') return await settle(binding, evidence) ? { state: 'settled' } : unverified();
      if (!expiry) return { state: 'awaiting-termination' };
      const ended = await endExpiredIncarnation(Object.freeze({ binding, instanceId: evidence.instanceId,
        observationReceiptId: evidence.receiptId }));
      return ended?.state === 'accepted' || ended?.state === 'in-progress' ? { state: 'awaiting-cleanup' } : unverified();
    } catch {
      return unverified();
    }
  }

  async function readRecoveryBinding(query, expectedMark) {
    const lookup = lookupKey(query);
    if (!lookup) return null;
    const binding = reservationBinding(await readAuthorizedReservation(lookup), lookup);
    return binding && (!expectedMark || same(binding.mark, expectedMark, markKeys)) ? { lookup, binding } : null;
  }

  // These read ports fit the original Developer Platform recovery reader. The
  // final current-authority comparison remains with that reader.
  const recoveryPorts = Object.freeze({
    async readAuthorizedWork(query) {
      try {
        const found = await readRecoveryBinding(query);
        return found ? { ...found.lookup, ...found.binding.mark } : null;
      } catch {
        return null;
      }
    },
    async readRuntime(query) {
      try {
        if (!validMark(query?.work)) return null;
        const found = await readRecoveryBinding(query, query.work);
        if (!found) return null;
        const { lookup, binding } = found;
        const observed = await observeRuntime(binding);
        if (!verifiedObservation(observed, binding, now()) ||
            !['provisioning', 'running', 'terminating', 'terminated'].includes(observed.state)) return null;
        const cleanup = observed.state === 'terminated' && observed.cleanup?.rootVolumeDeleted === true &&
          observed.cleanup?.networkInterfaceDeleted === true && matches(observed.cleanup.receiptId, uuid)
          ? { state: 'verified', receiptId: observed.cleanup.receiptId } : { state: 'unverified' };
        return { ...lookup, ...binding.mark, state: observed.state, cleanup };
      } catch {
        return null;
      }
    },
    async readUsage(query) {
      try {
        if (!validMark(query?.work)) return null;
        const found = await readRecoveryBinding(query, query.work);
        if (!found) return null;
        const { lookup, binding } = found;
        const usage = await readRecordedUsage(binding);
        if (!sameBinding(usage, binding) || !matches(usage.instanceId, instance) ||
            !matches(usage.receiptId, uuid) || !matches(usage.observationReceiptId, uuid) ||
            !Number.isSafeInteger(usage.runtimeMilliseconds) || usage.runtimeMilliseconds < 0) return null;
        const retained = copy(usage, ['receiptId', 'instanceId', 'observationReceiptId', 'runtimeMilliseconds']);
        const observed = await readRuntimeObservation(binding, retained.observationReceiptId);
        if (!verifiedObservation(observed, binding, now()) || observed.receiptId !== retained.observationReceiptId ||
            observed.instanceId !== retained.instanceId) return null;
        const measured = terminalUsage(observed, binding);
        if (!same(measured, retained, ['receiptId', 'runtimeMilliseconds'])) return null;
        return { ...lookup, ...binding.mark, ...measured };
      } catch {
        return null;
      }
    }
  });

  function withRecoveryLease(readOriginalRecovery) {
    return async function readWorkspaceRecovery(query) {
      try {
        const before = await readRecoveryBinding(query);
        if (!before) return null;
        const { lookup, binding } = before;
        const result = await readOriginalRecovery(lookup);
        if (result?.operationId !== lookup.operationId || !same(result.work, binding.mark, markKeys) ||
            !sameBinding(await readAuthorizedReservation(lookup), binding)) return null;
        const until = time(binding.plan.resourceUntil);
        return { ...result, lease: { state: now() < until ? 'active' : 'expired', resourceUntil: new Date(until).toISOString() } };
      } catch {
        return null;
      }
    };
  }

  return Object.freeze({ submitWorkspaceOperation, readWorkspace: observe, reconcileWorkspace, recoveryPorts, withRecoveryLease });
}
