import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { createHostedWorkHost } from "./hosted-work-host.mjs";
import { createHttpWorkPorts } from "./hosted-work-client.mjs";

const secret = "0123456789abcdef0123456789abcdef-test-secret";
const NOW = 1_700_000_000;
let nowSeconds = NOW;
const clock = () => new Date(nowSeconds * 1000);

const context = {
  scope: {
    organization: "10000000-0000-4000-8000-000000000001",
    project: "ask-paige",
    application: "ask-paige",
    environment: "preview",
  },
  actorId: "actor-1",
  sessionId: "session-1",
};

function sign(material, timestamp = String(nowSeconds)) {
  return createHmac("sha256", Buffer.from(secret))
    .update(material + "\0" + timestamp).digest("hex");
}

// Qualification-only in-memory replay store. Production composition must
// inject a store backed by the original durable Work store.
function memoryReplayStore() {
  const entries = new Map();
  const keyOf = ({ scope, actorId, command, nonce }) =>
    [scope.organization, scope.project, scope.application, scope.environment, actorId, command, nonce].join("\0");
  return {
    entries,
    async claim({ ttlSeconds, ...claimInput }) {
      const key = keyOf(claimInput);
      const existing = entries.get(key);
      if (existing && existing.expiresAt > nowSeconds) {
        return existing.result ? { state: "completed", ...existing.result } : { state: "in_flight" };
      }
      entries.set(key, { expiresAt: nowSeconds + ttlSeconds, result: null });
      return { state: "claimed" };
    },
    async complete({ ttlSeconds, ...claimInput }, result) {
      entries.set(keyOf(claimInput), { expiresAt: nowSeconds + ttlSeconds, result });
    },
    async release(claimInput) {
      entries.delete(keyOf(claimInput));
    },
  };
}

function makeHost(overrides = {}) {
  const calls = { dispatch: [], events: [], leases: 0, releases: 0 };
  const host = createHostedWorkHost({
    secret,
    clock,
    acquireLease: overrides.acquireLease ?? (async () => {
      calls.leases++;
      return { release: async () => { calls.releases++; } };
    }),
    dispatchWork: overrides.dispatchWork ?? (async input => {
      calls.dispatch.push(input);
      return { status: 202, body: { turnId: "turn-1" } };
    }),
    openWorkEvents: overrides.openWorkEvents ?? (async input => {
      calls.events.push(input);
      return (async function* () {
        yield { id: "evt-1", event: "turn.accepted", data: { turnId: "turn-1" } };
        yield { id: "evt-2", event: "turn.done", data: "complete" };
      })();
    }),
    replayStore: overrides.replayStore ?? memoryReplayStore(),
    ...(overrides.options ?? {}),
  });
  return { host, calls };
}

function commandRequest(bodyObject, { signed = true, timestamp = String(nowSeconds), rawBody } = {}) {
  const raw = rawBody ?? JSON.stringify(bodyObject);
  return new Request("https://work.example.test/commands", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-paige-work-timestamp": timestamp,
      "x-paige-work-signature": signed ? sign(`POST /commands\0${raw}`, timestamp) : "0".repeat(64),
    },
    body: raw,
  });
}

function eventsRequest(payloadObject, { signed = true, timestamp = String(nowSeconds), lastEventId, payloadHeader } = {}) {
  const payloadText = JSON.stringify(payloadObject);
  return new Request("https://work.example.test/events", {
    headers: {
      "x-paige-work-timestamp": timestamp,
      "x-paige-work-signature": signed ? sign(`GET /events\0${payloadText}`, timestamp) : "0".repeat(64),
      "x-paige-work-payload": payloadHeader ?? Buffer.from(payloadText, "utf8").toString("base64url"),
      ...(lastEventId ? { "last-event-id": lastEventId } : {}),
    },
  });
}

async function readStreamText(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    text += decoder.decode(part.value, { stream: true });
  }
  return text;
}

test("constructor fails closed without ports, replay store, or a coherent window/TTL", () => {
  const ports = {
    acquireLease: async () => ({}),
    dispatchWork: async () => ({ status: 200, body: {} }),
    openWorkEvents: async () => [],
    replayStore: memoryReplayStore(),
  };
  assert.throws(() => createHostedWorkHost({ ...ports, secret: "short" }), TypeError);
  assert.throws(() => createHostedWorkHost({ ...ports, secret, dispatchWork: null }), TypeError);
  assert.throws(() => createHostedWorkHost({ ...ports, secret, replayStore: null }), TypeError);
  assert.throws(() => createHostedWorkHost({ ...ports, secret, nonceTtlSeconds: 10 }), TypeError);
});

