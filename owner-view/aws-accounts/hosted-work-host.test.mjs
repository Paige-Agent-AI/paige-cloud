import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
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
  const keyOf = ({ scope, actorId, sessionId, command, nonce }) =>
    [scope.organization, scope.project, scope.application, scope.environment, actorId, sessionId, command, nonce].join("\0");
  return {
    entries,
    async claim({ ttlSeconds, payloadHash, ...claimInput }) {
      const key = keyOf(claimInput);
      const existing = entries.get(key);
      if (existing && existing.expiresAt > nowSeconds) {
        if (existing.payloadHash !== payloadHash) return { state: "conflict" };
        return existing.result
          ? { state: "completed", ...existing.result, payloadHash: existing.payloadHash }
          : { state: "in_flight", payloadHash: existing.payloadHash };
      }
      entries.set(key, { expiresAt: nowSeconds + ttlSeconds, result: null, payloadHash });
      return { state: "claimed" };
    },
    async complete({ ttlSeconds, payloadHash, ...claimInput }, result) {
      entries.set(keyOf(claimInput), { expiresAt: nowSeconds + ttlSeconds, result, payloadHash });
    },
    async release({ payloadHash: _drop, ...claimInput }) {
      entries.delete(keyOf(claimInput));
    },
  };
}

function payloadHashOf(action) {
  return createHash("sha256").update(JSON.stringify(action)).digest("hex");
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
  assert.throws(() => createHostedWorkHost({ ...ports, secret, nonceTtlSeconds: 90000 }), TypeError);
  assert.throws(() => createHostedWorkHost({ ...ports, secret, clock: "now" }), TypeError);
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

test("signed ask_resume admits explicit confirmations and rejects malformed ones before dispatch", async () => {
  const { host, calls } = makeHost();
  const fp = `${"a".repeat(16)}:11111111-1111-4111-8111-111111111111`;
  const action = { command: "ask_resume", args: { chatId: "22222222-2222-4222-8222-222222222222", confirmations: [fp] } };
  const response = await host(commandRequest({ context, action, nonce: "nonce-approval-1" }));
  assert.equal(response.status, 202);
  assert.equal(calls.dispatch.length, 1);
  assert.deepEqual(calls.dispatch[0].action, action);
  const bad = await host(commandRequest({
    context,
    action: { command: "ask_resume", args: { chatId: "22222222-2222-4222-8222-222222222222", confirmations: ["bogus"] } },
    nonce: "nonce-approval-2",
  }));
  assert.equal(bad.status, 400);
  assert.equal(calls.dispatch.length, 1);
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

test("lease denial is an opaque 404 and dispatch faults are uncertain outcomes retaining the claim", async () => {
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
  assert.deepEqual(await first.json(), { error: "work_outcome_uncertain" });
  // The failed response must not permit a duplicate effect: the claim is
  // retained, the retry sees in-flight, and dispatch is never re-entered.
  const retry = await flaky.host(commandRequest(send));
  assert.equal(retry.status, 409);
  assert.equal(attempts, 1);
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

test("nonce reuse with different args conflicts instead of silently replaying", async () => {
  const { host, calls } = makeHost();
  const first = { context, action: { command: "ask_send", args: { chatId: "chat-1", message: "first" } }, nonce: "bind-1" };
  assert.equal((await host(commandRequest(first))).status, 202);
  const changed = { context, action: { command: "ask_send", args: { chatId: "chat-1", message: "different" } }, nonce: "bind-1" };
  const conflict = await host(commandRequest(changed));
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), { error: "work_nonce_conflict" });
  // A different session is a different claim namespace: its own dispatch
  // runs instead of replaying the first session's result across sessions.
  const otherSession = { ...first, context: { ...context, sessionId: "session-2" } };
  assert.equal((await host(commandRequest(otherSession))).status, 202);
  assert.equal(calls.dispatch.length, 2);
});

test("complete faults retry internally and never mask a succeeded dispatch", async () => {
  const store = memoryReplayStore();
  let completeAttempts = 0;
  const flakyStore = {
    claim: input => store.claim(input),
    release: input => store.release(input),
    complete: async (input, result) => {
      completeAttempts++;
      if (completeAttempts === 1) throw new Error("transient store fault");
      return store.complete(input, result);
    },
  };
  const { host, calls } = makeHost({ replayStore: flakyStore });
  const send = { context, action: { command: "ask_send", args: { chatId: null, message: "hi" } }, nonce: "complete-1" };
  const first = await host(commandRequest(send));
  assert.equal(first.status, 202);
  assert.deepEqual(await first.json(), { turnId: "turn-1" });
  // Completion landed on internal retry: duplicate replays, no re-dispatch.
  assert.equal((await host(commandRequest(send))).status, 202);
  assert.equal(calls.dispatch.length, 1);

  const deadStore = {
    claim: input => store.claim(input),
    release: input => store.release(input),
    complete: async () => { throw new Error("store down"); },
  };
  const dead = makeHost({ replayStore: deadStore });
  const send2 = { ...send, nonce: "complete-2" };
  const survived = await dead.host(commandRequest(send2));
  assert.equal(survived.status, 202);
  assert.deepEqual(await survived.json(), { turnId: "turn-1" });
  // Claim deliberately retained (never released after success): an
  // immediate same-nonce retry sees in-flight until TTL, not a duplicate.
  const retry = await dead.host(commandRequest(send2));
  assert.equal(retry.status, 409);
  assert.equal(dead.calls.dispatch.length, 1);
});

test("corrupt non-2xx completions are never replayed; unknown claim states are 503", async () => {
  const store = memoryReplayStore();
  const action = { command: "ask_send", args: { chatId: null, message: "hi" } };
  const claimInput = {
    scope: context.scope, actorId: context.actorId, sessionId: context.sessionId,
    command: "ask_send", nonce: "corrupt-1", payloadHash: payloadHashOf(action),
  };
  await store.claim({ ...claimInput, ttlSeconds: 600 });
  await store.complete({ ...claimInput, ttlSeconds: 600 }, { status: 500, body: { error: "stored_failure" } });
  const { host, calls } = makeHost({ replayStore: store });
  const send = { context, action, nonce: "corrupt-1" };
  const replayed = await host(commandRequest(send));
  assert.equal(replayed.status, 503);
  assert.deepEqual(await replayed.json(), { error: "work_unavailable" });
  assert.equal(calls.dispatch.length, 0);
  // Corrupt entry was released: a fresh attempt dispatches normally.
  assert.equal((await host(commandRequest(send))).status, 202);
  assert.equal(calls.dispatch.length, 1);

  const bogus = makeHost({
    replayStore: {
      claim: async () => ({ state: "bogus" }),
      complete: async () => {},
      release: async () => {},
    },
  });
  assert.equal((await bogus.host(commandRequest(send))).status, 503);
  assert.equal(bogus.calls.dispatch.length, 0);
});

test("release faults never mask a forwarded non-2xx result", async () => {
  const store = memoryReplayStore();
  const throwingReleaseStore = {
    claim: input => store.claim(input),
    complete: (input, result) => store.complete(input, result),
    release: async () => { throw new Error("release fault"); },
  };
  const { host } = makeHost({
    replayStore: throwingReleaseStore,
    dispatchWork: async () => ({ status: 500, body: { error: "original_failure" } }),
  });
  const cancel = { context, action: { command: "ask_cancel", args: { turnId: "turn-1" } }, nonce: "rel-1" };
  const response = await host(commandRequest(cancel));
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "original_failure" });
});

test("a throwing clock answers 401 instead of escaping the handler", async () => {
  const { host, calls } = makeHost({ options: { clock: () => { throw new Error("clock fault"); } } });
  const body = { context, action: { command: "ask_status", args: {} }, nonce: null };
  assert.equal((await host(commandRequest(body))).status, 401);
  assert.equal(calls.dispatch.length, 0);
});

test("invalid UTF-8 bodies are 400, distinct from oversize 413", async () => {
  const { host } = makeHost();
  const invalid = new Request("https://work.example.test/commands", {
    method: "POST",
    headers: {
      "x-paige-work-timestamp": String(nowSeconds),
      "x-paige-work-signature": "0".repeat(64),
    },
    body: new Uint8Array([0xff, 0xfe, 0xfd]),
  });
  assert.equal((await host(invalid)).status, 400);
});

test("SSE production is pull-based: nothing is produced ahead of demand", async () => {
  let produced = 0;
  const { host } = makeHost({
    openWorkEvents: async () => (async function* () {
      for (let i = 1; i <= 50; i++) {
        produced++;
        yield { id: `evt-${i}`, event: "turn.tick", data: { i } };
      }
    })(),
  });
  const response = await host(eventsRequest({ context, cursor: null }));
  assert.equal(response.status, 200);
  for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve));
  assert.ok(produced <= 1, `produced ${produced} records with no consumer demand`);
  const text = await readStreamText(response);
  assert.equal(produced, 50);
  assert.match(text, /id: evt-50/);
});

