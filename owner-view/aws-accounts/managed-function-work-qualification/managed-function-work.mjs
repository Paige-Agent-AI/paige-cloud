import { createHash, randomBytes } from 'node:crypto';

const scopeKeys = ['organization', 'project', 'application', 'environment'];
const requestKeys = ['actor', 'functionId', 'operationId', 'inputSha256'];
const releaseKeys = ['functionArn', 'version'];
const markKeys = ['workId', 'markedVersion', 'attempt'];
const slug = /^[a-z0-9][a-z0-9-]{0,63}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digest = /^[a-f0-9]{64}$/;
const arn = /^arn:aws:lambda:[a-z0-9-]+:\d{12}:function:[A-Za-z0-9_-]{1,64}$/;
const decimal = /^[1-9][0-9]{0,18}$/;
const handle = /^[A-Za-z0-9_-]{22,64}$/;
const providerId = /^[A-Za-z0-9-]{1,128}$/;
const maxBytes = 64 * 1024;

function matches(value, pattern) {
  return typeof value === 'string' && pattern.exec(value)?.[0] === value;
}

function copy(value, keys) {
  return Object.freeze(Object.fromEntries(keys.map(key => [key, value[key]])));
}

function same(value, expected, keys) {
  return value != null && keys.every(key => Object.hasOwn(value, key) && value[key] === expected[key]);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function request(value, operation) {
  if (value?.operation !== operation || !matches(value.actor, /^[A-Za-z0-9:_-]{1,128}$/) ||
      !matches(value.functionId, slug) || !matches(value.operationId, slug) ||
      !matches(value.inputSha256, digest) || !value.scope || Object.keys(value.scope).length !== scopeKeys.length ||
      !scopeKeys.every(key => Object.hasOwn(value.scope, key) && matches(value.scope[key], slug))) return null;
  return Object.freeze({ ...copy(value, requestKeys), operation, scope: copy(value.scope, scopeKeys) });
}

function release(value) {
  if (!matches(value?.functionArn, arn) || !matches(value.version, /^[1-9]\d*$/)) return null;
  return copy(value, releaseKeys);
}

function mark(value) {
  if (!matches(value?.workId, uuid) || !matches(value.markedVersion, decimal) ||
      BigInt(value.markedVersion) > 9223372036854775807n || !Number.isSafeInteger(value.attempt) ||
      value.attempt !== 1) return null;
  return copy(value, markKeys);
}

function sameRequest(value, binding) {
  return same(value, binding, requestKeys) && same(value.scope, binding.scope, scopeKeys);
}

function sameExecution(value, binding) {
  return sameRequest(value, binding) && same(value, binding, [...releaseKeys, ...markKeys]);
}

function cutoff(value) {
  const date = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(date) && new Date(date).toISOString() === value ? date : NaN;
}

function observation(value, binding) {
  if (!sameExecution(value, binding) || !['completed', 'failed'].includes(value.state) ||
      !matches(value.providerRequestId, providerId) || !matches(value.receiptId, uuid) ||
      !matches(value.usageReceiptId, uuid) || !matches(value.outputSha256, digest) ||
      !(value.bytes instanceof Uint8Array) || value.bytes.byteLength > maxBytes) return null;
  const bytes = Buffer.from(value.bytes);
  if (sha256(bytes) !== value.outputSha256) return null;
  return Object.freeze({ ...binding, ...copy(value, ['state', 'providerRequestId', 'outputSha256', 'receiptId', 'usageReceiptId']), bytes });
}

// Construct this per protected Backend invocation request. The closure only
// transports the winner's private proof. The original Work transaction owns
// uniqueness, current authority, cutoff and atomic consumption across callers.
export function managedFunctionWork({ commitInvocationMark, takeCommittedSender,
  readAuthorizedClaim, authorizeCurrent, readAuthenticatedExecution, commitObservedSettlement,
  readCommittedReceipt, now = Date.now }) {
  let attemptedClaim = false;
  let winner;

  async function readInvocationClaim(value) {
    const binding = request(value, 'invoke');
    if (!binding || await authorizeCurrent(binding) !== true) return null;
    const saved = await readAuthorizedClaim(binding);
    if (await authorizeCurrent(binding) !== true) return null;
    if (saved?.state === 'absent') return { state: 'absent' };
    const originalRelease = release(saved?.claim);
    const originalMark = mark(saved?.claim);
    if (saved?.state !== 'found' || saved.claim?.operation !== 'invoke' ||
        !sameRequest(saved.claim, binding) || !originalRelease || !originalMark) return null;
    return { state: 'found', claim: { ...binding, ...originalRelease, ...originalMark } };
  }

  async function claimInvocation(value) {
    const binding = request(value, 'invoke');
    const exactRelease = release(value);
    if (attemptedClaim || !binding || !exactRelease) return false;
    attemptedClaim = true;
    const authorized = Object.freeze({ ...binding, ...exactRelease });
    try {
      if (await authorizeCurrent(authorized) !== true) return false;
      const senderProof = randomBytes(32).toString('base64url');
      const senderProofSha256 = sha256(senderProof);
      const saved = await commitInvocationMark(Object.freeze({ ...authorized, senderProofSha256 }));
      const originalMark = mark(saved);
      if (saved?.state !== 'fresh' || saved.operation !== 'invoke' || !sameRequest(saved, authorized) ||
          !same(saved, authorized, releaseKeys) || !originalMark || saved.senderProofSha256 !== senderProofSha256 ||
          !(cutoff(saved.cutoffAt) > now())) return false;
      winner = Object.freeze({ ...authorized, ...originalMark, cutoffAt: saved.cutoffAt, senderProof });
      return true;
    } catch {
      return false;
    }
  }

  async function readInvocationSendContext(value) {
    const binding = request(value, 'invoke');
    const pending = winner;
    if (!binding || !pending || !sameRequest(value, pending) || !same(value, pending, releaseKeys)) return null;
    winner = undefined;
    const { senderProof, ...exactDispatch } = pending;
    try {
      if (!(cutoff(exactDispatch.cutoffAt) > now())) return null;
      if (await authorizeCurrent(Object.freeze(exactDispatch)) !== true) return { state: 'denied' };
      const taken = await takeCommittedSender(pending);
      if (taken?.state === 'denied') return { state: 'denied' };
      if (taken?.state !== 'authorized' || taken.operation !== 'invoke' || !sameExecution(taken, exactDispatch) ||
          !matches(taken.handle, handle) || !(cutoff(taken.cutoffAt) > now()) ||
          cutoff(taken.cutoffAt) > cutoff(exactDispatch.cutoffAt)) return null;
      return Object.freeze({ ...exactDispatch, state: 'authorized', cutoffAt: taken.cutoffAt, handle: taken.handle });
    } catch {
      return null;
    }
  }

  async function settle(value, wireResult, operation) {
    const binding = request(value, operation);
    const exactRelease = release(value);
    const exactMark = mark(value);
    if (!binding || !exactRelease || !exactMark) return null;
    const execution = Object.freeze({ ...binding, ...exactRelease, ...exactMark, operation: 'invoke' });
    const observed = observation(await readAuthenticatedExecution(execution), execution);
    if (!observed || (wireResult && !same(wireResult, observed, ['state', 'providerRequestId', 'outputSha256']))) return null;
    const stored = observation(await commitObservedSettlement(observed), execution);
    if (!stored || !same(stored, observed, ['state', 'providerRequestId', 'outputSha256', 'receiptId', 'usageReceiptId'])) return null;
    return stored;
  }

  async function verifyReceipt(value, wireResult) {
    // The SDK response may corroborate the observer. It cannot settle Work.
    if (!wireResult || !(wireResult.bytes instanceof Uint8Array) || wireResult.bytes.byteLength > maxBytes ||
        sha256(wireResult.bytes) !== wireResult.outputSha256) return null;
    const result = await settle(value, wireResult, 'invoke');
    if (!result) return null;
    const disclosure = Object.freeze({ ...request(result, 'invoke'), ...release(result), ...mark(result) });
    return await authorizeCurrent(disclosure) === true ? result : null;
  }

  async function readInvocationReceipt(value) {
    const binding = request(value, 'recover-invocation');
    const exactRelease = release(value);
    const exactMark = mark(value);
    if (!binding || !exactRelease || !exactMark) return null;
    const execution = Object.freeze({ ...binding, ...exactRelease, ...exactMark });
    if (await authorizeCurrent(execution) !== true) return null;
    const stored = observation(await readCommittedReceipt(execution), execution);
    return stored && await authorizeCurrent(execution) === true ? stored : null;
  }

  // The original authenticated observer can reconcile an uncertain invocation
  // without caller authority. This protected route returns status only.
  async function settleObservedInvocation(value) {
    const stored = await settle(value, null, 'settle-invocation');
    return stored ? { state: 'settled' } : { state: 'unverified' };
  }

  return Object.freeze({ readInvocationClaim, claimInvocation, readInvocationSendContext, verifyReceipt,
    readInvocationReceipt, settleObservedInvocation });
}
