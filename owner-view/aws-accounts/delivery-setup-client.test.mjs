import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createDeliverySetupClient, createDeliverySetupWorker } from "./delivery-setup-client.mjs";

const functionArn = "arn:aws:lambda:us-east-2:123456789012:function:paige-delivery-setup:3";
const scope = { organization: "10000000-0000-4000-8000-000000000001", project: "ask-paige", application: "ask-paige", environment: "preview" };
const request = { actor: "actor-1", scope, intent: { action: "authorize" } };

function payloadFor(result) {
  const digest = createHash("sha256").update(JSON.stringify([
    "paige.cloud.delivery-setup.invoke.v1", request.actor, scope, request.intent,
  ])).digest("hex");
  return Buffer.from(JSON.stringify({
    contract: "paige.cloud.delivery-setup.invoke.v1", requestSha256: digest, result,
  }));
}

const setupResult = {
  status: 200,
  setup: { contract: "paige.cloud.delivery.setup.v1", scope, phase: "connected" },
};

test("client admits only exact scope-bound worker responses and revalidates around the call", async () => {
  let validations = 0;
  const client = createDeliverySetupClient({
    functionArn,
    invoke: async () => ({ StatusCode: 200, ExecutedVersion: "3", Payload: payloadFor(setupResult) }),
  });
  const result = await client.execute({ ...request, revalidate: async () => { validations += 1; return true; } });
  assert.equal(result.status, 200);
  assert.equal(validations, 2);

  const denied = createDeliverySetupClient({
    functionArn,
    invoke: async () => ({ StatusCode: 200, ExecutedVersion: "3", Payload: payloadFor(setupResult) }),
  });
  assert.deepEqual(await denied.execute({ ...request, revalidate: async () => false }), { status: 404 });
});

test("foreign scope, stale version and malformed envelopes fail closed", async () => {
  const foreign = createDeliverySetupClient({
    functionArn,
    invoke: async () => ({
      StatusCode: 200, ExecutedVersion: "3",
      Payload: payloadFor({ status: 200, setup: { ...setupResult.setup, scope: { ...scope, application: "other" } } }),
    }),
  });
  assert.deepEqual(await foreign.execute(request), { status: 503 });

  const stale = createDeliverySetupClient({
    functionArn,
    invoke: async () => ({ StatusCode: 200, ExecutedVersion: "2", Payload: payloadFor(setupResult) }),
  });
  assert.deepEqual(await stale.execute(request), { status: 503 });

  const notFound = createDeliverySetupClient({
    functionArn,
    invoke: async () => ({ StatusCode: 200, ExecutedVersion: "3", Payload: payloadFor({ status: 404 }) }),
  });
  assert.deepEqual(await notFound.execute(request), { status: 404 });
});

test("client GET read with no intent invokes the worker once and returns the scope-bound result", async () => {
  let calls = 0;
  const digest = createHash("sha256").update(JSON.stringify([
    "paige.cloud.delivery-setup.invoke.v1", request.actor, scope, null,
  ])).digest("hex");
  const payload = Buffer.from(JSON.stringify({
    contract: "paige.cloud.delivery-setup.invoke.v1", requestSha256: digest, result: setupResult,
  }));
  const client = createDeliverySetupClient({
    functionArn,
    invoke: async ({ event }) => {
      calls += 1;
      assert.equal(event.request.intent, null);
      return { StatusCode: 200, ExecutedVersion: "3", Payload: payload };
    },
  });
  const result = await client.execute({ actor: request.actor, scope, intent: undefined });
  assert.equal(result.status, 200);
  assert.equal(calls, 1);
  await assert.rejects(
    () => client.execute({ actor: request.actor, scope, intent: { action: "connect", operationId: "30000000-0000-4000-8000-000000000003", repositoryId: "9001", ref: "refs/heads/main", admin: true } }),
    /Invalid delivery setup request/,
  );
  assert.equal(calls, 1, "invalid intent never reaches the worker");
});

test("worker wraps the protected service in the exact client envelope", async () => {
  const worker = createDeliverySetupWorker({ execute: async () => setupResult }, { revalidateEffect: async () => true });
  const envelope = await worker({
    contract: "paige.cloud.delivery-setup.invoke.v1", request,
  });
  assert.equal(envelope.contract, "paige.cloud.delivery-setup.invoke.v1");
  assert.equal(envelope.result.status, 200);
  assert.match(envelope.requestSha256, /^[a-f0-9]{64}$/);
  await assert.rejects(() => worker({ contract: "wrong", request }), /Invalid delivery setup envelope/);
});

test("worker requires effect-time revalidation and delegates revalidate to it", async () => {
  assert.throws(
    () => createDeliverySetupWorker({ execute: async () => setupResult }),
    /effect-time revalidation/,
  );
  const denied = createDeliverySetupWorker(
    { execute: async ({ revalidate }) => ({ status: (await revalidate()) ? 200 : 404, setup: setupResult.setup }) },
    { revalidateEffect: async () => false },
  );
  const envelope = await denied({ contract: "paige.cloud.delivery-setup.invoke.v1", request });
  assert.equal(envelope.result.status, 404, "revoked effect-time authority denies inside the worker");
});

test("worker enforces effect-time authority itself for mutating intents even when the service ignores revalidate", async () => {
  let mutated = false;
  const service = { execute: async () => { mutated = true; return setupResult; } }; // never calls revalidate
  const denied = createDeliverySetupWorker(service, { revalidateEffect: async () => false });
  const envelope = await denied({ contract: "paige.cloud.delivery-setup.invoke.v1", request });
  assert.equal(envelope.result.status, 404);
  assert.equal(mutated, false, "wrapper blocked the mutation before delegation");

  const allowed = createDeliverySetupWorker(service, { revalidateEffect: async () => true });
  const granted = await allowed({ contract: "paige.cloud.delivery-setup.invoke.v1", request });
  assert.equal(granted.result.status, 200);
  assert.equal(mutated, true);
});