test("consumer cancel stops the upstream iterator before releasing the lease", async () => {
  const order = [];
  let waiting = false;
  const { host } = makeHost({
    acquireLease: async () => ({ release: async () => { order.push("lease-released"); } }),
    openWorkEvents: async ({ signal }) => (async function* () {
      try {
        yield { id: "evt-1", event: "turn.accepted", data: {} };
        waiting = true;
        await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
      } finally {
        order.push("iterator-stopped");
      }
    })(),
  });
  const response = await host(eventsRequest({ context, cursor: null }));
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (!text.includes("evt-1")) {
    const part = await reader.read();
    if (part.done) break;
    text += decoder.decode(part.value, { stream: true });
  }
  for (let i = 0; i < 100 && !waiting; i++) await new Promise(resolve => setImmediate(resolve));
  assert.ok(waiting);
  await reader.cancel();
  assert.deepEqual(order, ["iterator-stopped", "lease-released"]);
});

test("uncertain outcomes recover the recorded result by nonce+payloadHash without re-dispatching", async () => {
  const recorded = new Map();
  let dispatches = 0;
  const host = createHostedWorkHost({
    secret,
    clock,
    acquireLease: async () => ({}),
    dispatchWork: async ({ nonce }) => {
      dispatches++;
      // The effect lands downstream, then the response is lost.
      recorded.set(nonce, { status: 202, body: { turnId: "turn-recovered" } });
      throw new Error("response lost after effect");
    },
    openWorkEvents: async () => [],
    replayStore: memoryReplayStore(),
    recoverOutcome: async ({ nonce, payloadHash }) =>
      payloadHash ? (recorded.get(nonce) ?? null) : null,
  });
  const send = { context, action: { command: "ask_send", args: { chatId: null, message: "hi" } }, nonce: "uncertain-1" };
  const first = await host(commandRequest(send));
  assert.equal(first.status, 503);
  assert.deepEqual(await first.json(), { error: "work_outcome_uncertain" });
  // Same-payload retry resolves the recorded outcome; no second dispatch.
  const retry = await host(commandRequest(send));
  assert.equal(retry.status, 202);
  assert.deepEqual(await retry.json(), { turnId: "turn-recovered" });
  assert.equal(dispatches, 1);
  // Recovery completed the claim: further retries replay without dispatch.
  assert.equal((await host(commandRequest(send))).status, 202);
  assert.equal(dispatches, 1);
});

