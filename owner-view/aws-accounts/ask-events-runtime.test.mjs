import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import test from "node:test";
import {
  askEventsOrigin, askEventsPath, askTerminalStates, createAskEventsIdentity, createAskEventsRuntime,
  formatAskSseFrame, parseAskEventsRequest,
} from "./ask-events-runtime.mjs";
import { askIdentityConfig, askProductionOrigin, askOwnerCognito, askProductionScope } from "./ask-owner-session.mjs";

const edgeKey = "local-only-ask-events-edge-key-0123456789abcdef";
const fingerprintKey = "local-only-ask-events-session-key-0123456789";
const token = "header.payload.signature";
const ownerEmail = "paigeagentai@gmail.com";
const actor = "45454545-4545-4545-8545-454545454545";
const chatId = "11111111-1111-4111-8111-111111111111";
const turnId = "22222222-2222-4222-8222-222222222222";
const rowId = "33333333-3333-4333-8333-333333333333";
const issuer = "https://cognito-idp.us-east-2.amazonaws.com/us-east-2_7GELbwTCI";
const subject = "81eb55c0-5091-70c1-1444-fe9554718075";

function eventsEvent(overrides = {}) {
  const query = overrides.query ?? `chat_id=${chatId}&intent_id=${turnId}`;
  const headers = {
    origin: askEventsOrigin,
    "x-paige-cloud-hosted-origin": askEventsOrigin,
    "x-paige-cloud-conversation-edge": edgeKey,
    cookie: `__Host-ask-owner-session=${token}`,
    ...(overrides.headers ?? {}),
  };
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) delete headers[key];
  }
  return {
    version: "2.0",
    rawPath: overrides.rawPath ?? askEventsPath,
    rawQueryString: query,
    headers,
    requestContext: { http: { method: overrides.method ?? "GET" } },
    ...(overrides.cookies ? { cookies: overrides.cookies } : {}),
    ...(overrides.body !== undefined ? { body: overrides.body } : {}),
  };
}

function identityFixture(overrides = {}) {
  const denials = [];
  const env = {
    ASK_CONVERSATION_EDGE_KEY: edgeKey,
    ASK_OWNER_SESSION_FINGERPRINT_KEY: fingerprintKey,
    ASK_OWNER_EMAIL: ownerEmail,
    ...(overrides.env ?? {}),
  };
  const identity = createAskEventsIdentity({
    env,
    dependencies: {
      identity: overrides.identity ?? {
        verify: async value => value === token ? { issuer, subject, email: ownerEmail } : null,
      },
      records: overrides.records ?? {
        findIdentity: async ({ issuer: iss, subject: sub }) => {
          assert.equal(iss, issuer);
          assert.equal(sub, subject);
          return actor;
        },
        readApplications: async (who, organization, project) => {
          assert.equal(who, actor);
          assert.equal(organization, "e5e8967a-215f-4716-8daa-3b6346e08c0d");
          assert.equal(project, "ask-paige");
          return [{ id: "ask-paige", environments: ["preview", "production"] }];
        },
      },
      reportDenial: reason => denials.push(reason),
    },
  });
  return { identity, denials };
}

