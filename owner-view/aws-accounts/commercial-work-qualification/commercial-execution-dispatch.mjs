const automation = 'cloud.event-job';
const agent = 'cloud.agent-execution';
const scopeKeys = ['organization', 'project', 'application', 'environment'];
const bindingKeys = ['operationId', 'intentId', 'intentDigest', 'workId', 'actorId', 'tenantId', 'serviceId', 'workload'];
const periodKeys = ['id', 'startsAt', 'endsAt'];
const markKeys = ['workId', 'workVersion', 'attempt'];
const holdKeys = ['reservationId', 'billingAccount', 'planRevision', 'catalogRevision', 'periodId', 'validUntil',
  'agentSlots', 'vcpuMilli', 'memoryBytes'];
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const digest = /^[a-f0-9]{64}$/;
const opaque = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const version = /^[1-9][0-9]{0,18}$/;

function matches(value, pattern) {
  return typeof value === 'string' && pattern.exec(value)?.[0] === value;
}

function pick(value, keys) {
  return Object.freeze(Object.fromEntries(keys.map(key => [key, value[key]])));
}

function exact(value, expected, keys) {
  return value != null && keys.every(key => Object.hasOwn(value, key) && value[key] === expected[key]);
}

function timestamp(value) {
  const instant = typeof value === 'string' && value.length === 24 ? Date.parse(value) : NaN;
  return Number.isFinite(instant) && new Date(instant).toISOString() === value ? instant : NaN;
}

function validBinding(binding) {
  return ['operationId', 'intentId', 'workId', 'actorId', 'tenantId'].every(key => matches(binding[key], uuid)) &&
    matches(binding.intentDigest, digest) && matches(binding.scope?.organization, uuid) &&
    scopeKeys.slice(1).every(key => matches(binding.scope[key], slug)) &&
    (binding.serviceId === automation ? ['workflow-job', 'knowledge-paste'].includes(binding.workload) : binding.workload === 'agent-work');
}

function sameBinding(actual, expected) {
  return exact(actual, expected, bindingKeys) && exact(actual.scope, expected.scope, scopeKeys);
}

function validProfile(hold, serviceId) {
  return serviceId === agent
    ? hold.agentSlots === 1 && Number.isSafeInteger(hold.vcpuMilli) && hold.vcpuMilli > 0 && hold.vcpuMilli <= 1000 &&
      Number.isSafeInteger(hold.memoryBytes) && hold.memoryBytes > 0 && hold.memoryBytes <= 2000000000
    : hold.agentSlots === 0 && hold.vcpuMilli === null && hold.memoryBytes === null;
}

function readAdmission(row, binding, now) {
  const { account, period, hold, mark, paste } = row ?? {};
  if (row?.state !== 'committed' || !sameBinding(row.binding, binding) || !matches(row.admissionReceiptId, uuid) ||
      mark?.workId !== binding.workId || !matches(mark.workVersion, version) || BigInt(mark.workVersion) > 9223372036854775807n ||
      !Number.isSafeInteger(mark.attempt) || mark.attempt < 1 || mark.attempt > 25) return null;

  const start = timestamp(period?.startsAt);
  const end = timestamp(period?.endsAt);
  const verifiedUntil = timestamp(account?.period?.verifiedUntil);
  const admittedAt = timestamp(row.admittedAt);
  const deadline = Math.min(timestamp(row.cutoffAt), timestamp(hold?.validUntil), verifiedUntil, end);
  if (!matches(period?.id, opaque) || account?.schema !== 'paige.cloud.commercial-account.v1' ||
      account.state !== 'authorized' || !exact(account.scope, binding.scope, scopeKeys) ||
      !exact(account.period, period, periodKeys) || !sameBinding(hold?.binding, binding) ||
      !['held', 'settled'].includes(hold.state) || ![hold.billingAccount, hold.planRevision, hold.reservationId].every(id => matches(id, uuid)) ||
      account.billingAccountId !== hold.billingAccount || !matches(hold.catalogRevision, opaque) ||
      account.catalogRevision !== hold.catalogRevision || hold.periodId !== period.id || !validProfile(hold, binding.serviceId) ||
      !(start <= admittedAt && admittedAt <= now && admittedAt < deadline && verifiedUntil <= end)) return null;

  let document = null;
  if (binding.workload === 'knowledge-paste') {
    if (!matches(paste?.documentId, uuid) || !Number.isSafeInteger(paste.revision) || paste.revision < 1) return null;
    document = pick(paste, ['documentId', 'revision']);
  }
  return Object.freeze({ binding, mark: pick(mark, markKeys), admissionReceiptId: row.admissionReceiptId,
    period: pick(period, periodKeys), hold: pick(hold, [...holdKeys, 'state']), paste: document,
    cutoffAt: new Date(deadline).toISOString() });
}