function duckSignal() {
  const listeners = new Set();
  return {
    aborted: false,
    addEventListener(type, fn) { if (type === "abort") listeners.add(fn); },
    removeEventListener(type, fn) { if (type === "abort") listeners.delete(fn); },
    abort() {
      this.aborted = true;
      for (const fn of [...listeners]) fn();
      listeners.clear();
    },
  };
}

function signedFakeRequest(payloadObject, signal) {
  const raw = JSON.stringify(payloadObject);
  return {
    url: "https://work.example.test/commands",
    method: "POST",
    headers: new Headers({
      "x-paige-work-timestamp": String(nowSeconds),
      "x-paige-work-signature": sign(`POST /commands\0${raw}`),
    }),
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(raw));
        controller.close();
      },
    }),
    signal,
  };
}

test("duck-typed lease and request signals combine without rejection and propagate withdrawal", async () => {
  // Lease signal duck (POST): dispatch receives a real AbortSignal that
  // mirrors the duck's abort.
  const leaseDuck = duckSignal();
  let dispatchSawRealSignal = false;
  let abortedAfterDuckAbort = null;
  const leaseHost = makeHost({
    acquireLease: async () => ({ signal: leaseDuck, release: async () => {} }),
    dispatchWork: async ({ signal }) => {
      dispatchSawRealSignal = signal instanceof AbortSignal;
      leaseDuck.abort();
      abortedAfterDuckAbort = signal.aborted;
      return { status: 202, body: { turnId: "turn-1" } };
    },
  });
  const leaseSend = { context, action: { command: "ask_send", args: { chatId: null, message: "hi" } }, nonce: "duck-lease" };
  assert.equal((await leaseHost.host(commandRequest(leaseSend))).status, 202);
  assert.equal(dispatchSawRealSignal, true);
  assert.equal(abortedAfterDuckAbort, true);

  // Request signal duck (POST): pre-aborted duck answers opaque 404 before
  // lease/dispatch, never a rejected handler.
  const requestDuck = duckSignal();
  requestDuck.aborted = true;
  const { host, calls } = makeHost();
  const statusBody = { context, action: { command: "ask_status", args: {} }, nonce: null };
  assert.equal((await host(signedFakeRequest(statusBody, requestDuck))).status, 404);
  assert.equal(calls.dispatch.length, 0);

  // Request signal duck (GET /events): valid signed payload over a duck
  // signal streams normally; aborting the duck ends the feed.
  const eventsDuck = duckSignal();
  const eventsHost = makeHost({
    openWorkEvents: async ({ signal }) => (async function* () {
      yield { id: "evt-1", event: "turn.accepted", data: {} };
      await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
      yield { id: "evt-2", event: "turn.done", data: {} };
    })(),
  });
  const eventsReq = eventsRequest({ context, cursor: null });
  const fakeEventsReq = {
    url: eventsReq.url, method: "GET", headers: eventsReq.headers, body: null, signal: eventsDuck,
  };
  const response = await eventsHost.host(fakeEventsReq);
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (!text.includes("evt-1")) {
    const part = await reader.read();
    if (part.done) break;
    text += decoder.decode(part.value, { stream: true });
  }
  assert.match(text, /evt-1/);
  eventsDuck.abort();
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    text += decoder.decode(part.value, { stream: true });
  }
  assert.doesNotMatch(text, /evt-2/);
});