test("parseAskEventsRequest enforces the fixed streaming route, edge and selector shape", () => {
  assert.equal(parseAskEventsRequest(eventsEvent(), { edgeKey }).ok, true);
  const ok = parseAskEventsRequest(eventsEvent({
    headers: { "last-event-id": "42" },
  }), { edgeKey });
  assert.deepEqual({ ok: ok.ok, chatId: ok.chatId, intentId: ok.intentId, cursor: ok.cursor },
    { ok: true, chatId, intentId: turnId, cursor: { kind: "seq", seq: 42 } });
  const terminal = parseAskEventsRequest(eventsEvent({ headers: { "last-event-id": rowId } }), { edgeKey });
  assert.deepEqual(terminal.cursor, { kind: "terminal", id: rowId });

  const cases = [
    [eventsEvent({ method: "POST" }), 404, "request_route"],
    [eventsEvent({ content: "x", rawPath: "/api/ask/v1/other" }), 404, "request_route"],
    [eventsEvent({ headers: { origin: "https://evil.example" } }), 403, "request_origin"],
    [eventsEvent({ headers: { "x-paige-cloud-hosted-origin": "https://evil.example" } }), 403, "hosted_origin"],
    [eventsEvent({ headers: { "x-paige-cloud-conversation-edge": undefined } }), 401, "edge_missing"],
    [eventsEvent({ headers: { "x-paige-cloud-conversation-edge": "0".repeat(edgeKey.length) } }), 403, "edge_invalid"],
    [eventsEvent({ query: `chat_id=${chatId}` }), 404, "query"],
    [eventsEvent({ query: `chat_id=${chatId}&intent_id=${turnId}&extra=1` }), 404, "query"],
    [eventsEvent({ query: "chat_id=bad&intent_id=" + turnId }), 404, "query"],
    [eventsEvent({ headers: { "last-event-id": "not-a-cursor" } }), 404, "cursor"],
    [eventsEvent({ headers: { "last-event-id": "-1" } }), 404, "cursor"],
    [eventsEvent({ body: "{}" }), 404, "request_route"],
  ];
  for (const [event, status, reason] of cases) {
    const parsed = parseAskEventsRequest(event, { edgeKey });
    assert.equal(parsed.ok, false);
    assert.equal(parsed.status, status);
    assert.equal(parsed.reason, reason);
  }
  assert.equal(parseAskEventsRequest(eventsEvent(), { edgeKey: "short" }).status, 503);
});

test("the function URL identity verifier binds the verified Ask owner to current production membership", async () => {
  const f = identityFixture();
  const decision = await f.identity.authorize(eventsEvent());
  assert.equal(decision.ok, true);
  assert.equal(decision.chatId, chatId);
  assert.equal(decision.intentId, turnId);
  assert.deepEqual(decision.cursor, { kind: "start", seq: 0 });
  assert.equal(decision.authority.productionActor, actor);
  assert.equal(decision.authority.productionScope, "e5e8967a-215f-4716-8daa-3b6346e08c0d/ask-paige/ask-paige/production");
  assert.equal(decision.authority.productionSession, createHash("sha256").update(token).digest("hex"));
  assert.equal(decision.authority.productionBrowserScope, createHmac("sha256", edgeKey)
    .update(JSON.stringify(["paige-cloud.conversation.browser-scope.v1", askEventsOrigin,
      decision.authority.productionScope, actor])).digest("hex"));
  assert.equal(JSON.stringify(decision).includes(token), false);
  assert.deepEqual(f.denials, []);
});

test("the identity verifier accepts the cookies-array-only function URL shape", async () => {
  // A synthetic Lambda function URL v2 event may carry the cookie only in the
  // parsed `cookies` array (no `headers.cookie`). Cloud's session port must
  // authorise that representation as well as the raw header form.
  const f = identityFixture();
  const decision = await f.identity.authorize(eventsEvent({
    cookies: [`__Host-ask-owner-session=${token}`],
    headers: { cookie: undefined },
  }));
  assert.equal(decision.ok, true);
  assert.equal(decision.authority.productionActor, actor);
  assert.deepEqual(f.denials, []);
});