test("POST authenticates over the raw body, leases, and dispatches ask_send once", async () => {
  const { host, calls } = makeHost();
  const action = { command: "ask_send", args: { chatId: null, message: "hello" } };
  const response = await host(commandRequest({ context, action, nonce: "nonce-1" }));
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { turnId: "turn-1" });
  assert.equal(calls.dispatch.length, 1);
  assert.deepEqual(calls.dispatch[0].context, context);
  assert.deepEqual(calls.dispatch[0].action, action);
  assert.equal(calls.dispatch[0].nonce, "nonce-1");
  assert.ok(calls.dispatch[0].lease);
  assert.ok(calls.dispatch[0].signal instanceof AbortSignal);
  assert.equal(calls.releases, 1);
});

test("bad signature, expired timestamp, and tampered body never reach dispatch", async () => {
  const { host, calls } = makeHost();
  const body = { context, action: { command: "ask_status", args: {} }, nonce: null };
  assert.equal((await host(commandRequest(body, { signed: false }))).status, 401);
  assert.equal((await host(commandRequest(body, { timestamp: String(NOW - 3600) }))).status, 401);
  assert.equal((await host(commandRequest(body, { timestamp: String(NOW + 3600) }))).status, 401);
  // signature is over the original body, not the tampered raw text
  const goodRaw = JSON.stringify(body);
  const forged = new Request("https://work.example.test/commands", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-paige-work-timestamp": String(nowSeconds),
      "x-paige-work-signature": sign(`POST /commands\0${goodRaw}`),
    },
    body: JSON.stringify({ ...body, context: { ...context, actorId: "actor-2" } }),
  });
  assert.equal((await host(forged)).status, 401);
  assert.equal(calls.dispatch.length, 0);
});

test("malformed envelopes, unknown commands, and unadmitted args are 400 before lease/dispatch", async () => {
  const { host, calls } = makeHost();
  const bads = [
    { context, action: { command: "chat_new", args: {} }, nonce: "n-1" },
    { context, action: { command: "ask_send", args: { chatId: "c-1", message: "hi", extra: 1 } }, nonce: "n-2" },
    { context, action: { command: "ask_send", args: { chatId: "c-1", message: "  " } }, nonce: "n-3" },
    { context, action: { command: "ask_send", args: { chatId: "bad id!", message: "hi" } }, nonce: "n-4" },
    { context: { ...context, sessionId: undefined }, action: { command: "ask_status", args: {} }, nonce: null },
    { context, action: { command: "ask_send", args: { chatId: null, message: "hi" } }, nonce: null },
    { context, action: { command: "ask_send", args: { chatId: null, message: "hi" } }, nonce: "bad nonce!" },
  ];
  for (const body of bads) {
    assert.equal((await host(commandRequest(body))).status, 400, JSON.stringify(body.action));
  }
  assert.equal((await host(commandRequest(null, { rawBody: "{not json" }))).status, 400);
  assert.equal(calls.dispatch.length, 0);
  assert.equal(calls.leases, 0);
});

test("lease denial is an opaque 404 and dispatch faults are sanitized 503s with claim release", async () => {
  const denied = makeHost({ acquireLease: async () => null });
  const body = { context, action: { command: "chat_list", args: {} }, nonce: null };
  const deniedResponse = await denied.host(commandRequest(body));
  assert.equal(deniedResponse.status, 404);
  assert.equal(denied.calls.dispatch.length, 0);

  let attempts = 0;
  const flaky = makeHost({
    dispatchWork: async () => {
      attempts++;
      if (attempts === 1) throw new Error("upstream secret detail");
      return { status: 202, body: { turnId: "turn-retry" } };
    },
  });
  const send = { context, action: { command: "ask_send", args: { chatId: null, message: "hi" } }, nonce: "retry-1" };
  const first = await flaky.host(commandRequest(send));
  assert.equal(first.status, 503);
  assert.deepEqual(await first.json(), { error: "work_unavailable" });
  const retry = await flaky.host(commandRequest(send));
  assert.equal(retry.status, 202);
  assert.deepEqual(await retry.json(), { turnId: "turn-retry" });
});