test("serialization failure stops the iterator before releasing the lease", async () => {
  const order = [];
  const { host } = makeHost({
    acquireLease: async () => ({ release: async () => { order.push("lease-released"); } }),
    openWorkEvents: async () => (async function* () {
      try {
        yield { id: "evt-1", event: "turn.tick", data: { big: 10n } };
      } finally {
        order.push("iterator-stopped");
      }
    })(),
  });
  const response = await host(eventsRequest({ context, cursor: null }));
  assert.equal(response.status, 200);
  await readStreamText(response);
  assert.deepEqual(order, ["iterator-stopped", "lease-released"]);
});

test("cancel while next() is pending returns the iterator exactly once, before lease release", async () => {
  const order = [];
  let returnCalls = 0;
  let releaseNext;
  const pending = new Promise(resolve => { releaseNext = resolve; });
  const iterator = {
    next: () => pending.then(() => ({ done: false, value: { id: "evt-9", event: "turn.tick", data: {} } })),
    return: async () => {
      returnCalls++;
      order.push("iterator-return");
      releaseNext();
      return { done: true };
    },
  };
  const { host } = makeHost({
    acquireLease: async () => ({ release: async () => { order.push("lease-released"); } }),
    openWorkEvents: async () => ({
      [Symbol.asyncIterator]() { return iterator; },
    }),
  });
  const response = await host(eventsRequest({ context, cursor: null }));
  const reader = response.body.getReader();
  const first = await reader.read(); // ready frame; next pull stays pending
  assert.match(new TextDecoder().decode(first.value), /ready/);
  const pendingRead = reader.read();
  for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve));
  await reader.cancel();
  const tail = await pendingRead;
  assert.equal(tail.done, true);
  assert.equal(returnCalls, 1);
  assert.deepEqual(order, ["iterator-return", "lease-released"]);
});