test("the function URL identity verifier fails closed for anonymous, Cloud, foreign and revoked callers", async () => {
  const denied = async (fixture, event, status, reason) => {
    const decision = await fixture.identity.authorize(event);
    assert.equal(decision.ok, false);
    assert.equal(decision.status, status);
    assert.ok(fixture.denials.includes(reason), `expected denial reason ${reason}, got ${fixture.denials.join(",")}`);
  };
  await denied(identityFixture(), eventsEvent({ headers: { cookie: undefined } }), 401, "session_missing");
  await denied(identityFixture(), eventsEvent({ headers: { cookie: "__Host-paige_cloud_session=" + token } }),
    401, "session_missing");
  await denied(identityFixture(), eventsEvent({
    cookies: [`__Host-ask-owner-session=${token}`],
    headers: { cookie: `__Host-ask-owner-session=${token}; extra=1` },
  }), 403, "ambiguous_session_format");
  const wrongToken = identityFixture({ identity: { verify: async () => null } });
  await denied(wrongToken, eventsEvent({ headers: { cookie: "__Host-ask-owner-session=other.token.value" } }),
    403, "account_unavailable");
  const ineligible = identityFixture({
    identity: { verify: async () => ({ issuer, subject, email: "other@example.test" }) },
  });
  await denied(ineligible, eventsEvent(), 403, "account_unavailable");
  const revoked = identityFixture({
    records: {
      findIdentity: async () => actor,
      readApplications: async () => [{ id: "ask-paige", environments: ["preview"] }],
    },
  });
  await denied(revoked, eventsEvent(), 403, "application_access_denied");
  const lookupFailed = identityFixture({
    records: {
      findIdentity: async () => actor,
      readApplications: async () => { throw new Error("db down"); },
    },
  });
  await denied(lookupFailed, eventsEvent(), 503, "application_lookup");
  await denied(identityFixture(), eventsEvent({ headers: { "x-paige-cloud-conversation-edge": "0".repeat(edgeKey.length) } }),
    403, "edge_invalid");
});

test("formatAskSseFrame emits ordered delta cursors and assistant-row terminal cursors", () => {
  const delta = formatAskSseFrame({
    seq: 7, name: "ask-delta", data: { turn_id: turnId, chat_id: chatId, seq: 1, text: "Hel" },
  });
  assert.equal(delta, `id: 7\nevent: ask-delta\ndata: ${JSON.stringify({
    turn_id: turnId, chat_id: chatId, seq: 1, text: "Hel",
  })}\n\n`);
  for (const state of askTerminalStates) {
    const terminal = formatAskSseFrame({
      seq: 9, name: state,
      data: { role: "assistant", turn_id: rowId, thread_id: chatId, interactive_intent_id: turnId },
    });
    assert.match(terminal, new RegExp(`^id: ${rowId}\\nevent: ${state}\\ndata: `));
  }
  assert.equal(formatAskSseFrame({ seq: 1, name: "bad name", data: {} }), null);
  assert.equal(formatAskSseFrame({ seq: 1, name: "FINAL", data: { turn_id: "not-a-uuid" } }), null);
  assert.equal(formatAskSseFrame({ seq: -1, name: "ask-delta", data: {} }), null);
});

function mockStream() {
  const listeners = new Map();
  let ended = false;
  const stream = {
    writes: [],
    headers: {},
    statusCode: null,
    writableEnded: false,
    destroyed: false,
    write(chunk) {
      if (ended) throw new Error("write after end");
      stream.writes.push(String(chunk));
      stream.onwrite?.(String(chunk));
      return true;
    },
    end() {
      ended = true;
      stream.writableEnded = true;
    },
    on(name, handler) {
      const handlers = listeners.get(name) ?? [];
      handlers.push(handler);
      listeners.set(name, handlers);
    },
    emit(name) {
      for (const handler of listeners.get(name) ?? []) handler();
    },
    get ended() { return ended; },
    get body() { return stream.writes.join(""); },
  };
  return stream;
}

function streamFixture({ events = [], authorize, store, options = {} } = {}) {
  const reads = [];
  const fakeStore = store ?? {
    readEvents: async query => {
      reads.push(query);
      if (events instanceof Error) throw events;
      const list = typeof events === "function" ? await events(query, reads.length) : events;
      if (list === null || list === undefined) return list;
      return list.filter(entry => entry.seq > query.after);
    },
  };
  const runtime = createAskEventsRuntime({
    dependencies: {
      authorize: authorize ?? (async () => ({
        ok: true,
        authority: { productionActor: actor },
        chatId, intentId: turnId,
        cursor: options.cursor ?? { kind: "start", seq: 0 },
      })),
      store: fakeStore,
    },
    streamTimeoutMs: options.streamTimeoutMs ?? 2_000,
    heartbeatMs: options.heartbeatMs ?? 1_000,
    pollMs: options.pollMs ?? 2,
  });
  return { runtime, reads, store: fakeStore };
}