test("completed nonce replays its stored result; an in-flight duplicate is 409", async () => {
  const { host, calls } = makeHost();
  const send = { context, action: { command: "ask_send", args: { chatId: "chat-1", message: "hi" } }, nonce: "dup-1" };
  assert.equal((await host(commandRequest(send))).status, 202);
  const replay = await host(commandRequest(send));
  assert.equal(replay.status, 202);
  assert.deepEqual(await replay.json(), { turnId: "turn-1" });
  assert.equal(calls.dispatch.length, 1);

  let releaseDispatch;
  const gate = new Promise(resolve => { releaseDispatch = resolve; });
  const slowDispatches = [];
  const slow = makeHost({
    dispatchWork: async input => {
      slowDispatches.push(input);
      await gate;
      return { status: 202, body: { turnId: "turn-slow" } };
    },
  });
  const inFlight = { ...send, nonce: "dup-2" };
  const firstPromise = slow.host(commandRequest(inFlight));
  // Wait until the first request has claimed the nonce and entered dispatch.
  for (let i = 0; i < 100 && slowDispatches.length === 0; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(slowDispatches.length, 1);
  const duplicate = await slow.host(commandRequest(inFlight));
  assert.equal(duplicate.status, 409);
  releaseDispatch();
  assert.equal((await firstPromise).status, 202);
  assert.equal(slowDispatches.length, 1);
});

test("non-2xx dispatch results forward but release the nonce for retry; 204 stays bodyless", async () => {
  let attempts = 0;
  const { host } = makeHost({
    dispatchWork: async () => {
      attempts++;
      return attempts === 1
        ? { status: 500, body: { error: "original_failure" } }
        : { status: 204 };
    },
  });
  const cancel = { context, action: { command: "ask_cancel", args: { turnId: "turn-1" } }, nonce: "cancel-1" };
  const first = await host(commandRequest(cancel));
  assert.equal(first.status, 500);
  assert.deepEqual(await first.json(), { error: "original_failure" });
  const retry = await host(commandRequest(cancel));
  assert.equal(retry.status, 204);
  assert.equal(await retry.text(), "");
});

test("GET /events verifies the signed payload header, emits ready first, then original events", async () => {
  const { host, calls } = makeHost();
  const response = await host(eventsRequest({ context, cursor: "evt-0" }, { lastEventId: "evt-0" }));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/event-stream/);
  const text = await readStreamText(response);
  assert.equal(text,
    "event: ready\ndata: {}\n\n" +
    "id: evt-1\nevent: turn.accepted\ndata: {\"turnId\":\"turn-1\"}\n\n" +
    "id: evt-2\nevent: turn.done\ndata: complete\n\n");
  assert.equal(calls.events.length, 1);
  assert.equal(calls.events[0].cursor, "evt-0");
  assert.deepEqual(calls.events[0].context, context);
  assert.equal(calls.releases, 1);
});

test("GET /events rejects missing/tampered payloads, cursor mismatch, and lease denial", async () => {
  const { host, calls } = makeHost();
  assert.equal((await host(eventsRequest({ context, cursor: null }, { signed: false }))).status, 401);
  const noHeader = new Request("https://work.example.test/events", {
    headers: {
      "x-paige-work-timestamp": String(nowSeconds),
      "x-paige-work-signature": sign(`GET /events\0${JSON.stringify({ context, cursor: null })}`),
    },
  });
  assert.equal((await host(noHeader)).status, 401);
  // Signature covers a different payload than the header carries.
  const forged = eventsRequest({ context, cursor: null }, {
    payloadHeader: Buffer.from(JSON.stringify({ context: { ...context, actorId: "actor-2" }, cursor: null }), "utf8").toString("base64url"),
  });
  assert.equal((await host(forged)).status, 401);
  assert.equal((await host(eventsRequest({ context, cursor: "evt-1" }, { lastEventId: "evt-9" }))).status, 400);
  assert.equal((await host(eventsRequest({ context, cursor: "bad cursor!" }))).status, 400);
  assert.equal(calls.events.length, 0);

  const denied = makeHost({ acquireLease: async () => null });
  assert.equal((await denied.host(eventsRequest({ context, cursor: null }))).status, 404);
  assert.equal(denied.calls.events.length, 0);
});

test("an invalid event record fails closed: ready only, stream ends, lease released", async () => {
  const { host, calls } = makeHost({
    openWorkEvents: async () => (async function* () {
      yield { id: "bad id with spaces", event: "turn.done", data: {} };
      yield { id: "evt-2", event: "turn.done", data: {} };
    })(),
  });
  const response = await host(eventsRequest({ context, cursor: null }));
  assert.equal(response.status, 200);
  assert.equal(await readStreamText(response), "event: ready\ndata: {}\n\n");
  assert.equal(calls.releases, 1);
});

test("client and host interoperate end-to-end over commands and events", async () => {
  const { host, calls } = makeHost();
  const ports = createHttpWorkPorts({
    endpoint: "https://work.example.test",
    secret,
    clock,
    fetchImpl: async (url, init) => host(new Request(url, init)),
  });
  const invoked = await ports.invokeOriginal(
    context,
    { command: "ask_send", args: { chatId: null, message: "hello" } },
    "nonce-e2e",
  );
  assert.deepEqual(invoked, { status: 202, body: { turnId: "turn-1" } });

  const stream = await ports.openOriginalEvents(context, "evt-0");
  assert.ok(stream instanceof ReadableStream);
  let text = "";
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    text += decoder.decode(part.value, { stream: true });
    if (text.includes("turn.done")) { await reader.cancel(); break; }
  }
  assert.match(text, /event: ready/);
  assert.match(text, /id: evt-2/);
  assert.equal(calls.events[0].cursor, "evt-0");
});

test("unknown routes and query strings are refused without touching ports", async () => {
  const { host, calls } = makeHost();
  assert.equal((await host(new Request("https://work.example.test/nope"))).status, 404);
  assert.equal((await host(new Request("https://work.example.test/commands?x=1", { method: "POST", body: "{}" }))).status, 400);
  assert.equal(calls.dispatch.length + calls.events.length, 0);
});