test("no ready frame is emitted after a pre-aborted lease signal", async () => {
  const aborted = new AbortController();
  aborted.abort();
  let releases = 0;
  const { host } = makeHost({
    acquireLease: async () => ({ signal: aborted.signal, release: async () => { releases++; } }),
  });
  const response = await host(eventsRequest({ context, cursor: null }));
  assert.equal(response.status, 200);
  const text = await readStreamText(response);
  assert.equal(text, "");
  assert.equal(releases, 1);
});

test("legacy in-flight entries without payloadHash conflict and never consult recoverOutcome", async () => {
  let recoverConsulted = false;
  const legacyStore = {
    claim: async () => ({ state: "in_flight" }),
    complete: async () => {},
    release: async () => {},
  };
  const host = createHostedWorkHost({
    secret,
    clock,
    acquireLease: async () => ({}),
    dispatchWork: async () => ({ status: 202, body: { turnId: "turn-1" } }),
    openWorkEvents: async () => [],
    replayStore: legacyStore,
    recoverOutcome: async () => { recoverConsulted = true; return { status: 202, body: { turnId: "foreign" } }; },
  });
  const send = { context, action: { command: "ask_send", args: { chatId: null, message: "hi" } }, nonce: "legacy-1" };
  const response = await host(commandRequest(send));
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "work_nonce_conflict" });
  assert.equal(recoverConsulted, false);
});

test("a throwing iterator factory answers sanitized 503 and releases the lease", async () => {
  let releases = 0;
  const throwingFeed = {};
  Object.defineProperty(throwingFeed, Symbol.asyncIterator, {
    get() { throw new Error("iterator factory fault"); },
  });
  const { host } = makeHost({
    acquireLease: async () => ({ release: async () => { releases++; } }),
    openWorkEvents: async () => throwingFeed,
  });
  const response = await host(eventsRequest({ context, cursor: null }));
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "work_unavailable" });
  assert.equal(releases, 1);
});

test("signals with throwing aborted getters are treated as absent, never a rejection", async () => {
  const hostile = {
    get aborted() { throw new Error("unreadable aborted"); },
    addEventListener() {},
    removeEventListener() {},
  };
  let releases = 0;
  const { host } = makeHost({
    acquireLease: async () => ({ signal: hostile, release: async () => { releases++; } }),
  });
  const send = { context, action: { command: "ask_send", args: { chatId: null, message: "hi" } }, nonce: "hostile-signal" };
  assert.equal((await host(commandRequest(send))).status, 202);
  assert.equal(releases, 1);
  const eventsResponse = await host(eventsRequest({ context, cursor: null }));
  assert.equal(eventsResponse.status, 200);
  await readStreamText(eventsResponse);
  assert.equal(releases, 2);
});

test("throwing next/addEventListener getters degrade to absent signals and sanitized 503", async () => {
  const hostileGetterSignal = { aborted: false };
  Object.defineProperty(hostileGetterSignal, "addEventListener", {
    get() { throw new Error("unreadable addEventListener"); },
  });
  hostileGetterSignal.removeEventListener = () => {};
  let releases = 0;
  const { host } = makeHost({
    acquireLease: async () => ({ signal: hostileGetterSignal, release: async () => { releases++; } }),
    openWorkEvents: async () => {
      const badIterator = {};
      Object.defineProperty(badIterator, "next", {
        get() { throw new Error("unreadable next"); },
      });
      return { [Symbol.asyncIterator]() { return badIterator; } };
    },
  });
  const send = { context, action: { command: "ask_send", args: { chatId: null, message: "hi" } }, nonce: "hostile-getters" };
  assert.equal((await host(commandRequest(send))).status, 202);
  const eventsResponse = await host(eventsRequest({ context, cursor: null }));
  assert.equal(eventsResponse.status, 503);
  assert.deepEqual(await eventsResponse.json(), { error: "work_unavailable" });
  assert.equal(releases, 2);
});

test("unknown routes and query strings are refused without touching ports", async () => {
  const { host, calls } = makeHost();
  assert.equal((await host(new Request("https://work.example.test/nope"))).status, 404);
  assert.equal((await host(new Request("https://work.example.test/commands?x=1", { method: "POST", body: "{}" }))).status, 400);
  assert.equal(calls.dispatch.length + calls.events.length, 0);
});
