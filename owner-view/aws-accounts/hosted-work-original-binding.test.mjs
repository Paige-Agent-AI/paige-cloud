import assert from "node:assert/strict";
import { test } from "node:test";
import { createAdapterRecords, createOriginalBindingResolver, createOriginalReplayPorts } from "./hosted-work-original-binding.mjs";

const endpoint = "https://example.supabase.co/rest/v1";
const key = "service-role-key";
const input = {
  scope: { organization: "org-1", project: "proj", application: "app", environment: "preview" },
  actorId: "actor-1", sessionId: "session-1", command: "ask_send", nonce: "nonce-1",
  payloadHash: "a".repeat(64), ttlSeconds: 600,
};

function mockFetch(handler) {
  const calls = [];
  return {
    calls,
    async fetch(url, init) {
      calls.push({ url, init });
      return handler(url, init, calls.length);
    },
  };
}

function rpcResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

test("constructor fails closed without an exact HTTPS REST endpoint and key", async () => {
  assert.throws(() => createOriginalReplayPorts({ endpoint: "http://x/rest/v1", serviceRoleKey: key }), TypeError);
  assert.throws(() => createOriginalReplayPorts({ endpoint: endpoint + "?x=1", serviceRoleKey: key }), TypeError);
  assert.throws(() => createOriginalReplayPorts({ endpoint, serviceRoleKey: "" }), TypeError);
  assert.throws(() => createOriginalReplayPorts({ endpoint, serviceRoleKey: key, fetchImpl: "fetch" }), TypeError);
  assert.ok(createOriginalReplayPorts({ endpoint, serviceRoleKey: key, fetchImpl: mockFetch(() => rpcResponse({})).fetch }));
});

test("claim maps all original outcomes to the host port states", async () => {
  for (const [outcome, expected] of [
    ["claimed", { state: "claimed" }],
    ["in_flight", { state: "in_flight", payloadHash: "b".repeat(64) }],
    ["conflict", { state: "conflict" }],
    ["replay", { state: "completed", status: 202, body: { turnId: "turn-1" }, payloadHash: "a".repeat(64) }],
  ]) {
    const mock = mockFetch(() => rpcResponse({ outcome, payload_hash: outcome === "in_flight" ? "b".repeat(64) : "a".repeat(64), result: outcome === "replay" ? { status: 202, body: { turnId: "turn-1" } } : undefined }));
    const { replayStore } = createOriginalReplayPorts({ endpoint, serviceRoleKey: key, fetchImpl: mock.fetch });
    assert.deepEqual(await replayStore.claim(input), expected, outcome);
    assert.equal(mock.calls[0].url, `${endpoint}/rpc/paige_work_replay_claim`);
    const body = JSON.parse(mock.calls[0].init.body);
    assert.equal(body.p_organization, "org-1");
    assert.equal(body.p_nonce, "nonce-1");
    assert.equal(body.p_payload_hash, "a".repeat(64));
    assert.equal(body.p_ttl_seconds, 600);
    assert.equal(mock.calls[0].init.headers.authorization, `Bearer ${key}`);
  }
});

test("claim fails closed on unknown, corrupt or unavailable outcomes", async () => {
  for (const response of [
    rpcResponse({ outcome: "bogus" }),
    rpcResponse({ outcome: "replay", result: { status: 500 } }),
    rpcResponse({ outcome: "claimed" }, 500),
    { ok: true, status: 200, json: async () => { throw new Error("bad json"); } },
  ]) {
    const { replayStore } = createOriginalReplayPorts({ endpoint, serviceRoleKey: key, fetchImpl: async () => response });
    await assert.rejects(() => replayStore.claim(input));
  }
  const { replayStore } = createOriginalReplayPorts({
    endpoint, serviceRoleKey: key, fetchImpl: async () => { throw new Error("network"); },
  });
  await assert.rejects(() => replayStore.claim(input));
  await assert.rejects(() => replayStore.claim({ ...input, payloadHash: "XYZ" }), TypeError);
});

test("complete and release call the original RPCs with payload binding", async () => {
  const mock = mockFetch(() => rpcResponse({ outcome: "completed" }));
  const { replayStore } = createOriginalReplayPorts({ endpoint, serviceRoleKey: key, fetchImpl: mock.fetch });
  await replayStore.complete(input, { status: 202, body: { turnId: "turn-1" } });
  assert.equal(mock.calls[0].url, `${endpoint}/rpc/paige_work_replay_complete`);
  assert.deepEqual(JSON.parse(mock.calls[0].init.body).p_result, { status: 202, body: { turnId: "turn-1" } });
  await replayStore.release(input);
  assert.equal(mock.calls[1].url, `${endpoint}/rpc/paige_work_replay_release`);
  assert.equal(JSON.parse(mock.calls[1].init.body).p_ttl_seconds, undefined);
  await assert.rejects(() => replayStore.complete(input, { status: 500 }), TypeError);
  await assert.rejects(() => replayStore.complete(input, { status: 199 }), TypeError);
  // Bodyless 202/204 completions are valid original receipts.
  await replayStore.complete(input, { status: 202 });
  await replayStore.complete(input, { status: 204 });
});

