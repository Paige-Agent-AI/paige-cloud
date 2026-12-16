const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const decimalVersion = /^[1-9][0-9]{0,18}$/;
const scopeKeys = ['organization', 'project', 'application', 'environment'];
const intentKeys = ['actor', 'unitId', 'action', 'operationId', 'account', 'expiresAt'];
const denials = new Set(['denied', 'session-denied']);
const unavailable = () => ({ state: 'authority-unavailable' });

function matches(value, pattern) {
  return typeof value === 'string' && pattern.exec(value)?.[0] === value;
}

function sameIntent(value, expected) {
  return value != null && intentKeys.every(key => value[key] === expected[key]) &&
    scopeKeys.every(key => value.scope?.[key] === expected.scope[key]) &&
    JSON.stringify(value.grantActions) === JSON.stringify(expected.grantActions);
}

function receiptMatches(value, expected) {
  return sameIntent(value, expected) && matches(value.receiptId, uuid) && matches(value.workId, uuid) &&
    matches(value.workVersion, decimalVersion) && BigInt(value.workVersion) <= 9223372036854775807n &&
    value.workAttempt === 1;
}

function cutoff(value) {
  const date = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(date) && new Date(date).toISOString() === value ? date : NaN;
}

// Mount only behind the original Accounts createPreviewManagement decision.
// The original transaction must hold the session, authority, unit revision
// and operation locks in one primary and return after its commit. Its sole
// effect port commits the unit and terminal receipt through the original Work
// writer. A provider object tag or a separately obtained decision cannot mount it.
export function createPreviewWorkTransition(runOriginalTransaction, clock = Date.now) {
  if (typeof runOriginalTransaction !== 'function' || typeof clock !== 'function') {
    throw new TypeError('Original Preview transaction and clock required');
  }

  return async function withLockedTransition(request, decide) {
    let entered = false;
    let agreed;
    try {
      const result = await runOriginalTransaction(request, async transaction => {
        if (entered) throw new Error('Original Preview transaction callback repeated');
        entered = true;
        const { authority, unit, readOperation, commitWorkAndUnit } = transaction;
        if (denials.has(authority?.state)) {
          agreed = { state: authority.state };
          return agreed;
        }
        if (authority?.state !== 'authorized' || authority.sessionRef !== request.sessionRef ||
            !sameIntent(authority, request) || !matches(authority.grantId, uuid) || !(cutoff(authority.cutoffAt) > clock()) ||
            unit?.id !== request.unitId || !scopeKeys.every(key => unit.scope?.[key] === request.scope[key])) {
          return unavailable();
        }

        // Current locked authority precedes any receipt lookup. Only an
        // explicit absence can create a new Work and unit transition.
        const prior = await readOperation(request);
        if (prior?.state === 'found') {
          if (!sameIntent(prior.receipt, request)) {
            agreed = { state: 'conflict' };
          } else if (receiptMatches(prior.receipt, request)) {
            const replay = Object.freeze({ ...request, receiptId: prior.receipt.receiptId });
            agreed = await decide({ authority, unit, replay });
            if (agreed?.state !== 'replayed' || agreed.receiptId !== replay.receiptId) return unavailable();
          }
          return agreed ?? unavailable();
        }
        if (prior?.state !== 'absent' || Object.keys(prior).length !== 1) return unavailable();

        let consumed = false;
        let receiptId;
        let conflict = false;
        const commit = async effect => {
          if (consumed) throw new Error('Original Preview effect right already consumed');
          consumed = true;
          if (!sameIntent(effect, request) || effect.grantId !== authority.grantId || effect.unitTag !== unit.tag ||
              !(cutoff(effect.cutoffAt) > clock()) || !Number.isFinite(cutoff(unit.expiresAt)) ||
              cutoff(effect.cutoffAt) > Math.min(cutoff(authority.cutoffAt), cutoff(unit.expiresAt))) return unavailable();

          const committed = await commitWorkAndUnit(Object.freeze({ ...effect, sessionRef: request.sessionRef }));
          if (committed?.state === 'conflict') {
            conflict = true;
            return { state: 'conflict' };
          }
          if (committed?.state !== 'committed' || !receiptMatches(committed, request) ||
              committed.grantId !== effect.grantId || committed.unitTag !== effect.unitTag) {
            throw new Error('Original Preview transition lacks a bound Work receipt');
          }
          receiptId = committed.receiptId;
          return { ...effect, state: 'committed', receiptId };
        };

        agreed = await decide({ authority, unit, commit });
        if (receiptId && (agreed?.state !== 'committed' || agreed.receiptId !== receiptId)) {
          throw new Error('Original Preview receipt and authorization result differ');
        }
        if (conflict) agreed = { state: 'conflict' };
        else if (!receiptId && !denials.has(agreed?.state)) agreed = unavailable();
        return agreed;
      });
      if (!entered || !agreed || result?.state !== agreed.state || result.receiptId !== agreed.receiptId) return unavailable();
      return agreed.receiptId ? { state: agreed.state, receiptId: agreed.receiptId } : { state: agreed.state };
    } catch {
      // The original transaction may already be durable after a lost commit
      // acknowledgment. The next attempt reads the same operation first.
      return unavailable();
    }
  };
}