function sameAdmission(record, admitted) {
  return sameBinding(record?.binding, admitted.binding) && exact(record.mark, admitted.mark, markKeys) &&
    record.admissionReceiptId === admitted.admissionReceiptId && exact(record.period, admitted.period, periodKeys) &&
    exact(record.hold, admitted.hold, holdKeys) && (admitted.paste ? exact(record.paste, admitted.paste, ['documentId', 'revision']) : record.paste === null);
}

// The ports mount inside the original Work/Action Bus execution path. The
// original same-primary writer commits the Work and bounded hold together.
// Its protected claimant consumes the one dispatch right after rechecking
// current authority, the account period and capacity, and original Work lease.
export function createCommercialExecutionDispatch({ readCommittedAdmission, takeOriginalDispatch,
  wakeOriginalActionBus, readOriginalDispatch, clock = Date.now }) {
  const unconfirmed = () => ({ state: 'outcome-unknown' });

  async function observe(admitted) {
    const saved = await readOriginalDispatch(admitted);
    if (!sameAdmission(saved, admitted) || !['dispatched', 'settled'].includes(saved.state) ||
        !matches(saved.dispatchReceiptId, uuid)) return unconfirmed();
    return { state: saved.state, dispatchReceiptId: saved.dispatchReceiptId };
  }

  return async function dispatch(binding) {
    if (![automation, agent].includes(binding?.serviceId)) return { state: 'not-applicable' };
    if (!validBinding(binding)) return { state: 'authority-unavailable' };
    const request = Object.freeze({ ...pick(binding, bindingKeys), scope: pick(binding.scope, scopeKeys) });
    try {
      const admitted = readAdmission(await readCommittedAdmission(request), request, clock());
      if (!admitted) return { state: 'authority-unavailable' };
      const deadline = timestamp(admitted.cutoffAt);
      if (admitted.hold.state === 'settled' || !(deadline > clock())) return await observe(admitted);

      let claim;
      try {
        claim = await takeOriginalDispatch(admitted);
      } catch {
        return await observe(admitted);
      }
      if (claim?.state === 'denied') return { state: 'denied' };
      if (!sameAdmission(claim, admitted)) return unconfirmed();
      if (claim.state === 'observe-only') return await observe(admitted);
      const cutoff = timestamp(claim.cutoffAt);
      if (claim.state !== 'fresh' || claim.hold.state !== 'held' || !matches(claim.dispatchReceiptId, uuid) ||
          !(cutoff > clock() && cutoff <= deadline)) {
        return await observe(admitted);
      }

      const fence = Object.freeze({ ...admitted, dispatchReceiptId: claim.dispatchReceiptId, cutoffAt: claim.cutoffAt });
      try {
        const acknowledgement = await wakeOriginalActionBus(fence);
        if (sameAdmission(acknowledgement, admitted) && acknowledgement.state === 'dispatched' &&
            acknowledgement.dispatchReceiptId === fence.dispatchReceiptId) {
          return { state: 'dispatched', dispatchReceiptId: fence.dispatchReceiptId };
        }
      } catch {
        // A lost response grants no additional dispatch right.
      }
      return await observe(admitted);
    } catch {
      return unconfirmed();
    }
  };
}