test("the streaming runtime delivers ordered deltas and a terminal event, then ends", async () => {
  const delta1 = { seq: 1, name: "ask-delta", data: { turn_id: turnId, chat_id: chatId, seq: 1, text: "Hel" },
    chatId, turnId, at: 1 };
  const delta2 = { seq: 2, name: "ask-delta", data: { turn_id: turnId, chat_id: chatId, seq: 2, text: "lo" },
    chatId, turnId, at: 2 };
  const terminal = { seq: 3, name: "FINAL",
    data: { role: "assistant", turn_id: rowId, thread_id: chatId, interactive_intent_id: turnId },
    chatId, turnId, at: 3 };
  const { runtime, reads } = streamFixture({
    events: async (query, call) => {
      if (call === 1) return [];
      if (call === 2) return [delta1];
      return [delta1, delta2, terminal];
    },
  });
  const stream = mockStream();
  await runtime(eventsEvent(), stream);
  assert.equal(stream.statusCode, 200);
  assert.equal(stream.headers["content-type"], "text/event-stream; charset=utf-8");
  assert.equal(stream.headers["cache-control"], "private, no-store");
  assert.equal(stream.headers["x-content-type-options"], "nosniff");
  assert.equal(stream.ended, true);
  assert.match(stream.body, /^retry: 100\n\n/);
  assert.ok(stream.body.includes(`id: 1\nevent: ask-delta\ndata: `));
  assert.ok(stream.body.includes(`id: 2\nevent: ask-delta\ndata: `));
  assert.ok(stream.body.includes(`id: ${rowId}\nevent: FINAL\ndata: `));
  assert.equal((stream.body.match(/event: ask-delta/g) ?? []).length, 2);
  assert.deepEqual(reads.map(r => r.after), [0, 0, 1]);
  assert.deepEqual(reads[0], { actor, chatId, turnId, after: 0 });
});

test("reconnect honors numeric and terminal Last-Event-ID cursors without duplicate replay", async () => {
  const delta = { seq: 1, name: "ask-delta", data: { text: "A" }, chatId, turnId, at: 1 };
  const delta2 = { seq: 2, name: "ask-delta", data: { text: "B" }, chatId, turnId, at: 2 };
  const terminal = { seq: 3, name: "FINAL", data: { role: "assistant", turn_id: rowId }, chatId, turnId, at: 3 };

  const numeric = streamFixture({
    authorize: async () => ({ ok: true, authority: { productionActor: actor }, chatId, intentId: turnId,
      cursor: { kind: "seq", seq: 2 } }),
    events: [delta, delta2, terminal],
  });
  const numericStream = mockStream();
  await numeric.runtime(eventsEvent({ headers: { "last-event-id": "2" } }), numericStream);
  assert.equal(numericStream.statusCode, 200);
  assert.ok(numericStream.body.includes("event: ready\ndata: {}\n\n"));
  assert.equal(numericStream.body.includes("id: 1\nevent: ask-delta"), false);
  assert.equal(numericStream.body.includes("id: 2\nevent: ask-delta"), false);
  assert.ok(numericStream.body.includes(`id: ${rowId}\nevent: FINAL`));
  assert.deepEqual(numeric.reads.map(r => r.after), [0, 2]);

  const terminalCursor = streamFixture({
    authorize: async () => ({ ok: true, authority: { productionActor: actor }, chatId, intentId: turnId,
      cursor: { kind: "terminal", id: rowId } }),
    events: [delta, terminal],
  });
  const terminalStream = mockStream();
  await terminalCursor.runtime(eventsEvent({ headers: { "last-event-id": rowId } }), terminalStream);
  assert.equal(terminalStream.statusCode, 200);
  assert.equal(terminalStream.body, "event: ready\ndata: {}\n\n");
  assert.equal(terminalCursor.reads.length, 1);

  const completedSeq = streamFixture({
    authorize: async () => ({ ok: true, authority: { productionActor: actor }, chatId, intentId: turnId,
      cursor: { kind: "seq", seq: 3 } }),
    events: [delta, terminal],
  });
  const completedStream = mockStream();
  await completedSeq.runtime(eventsEvent({ headers: { "last-event-id": "3" } }), completedStream);
  assert.equal(completedStream.body, "event: ready\ndata: {}\n\n");
  assert.equal(completedSeq.reads.length, 1);
});