test("recoverOutcome reads recorded results without mutating the store", async () => {
  const mock = mockFetch(() => rpcResponse({ outcome: "replay", result: { status: 202, body: { turnId: "turn-recovered" } }, payload_hash: "a".repeat(64) }));
  const { recoverOutcome } = createOriginalReplayPorts({ endpoint, serviceRoleKey: key, fetchImpl: mock.fetch });
  assert.deepEqual(await recoverOutcome(input), { status: 202, body: { turnId: "turn-recovered" } });
  assert.equal(mock.calls[0].url, `${endpoint}/rpc/paige_work_replay_read`);
  assert.equal(JSON.parse(mock.calls[0].init.body).p_ttl_seconds, undefined);
  const absent = mockFetch(() => rpcResponse({ outcome: "absent" }));
  const none = createOriginalReplayPorts({ endpoint, serviceRoleKey: key, fetchImpl: absent.fetch });
  assert.equal(await none.recoverOutcome(input), null);
  const corrupt = mockFetch(() => rpcResponse({ outcome: "replay", result: { status: 500 } }));
  await assert.rejects(() => createOriginalReplayPorts({ endpoint, serviceRoleKey: key, fetchImpl: corrupt.fetch }).recoverOutcome(input));
});

test("original binding resolver maps verified issuer/subject to the governed principal only", async () => {
  const scope = { organization: "org-1", project: "ask-paige", application: "ask-paige", environment: "preview" };
  const mock = mockFetch(() => rpcResponse({
    outcome: "bound",
    userId: "22222222-2222-4222-8222-222222222222",
    tenantId: "33333333-3333-4333-8333-333333333333",
    application: "ask-paige", organization: "org-1", project: "ask-paige", environment: "preview",
  }));
  const resolve = createOriginalBindingResolver({ endpoint, serviceRoleKey: key, fetchImpl: mock.fetch });
  const binding = await resolve({
    issuer: "https://cognito-idp.us-east-2.amazonaws.com/us-east-2_Pool",
    subject: "44444444-4444-4444-8444-444444444444",
    actorId: "actor-1",
    scope,
  });
  assert.equal(binding.userId, "22222222-2222-4222-8222-222222222222");
  assert.equal(binding.tenantId, "33333333-3333-4333-8333-333333333333");
  assert.equal(mock.calls[0].url, `${endpoint}/rpc/paige_hosted_identity_resolve`);
  const body = JSON.parse(mock.calls[0].init.body);
  assert.deepEqual(body, {
    p_issuer: "https://cognito-idp.us-east-2.amazonaws.com/us-east-2_Pool",
    p_subject: "44444444-4444-4444-8444-444444444444",
    p_cloud_actor_id: "actor-1",
    p_organization: "org-1", p_project: "ask-paige",
    p_application: "ask-paige", p_environment: "preview",
  });
  assert.equal(Object.hasOwn(body, "email"), false);

  const absent = createOriginalBindingResolver({
    endpoint, serviceRoleKey: key,
    fetchImpl: async () => rpcResponse({ outcome: "absent" }),
  });
  assert.equal(await absent({
    issuer: "https://cognito-idp.us-east-2.amazonaws.com/us-east-2_Pool",
    subject: "44444444-4444-4444-8444-444444444444", actorId: "actor-1", scope,
  }), null);
  assert.equal(await resolve({ issuer: "https://evil.test", subject: "44444444-4444-4444-8444-444444444444", actorId: "actor-1", scope }), null);
});

function byteStream(frames) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame));
      controller.close();
    },
  });
}

test("adapter records parse original id/data frames into bounded event records", async () => {
  const frames = [
    'id: evt-1\ndata: {"event":"turn.accepted","turnId":"t1"}\n\n',
    'id: evt-2\ndata: {"event":"turn.done","turnId":"t1"}\n\n',
  ];
  const records = [];
  for await (const record of createAdapterRecords({ bytes: byteStream(frames) })) records.push(record);
  assert.deepEqual(records, [
    { id: "evt-1", event: "turn.accepted", data: { event: "turn.accepted", turnId: "t1" } },
    { id: "evt-2", event: "turn.done", data: { event: "turn.done", turnId: "t1" } },
  ]);
});

test("adapter records honour an injected original event mapping and skip unmapped events", async () => {
  const records = [];
  for await (const record of createAdapterRecords({
    bytes: byteStream(['id: evt-1\ndata: {"result":"prior"}\n\n', 'id: evt-2\ndata: {"result":"final"}\n\n']),
    eventOf: payload => payload.result === "final" ? "turn.done" : null,
  })) records.push(record);
  assert.deepEqual(records, [{ id: "evt-2", event: "turn.done", data: { result: "final" } }]);
});

test("adapter records fail closed on malformed frames and stop on abort", async () => {
  for (const frame of [
    'data: {"event":"turn.done"}\n\n',
    'id: bad id\ndata: {}\n\n',
    'id: evt-1\ndata: not-json\n\n',
    'id: evt-1\ndata: {}\nextra: 1\n\n',
  ]) {
    await assert.rejects(async () => {
      for await (const _ of createAdapterRecords({ bytes: byteStream([frame]) })) { /* drain */ }
    });
  }
  const controller = new AbortController();
  controller.abort();
  let read = false;
  const bytes = new ReadableStream({
    pull() { read = true; },
  });
  for await (const _ of createAdapterRecords({ bytes, signal: controller.signal })) { /* none */ }
  assert.equal(read, false);
});

test("adapter records are pull-based and ignore an incomplete trailing frame", async () => {
  let produced = 0;
  const encoder = new TextEncoder();
  const bytes = new ReadableStream({
    pull(controller) {
      produced++;
      if (produced === 1) controller.enqueue(encoder.encode('id: evt-1\ndata: {"event":"turn.done"}\n\n'));
      else controller.enqueue(encoder.encode('id: evt-2\ndata: {'));
    },
  });
  const iterator = createAdapterRecords({ bytes })[Symbol.asyncIterator]();
  const first = await iterator.next();
  assert.equal(first.value.id, "evt-1");
  // ReadableStream prefetches one chunk by default; the adapter itself has
  // not parsed the incomplete trailing frame (no rejection before `return`).
  assert.ok(produced <= 2);
  await iterator.return();
});
