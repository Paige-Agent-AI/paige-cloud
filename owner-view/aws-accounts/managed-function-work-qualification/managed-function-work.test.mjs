import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { managedFunctionWork } from './managed-function-work.mjs';

const id = number => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const hash = value => createHash('sha256').update(value).digest('hex');
const payload = Buffer.from('input');
const output = Buffer.from('result');
const request = { actor: id(1), scope: { organization: 'org', project: 'project', application: 'app', environment: 'test' },
  functionId: 'sample', operationId: 'operation', operation: 'invoke', inputSha256: hash(payload) };
const release = { functionArn: 'arn:aws:lambda:us-east-2:123456789012:function:sample', version: '17' };
const operation = { ...request, ...release };
const mark = { workId: id(2), markedVersion: '9007199254740993', attempt: 1 };
const executed = { ...operation, ...mark };
const recover = { ...executed, operation: 'recover-invocation' };
const settle = { ...executed, operation: 'settle-invocation' };
const handle = 'authenticated-observer-handle';
const response = { state: 'completed', providerRequestId: 'runtime-abc-123', outputSha256: hash(output), bytes: output };
const receipt = { ...executed, ...response, receiptId: id(3), usageReceiptId: id(4) };

function fixture(overrides = {}) {
  let saved;
  let consumed = false;
  let persisted;
  let allow = true;
  let time = Date.now();
  const counters = { commits: 0, takes: 0, usage: 0, reads: 0 };
  const ports = { now: () => time, authorizeCurrent: async () => allow,
    readAuthorizedClaim: async () => saved ? { state: 'found', claim: saved } : { state: 'absent' },
    commitInvocationMark: async binding => {
      if (saved) return { state: 'found' };
      counters.commits++;
      saved = { ...binding, ...mark, state: 'fresh', cutoffAt: new Date(time + 60000).toISOString() };
      return saved;
    },
    takeCommittedSender: async pending => {
      if (!allow) return { state: 'denied' };
      if (consumed || hash(pending.senderProof) !== saved?.senderProofSha256) return null;
      consumed = true;
      counters.takes++;
      return { ...saved, state: 'authorized', handle };
    },
    readAuthenticatedExecution: async () => consumed ? receipt : null,
    commitObservedSettlement: async candidate => {
      if (!persisted) { counters.usage++; persisted = candidate; }
      return persisted;
    },
    readCommittedReceipt: async () => { counters.reads++; return persisted; }, ...overrides };
  return { ...managedFunctionWork(ports), ports, makeRequest: () => managedFunctionWork(ports), counters,
    setNow: value => { time = value; }, revoke: () => { allow = false; } };
}

async function consume(f, binding = operation) {
  assert.equal(await f.claimInvocation(binding), true);
  assert.equal((await f.readInvocationSendContext(binding)).state, 'authorized');
}

test('one committed boolean winner and one accessor across independent request closures', async () => {
  const f = fixture();
  const sibling = f.makeRequest();
  assert.deepEqual(await f.readInvocationClaim(request), { state: 'absent' });
  assert.deepEqual(await Promise.all([f.claimInvocation(operation), sibling.claimInvocation(operation)]), [true, false]);
  assert.equal(await sibling.readInvocationSendContext(operation), null);
  assert.equal(await f.readInvocationSendContext({ ...operation, version: '18' }), null);
  const [context, duplicate] = await Promise.all([f.readInvocationSendContext(operation), f.readInvocationSendContext(operation)]);
  assert.equal(context.state, 'authorized');
  assert.equal(context.handle, handle);
  assert.equal(context.markedVersion, mark.markedVersion);
  assert.equal(Object.hasOwn(context, 'senderProof'), false);
  assert.equal(Object.hasOwn(context, 'senderProofSha256'), false);
  assert.equal(duplicate, null);
  assert.deepEqual(await sibling.readInvocationClaim(request), { state: 'found', claim: executed });
  assert.equal(f.counters.takes, 1);
});

test('withdrawal after claim and during atomic consumption does not expose the handle', async () => {
  const beforeTake = fixture();
  assert.equal(await beforeTake.claimInvocation(operation), true);
  beforeTake.revoke();
  assert.deepEqual(await beforeTake.readInvocationSendContext(operation), { state: 'denied' });
  assert.equal(beforeTake.counters.takes, 0);
  const atTake = fixture({ takeCommittedSender: async () => ({ state: 'denied' }) });
  assert.equal(await atTake.claimInvocation(operation), true);
  assert.deepEqual(await atTake.readInvocationSendContext(operation), { state: 'denied' });
  assert.equal(await atTake.readInvocationSendContext(operation), null);
});

test('expired or extended cutoff withholds the private sender', async () => {
  const expired = fixture();
  assert.equal(await expired.claimInvocation(operation), true);
  expired.setNow(Date.now() + 60001);
  assert.equal(await expired.readInvocationSendContext(operation), null);
  assert.equal(expired.counters.takes, 0);
  const drift = fixture({ takeCommittedSender: async value => ({ ...value, state: 'authorized', handle,
    cutoffAt: new Date(Date.parse(value.cutoffAt) + 1).toISOString() }) });
  assert.equal(await drift.claimInvocation(operation), true);
  assert.equal(await drift.readInvocationSendContext(operation), null);
});