test("the streaming runtime fails closed on denied, foreign, unavailable and malformed requests", async () => {
  const deniedFixture = streamFixture({
    authorize: async () => ({ ok: false, status: 403, error: "conversation_access_denied" }),
  });
  const deniedStream = mockStream();
  await deniedFixture.runtime(eventsEvent(), deniedStream);
  assert.equal(deniedStream.statusCode, 403);
  assert.deepEqual(JSON.parse(deniedStream.body), { error: "conversation_access_denied" });
  assert.equal(deniedFixture.reads.length, 0);

  const foreign = streamFixture({ events: null });
  const foreignStream = mockStream();
  await foreign.runtime(eventsEvent(), foreignStream);
  assert.equal(foreignStream.statusCode, 404);
  assert.deepEqual(JSON.parse(foreignStream.body), { error: "not_found" });

  const unavailable = streamFixture({ events: new Error("db unavailable") });
  const unavailableStream = mockStream();
  await unavailable.runtime(eventsEvent(), unavailableStream);
  assert.equal(unavailableStream.statusCode, 503);
  assert.deepEqual(JSON.parse(unavailableStream.body), { error: "conversation_service_unavailable" });

  const throwingAuth = streamFixture({ authorize: async () => { throw new Error("boom"); } });
  const throwingStream = mockStream();
  await throwingAuth.runtime(eventsEvent(), throwingStream);
  assert.equal(throwingStream.statusCode, 503);
});

test("a stream with no terminal event is bounded by its deadline and heartbeats", async () => {
  const { runtime, reads } = streamFixture({
    events: [],
    options: { streamTimeoutMs: 50, heartbeatMs: 5, pollMs: 2 },
  });
  const stream = mockStream();
  const started = Date.now();
  await runtime(eventsEvent(), stream);
  const elapsed = Date.now() - started;
  assert.equal(stream.statusCode, 200);
  assert.equal(stream.ended, true);
  assert.ok(elapsed >= 40, `expected bounded streaming until deadline, elapsed=${elapsed}`);
  assert.ok(elapsed < 1_000, `stream did not overrun its deadline, elapsed=${elapsed}`);
  assert.ok(stream.body.includes(": keep-alive\n\n"), "heartbeat frames keep the connection alive");
  assert.ok(reads.length >= 2);
});

test("a client disconnect stops polling immediately", async () => {
  let releaseReads = 0;
  const { runtime, reads } = streamFixture({
    events: async (query, call) => {
      releaseReads = call;
      if (call === 1) return [];
      return [{ seq: call, name: "ask-delta", data: { text: "x", turn_id: turnId, chat_id: chatId },
        chatId, turnId, at: call }];
    },
    options: { streamTimeoutMs: 5_000, heartbeatMs: 1_000, pollMs: 2 },
  });
  const stream = mockStream();
  stream.onwrite = () => {
    if (stream.writes.length >= 3) stream.emit("close");
  };
  const started = Date.now();
  await runtime(eventsEvent(), stream);
  assert.equal(stream.ended, true);
  assert.ok(Date.now() - started < 1_000);
  assert.ok(reads.length <= 4, `stopped polling after disconnect (reads=${releaseReads})`);
});