test('a lost post-commit take has no second access and leaves read-only recovery available', async () => {
  let calls = 0;
  const f = fixture({ takeCommittedSender: async () => { calls++; throw Error('acknowledgment lost'); } });
  assert.equal(await f.claimInvocation(operation), true);
  assert.equal(await f.readInvocationSendContext(operation), null);
  assert.equal(await f.readInvocationSendContext(operation), null);
  assert.deepEqual(await f.readInvocationClaim(request), { state: 'found', claim: executed });
  assert.equal(await f.readInvocationReceipt(recover), null);
  assert.equal(calls, 1);
  assert.equal(f.counters.usage, 0);
});

test('SDK output alone cannot settle a Work or record consumption', async () => {
  const f = fixture({ readAuthenticatedExecution: async () => null });
  await consume(f);
  assert.equal(await f.verifyReceipt(executed, response), null);
  assert.equal(f.counters.usage, 0);
});

test('provider request, version, Work attempt and output digest must match', async t => {
  for (const skew of [{ providerRequestId: 'other-request' }, { version: '18' }, { markedVersion: '2' },
    { outputSha256: 'f'.repeat(64) }, { attempt: 2 }]) {
    await t.test(Object.keys(skew)[0], async () => {
      const f = fixture({ readAuthenticatedExecution: async () => ({ ...receipt, ...skew }) });
      await consume(f);
      assert.equal(await f.verifyReceipt(executed, response), null);
      assert.equal(f.counters.usage, 0);
    });
  }
});

test('same-attempt observation settles once and reads original bytes without executing or metering', async () => {
  const f = fixture();
  await consume(f);
  const verified = await f.verifyReceipt(executed, response);
  verified.bytes.fill('x');
  const recovered = await f.readInvocationReceipt(recover);
  assert.deepEqual(recovered.bytes, output);
  assert.equal(recovered.receiptId, receipt.receiptId);
  assert.equal(recovered.usageReceiptId, receipt.usageReceiptId);
  assert.deepEqual(await f.settleObservedInvocation(settle), { state: 'settled' });
  assert.deepEqual(f.counters, { commits: 1, takes: 1, usage: 1, reads: 1 });
});

test('a protected observer settles an uncertain effect after withdrawal without exposing bytes', async () => {
  const f = fixture();
  await consume(f);
  f.revoke();
  assert.deepEqual(await f.settleObservedInvocation(settle), { state: 'settled' });
  assert.equal(await f.readInvocationReceipt(recover), null);
  assert.equal(f.counters.usage, 1);
  assert.equal(f.counters.reads, 0);
});

test('independently authorized recovery can read without invoke permission', async () => {
  const f = fixture({ authorizeCurrent: async value => value.operation === 'recover-invocation',
    readCommittedReceipt: async () => receipt });
  assert.equal(await f.claimInvocation(operation), false);
  assert.equal(await f.readInvocationClaim(request), null);
  assert.equal((await f.readInvocationReceipt(recover)).receiptId, receipt.receiptId);
  assert.equal(f.counters.takes, 0);
});

const originalSource = process.env.PAIGE_BACKEND_INVOCATION_SOURCE;
test('original Backend 0d4551c sends the exact numeric version and recovers its original Work receipt',
  { skip: !originalSource }, async () => {
    const source = await readFile(originalSource);
    const blob = createHash('sha1').update(`blob ${source.length}\0`).update(source).digest('hex');
    assert.equal(blob, '858cedf836810d5a6e04214fd8a8fabb006cdb16');
    const substitute = `export class InvokeCommand { constructor(input) { this.input = input; } }
      export class LambdaClient { constructor(config) { this.config = config; }
        send(command) { return this.config.requestHandler(command.input, this.config.maxAttempts); } }`;
    const hook = registerHooks({ resolve(specifier, context, nextResolve) {
      if (specifier === '@aws-sdk/client-lambda') {
        return { url: 'data:text/javascript,' + encodeURIComponent(substitute), shortCircuit: true };
      }
      return nextResolve(specifier, context);
    } });
    try {
      const { customerFunctionInvocation } = await import(pathToFileURL(originalSource).href);
      const f = fixture();
      let sends = 0;
      const invoke = customerFunctionInvocation({ ...f, authorize: async () => true,
        resolveRelease: async () => ({ scope: request.scope, functionId: request.functionId, arn: `${release.functionArn}:17` }),
        clientConfig: { requestHandler: async (command, maxAttempts) => {
          sends++;
          assert.equal(command.FunctionName, release.functionArn);
          assert.equal(command.Qualifier, '17');
          assert.equal(maxAttempts, 1);
          assert.deepEqual(JSON.parse(Buffer.from(command.ClientContext, 'base64').toString()), { custom: { paigeObservation: handle } });
          return { StatusCode: 200, ExecutedVersion: '17', $metadata: { requestId: receipt.providerRequestId }, Payload: output };
        } } });
      assert.deepEqual(await invoke({ ...request, bytes: payload }), { state: 'completed', version: '17', bytes: output });
      assert.deepEqual(await invoke({ ...request, bytes: payload }), { state: 'completed', version: '17', bytes: output });
      assert.equal(sends, 1);
      assert.equal(f.counters.usage, 1);
    } finally {
      hook.deregister();
    }
  });