test("runtime configuration fails closed without required dependencies", () => {
  assert.throws(() => createAskEventsRuntime({
    dependencies: { authorize: async () => ({ ok: false }), store: { readEvents: null } },
  }), /identity-scoped Ask conversation store/);
  assert.throws(() => createAskEventsRuntime({
    dependencies: { authorize: async () => ({ ok: false }), store: { readEvents: async () => [] } },
    streamTimeoutMs: 60_000,
  }), /bounded Ask events stream intervals/);
  assert.throws(() => createAskEventsIdentity({ env: {}, dependencies: {} }), /configuration is incomplete/);
});

test("identity configuration defaults to the exact production constants and honours isolated staging overrides", async () => {
  // Defaults: byte-identical to the accepted production identity.
  assert.equal(askProductionOrigin, "https://ask.paigeagent.ai");
  assert.deepEqual(askOwnerCognito, { userPoolId: "us-east-2_7GELbwTCI", clientId: "nckqtkqnsqs6p8dq4p344990p" });
  const def = askIdentityConfig({});
  assert.equal(def.poolId, askOwnerCognito.userPoolId);
  assert.equal(def.clientId, askOwnerCognito.clientId);
  assert.equal(def.origin, askProductionOrigin);
  assert.deepEqual(def.scope, askProductionScope);
  // Overrides: staging pool/client/origin/scope; every unset field falls back to production.
  const staged = askIdentityConfig({ ASK_OWNER_POOL_ID: "us-east-2_jXAjAdTj5", ASK_OWNER_CLIENT_ID: "staging-client",
    ASK_CONVERSATION_ORIGIN: "https://staging.ask.paigeagent.ai", ASK_OWNER_SCOPE_ORGANIZATION: "00000000-0000-4000-8000-0000000000aa" });
  assert.equal(staged.poolId, "us-east-2_jXAjAdTj5");
  assert.equal(staged.clientId, "staging-client");
  assert.equal(staged.origin, "https://staging.ask.paigeagent.ai");
  assert.equal(staged.scope.organization, "00000000-0000-4000-8000-0000000000aa");
  assert.equal(staged.scope.project, askProductionScope.project);
  assert.equal(staged.scope.application, askProductionScope.application);
  assert.equal(staged.scope.environment, askProductionScope.environment);
});

test("the events identity verifies the configured staging origin, not the production one", async () => {
  const stagingOrigin = "https://staging.ask.paigeagent.ai";
  const makeIdentity = () => createAskEventsIdentity({
    env: { ASK_CONVERSATION_EDGE_KEY: edgeKey, ASK_OWNER_SESSION_FINGERPRINT_KEY: fingerprintKey,
      ASK_OWNER_EMAIL: ownerEmail, ASK_CONVERSATION_ORIGIN: stagingOrigin },
    dependencies: {
      identity: { verify: async value => value === token ? { issuer, subject, email: ownerEmail } : null },
      records: {
        findIdentity: async ({ issuer: iss, subject: sub }) => { assert.equal(iss, issuer); assert.equal(sub, subject); return actor; },
        readApplications: async () => [{ id: askProductionScope.application, environments: ["production"] }],
      },
    },
  });
  const base = (originValue) => ({
    version: "2.0", rawPath: askEventsPath, rawQueryString: `chat_id=${chatId}&intent_id=${turnId}`,
    headers: { origin: stagingOrigin, "x-paige-cloud-hosted-origin": originValue,
      "x-paige-cloud-conversation-edge": edgeKey, cookie: `__Host-ask-owner-session=${token}` },
    requestContext: { http: { method: "GET" } },
  });
  assert.equal(makeIdentity().origin, stagingOrigin);
  // Staging hosted origin accepted with a fully verified session.
  const ok = await makeIdentity().authorize(base(stagingOrigin));
  assert.equal(ok.ok, true);
  assert.equal(ok.authority.productionActor, actor);
  // The production hosted-origin header is rejected on a staging-pinned identity.
  const rejected = await makeIdentity().authorize(base("https://ask.paigeagent.ai"));
  assert.equal(rejected.ok, false);
  assert.equal(rejected.status, 403);
});
