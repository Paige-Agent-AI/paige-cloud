import assert from "node:assert/strict";
import test from "node:test";
import { createAskConversationStore, serializedTurn } from "./ask-conversation-store.mjs";
import { createDataApiExecutor, isDatabaseResuming } from "./ask-conversation-store-aws.mjs";

const actor = "11111111-2222-4333-8444-555555555555";
const other = "99999999-8888-4777-a666-555555555555";
const chat = "12345678-1234-4234-8234-123456789abc";
const key = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const turnId = "12121212-3434-4545-8686-787878787878";

function recordingStore(responses = []) {
  const calls = [];
  const queue = [...responses];
  const store = createAskConversationStore({
    execute: async (sql, params) => {
      calls.push([sql, params]);
      const next = queue.length ? queue.shift() : '"fresh"';
      if (next instanceof Error) throw next;
      return next;
    },
  });
  return { store, calls };
}

test("claimOperation maps identity-scoped claim states and refuses malformed identifiers", async () => {
  const { store, calls } = recordingStore([
    '"fresh"', '"conflict"',
    JSON.stringify({ state: "prior", saved: false, turn: { turnId, chatId: chat, idempotencyKey: key, actor },
      response: { turnId, chatId: chat, reply: "held" } }),
    JSON.stringify({ state: "prior", saved: false, generating: true, turnId, chatId: chat, user: "Hello owner" }),
  ]);
  assert.equal(await store.claimOperation({ idempotencyKey: key, actor, chatId: chat }), "fresh");
  assert.equal(await store.claimOperation({ idempotencyKey: key, actor: other, chatId: chat }), "conflict");
  const prior = await store.claimOperation({ idempotencyKey: key, actor, chatId: chat });
  assert.equal(prior.state, "prior");
  assert.equal(prior.saved, false);
  assert.equal(prior.turn.turnId, turnId);
  assert.equal(prior.response.reply, "held");
  const accepted = await store.claimOperation({ idempotencyKey: key, actor, chatId: chat });
  assert.deepEqual(accepted, { state: "prior", saved: false, generating: true, turnId, chatId: chat,
    user: "Hello owner" });
  assert.equal((await store.claimOperation({ idempotencyKey: "bad", actor, chatId: chat })), "unavailable");
  assert.equal((await store.claimOperation({ idempotencyKey: key, actor, chatId: "bad" })), "unavailable");
  assert.equal(calls.length, 4);
  assert.deepEqual(calls[0][1], { key, actor, chat });
});

test("claimGeneration passes through the exactly-once states and fails closed", async () => {
  const { store, calls } = recordingStore(["fresh", "already", "uncertain", "conflict", "weird"]);
  assert.equal(await store.claimGeneration({ turnId, actor }), "fresh");
  assert.equal(await store.claimGeneration({ turnId, actor }), "already");
  assert.equal(await store.claimGeneration({ turnId, actor }), "uncertain");
  assert.equal(await store.claimGeneration({ turnId, actor: other }), "conflict");
  // An unrecognised state resolves to unavailable rather than dispatching inference.
  assert.equal(await store.claimGeneration({ turnId, actor }), "unavailable");
  assert.match(calls[0][0], /claim_generation_v1/);
  assert.deepEqual(calls[0][1], { turn: turnId, actor, now: null, lease: null });
  // Malformed identifiers never reach storage.
  assert.equal(await store.claimGeneration({ turnId: "bad", actor }), "unavailable");
  assert.equal(await store.claimGeneration({ turnId, actor: "bad" }), "unavailable");
  assert.equal(calls.length, 5);
});

test("generation recovery: beginAttempt epoch, renewLease heartbeat and generationState", async () => {
  const rowId = "66666666-6666-4666-8666-666666666666";
  const { store, calls } = recordingStore(["1", "null", "true", "false",
    JSON.stringify({ state: "generating", hasProgress: true, attemptStarted: true,
      terminal: null, rowId, leaseExpires: 1_700_000_000_000 })]);
  // beginAttempt returns the epoch integer, and false once fenced.
  assert.equal(await store.beginAttempt({ turnId, actor }), 1);
  assert.equal(await store.beginAttempt({ turnId, actor, now: 1_700_000_000_000, leaseMs: 30_000 }), false);
  // renewLease true for a live worker, false once saved/terminal.
  assert.equal(await store.renewLease({ turnId, actor }), true);
  assert.equal(await store.renewLease({ turnId, actor }), false);
  // generationState projects the durable recovery shape.
  assert.deepEqual(await store.generationState(turnId), { state: "generating", hasProgress: true,
    attemptStarted: true, terminal: null, rowId, leaseExpires: 1_700_000_000_000, cancelRequested: false });
  assert.match(calls[0][0], /begin_attempt_v1/);
  assert.deepEqual(calls[0][1], { turn: turnId, actor, now: null, lease: null });
  assert.match(calls[1][0], /begin_attempt_v1/);
  assert.deepEqual(calls[1][1], { turn: turnId, actor, now: 1_700_000_000_000, lease: 30000 });
  assert.match(calls[2][0], /renew_lease_v1/);
  assert.match(calls[4][0], /generation_state_v1/);
  // Malformed identifiers fail closed without reaching storage.
  assert.equal(await store.beginAttempt({ turnId: "bad", actor }), false);
  assert.equal(await store.renewLease({ turnId, actor: "bad" }), false);
  assert.equal(await store.generationState("bad"), null);
  assert.equal(calls.length, 5);
});

test("requestCancel returns the atomic cancel result and fails closed on bad input", async () => {
  const { store, calls } = recordingStore(["true", "false"]);
  assert.equal(await store.requestCancel({ turnId, actor }), true);
  assert.match(calls[0][0], /request_cancel_v1/);
  assert.deepEqual(calls[0][1], { turn: turnId, actor });
  assert.equal(await store.requestCancel({ turnId, actor: other }), false); // too late / foreign
  // Malformed identifiers never reach storage.
  assert.equal(await store.requestCancel({ turnId: "bad", actor }), false);
  assert.equal(await store.requestCancel({ turnId, actor: "bad" }), false);
  assert.equal(calls.length, 2);
});



test("readHistory refuses cross-identity access and returns bounded shape", async () => {
  const denied = recordingStore([new Error("DatabaseErrorException: conversation_access_denied")]);
  await assert.rejects(() => denied.store.readHistory({ actor: other, chatId: chat }), /conversation_access_denied/);
  const rows = recordingStore([JSON.stringify([{ role: "user", content: "Hello", extra: "dropped" },
    { role: "assistant", content: "Hi" }])]);
  assert.deepEqual(await rows.store.readHistory({ actor, chatId: chat }),
    [{ role: "user", content: "Hello" }, { role: "assistant", content: "Hi" }]);
  const empty = recordingStore(["[]"]);
  assert.deepEqual(await empty.store.readHistory({ actor, chatId: chat }), []);
});

test("recordTurn and holdReply are keyed, serialized and fail closed on bad input", async () => {
  const { store, calls } = recordingStore(["true", "true"]);
  assert.equal(await store.recordTurn({ turnId, idempotencyKey: key, actor, chatId: chat,
    user: "Hello PAIGE", assistant: "Hello owner", served: "model:free", usage: { prompt_tokens: 1 } }), true);
  assert.equal(calls[0][1].turn, turnId);
  assert.equal(calls[0][1].key, key);
  // Missing chatId never reaches storage.
  assert.equal(await store.recordTurn({ turnId, idempotencyKey: key, actor, user: "x", assistant: "y" }), false);
  assert.equal(await store.holdReply({ turnId, idempotencyKey: key, actor, chatId: chat,
    user: "Hello PAIGE", assistant: "Hello owner", served: null, usage: null }), true);
  const [sql, params] = calls[1];
  assert.match(sql, /hold_reply_v1/);
  assert.deepEqual(params.turn, { turnId, idempotencyKey: key, chatId: chat, actor, user: "Hello PAIGE",
    assistant: "Hello owner", served: null, usage: null });
  assert.deepEqual(params.response, serializedTurn({ turnId, chatId: chat, assistant: "Hello owner",
    served: null, usage: null }));
  assert.equal(params.response.model, "openrouter/free");
  assert.equal(calls.length, 2);
});

test("listConversations and readConversation scope by actor", async () => {
  const list = [JSON.stringify([{ chatId: chat, created: 1, title: "Hello", messageCount: 2, updated: 2 }])];
  const { store } = recordingStore([...list, "null", JSON.stringify({ chatId: chat, created: 1, messages: [] })]);
  assert.deepEqual(await store.listConversations(actor), [{ chatId: chat, created: 1, title: "Hello", messageCount: 2, updated: 2 }]);
  assert.deepEqual(await store.listConversations("bad"), []);
  assert.equal(await store.readConversation(other, chat), null);
  assert.deepEqual(await store.readConversation(actor, chat), { chatId: chat, created: 1, messages: [] });
});

test("readAskConversation returns wire rows only for owned chats", async () => {
  const wire = { chatId: chat, created: 1, messages: [
    { id: "11111111-2222-4333-8444-555555555555", seq: 1, role: "user", content: "Hello" },
    { id: "22222222-3333-4444-8555-666666666666", seq: 2, role: "assistant", content: "Hi",
      interactive_intent_id: turnId, interactive_terminal_state: "FINAL" },
  ] };
  const { store, calls } = recordingStore([JSON.stringify(wire), "null"]);
  assert.deepEqual(await store.readAskConversation(actor, chat), wire);
  assert.match(calls[0][0], /read_conversation_wire_v1/);
  assert.equal(await store.readAskConversation(other, chat), null);
  assert.equal(await store.readAskConversation("bad", chat), null);
  assert.equal(calls.length, 2);
});

test("streaming contract: acceptTurn, row-id recordTurn, appendEvent and readEvents", async () => {
  const rowId = "55555555-5555-4555-8555-555555555555";
  const { store, calls } = recordingStore([
    "true", "true", "42",
    JSON.stringify([{ seq: 42, name: "ask-delta", data: { text: "Hi" }, chatId: chat,
      turnId, at: 1_700_000_000_000 }]),
    new Error("DatabaseErrorException: conversation_access_denied"),
  ]);
  assert.equal(await store.acceptTurn({ turnId, idempotencyKey: key, actor, chatId: chat,
    user: "Hello PAIGE" }), true);
  assert.match(calls[0][0], /accept_turn_v1/);
  assert.deepEqual(calls[0][1], { turn: turnId, key, actor, chat, user: "Hello PAIGE" });
  assert.equal(await store.acceptTurn({ turnId, idempotencyKey: key, actor: "bad", chatId: chat,
    user: "x" }), false);
  assert.equal(calls.length, 1);

  assert.equal(await store.recordTurn({ turnId, idempotencyKey: key, actor, chatId: chat,
    user: "Hello PAIGE", assistant: "Hello owner", served: "openrouter/free", usage: {},
    rowId }), true);
  assert.match(calls[1][0], /record_turn_stream_v1/);
  assert.equal(calls[1][1].row, rowId);

  assert.equal(await store.appendEvent({ name: "ask-delta", data: { text: "Hel" }, chatId: chat,
    turnId }), 42);
  assert.match(calls[2][0], /append_event_v1/);
  assert.deepEqual(calls[2][1], { name: "ask-delta", data: { text: "Hel" }, chat: chat, turn: turnId });
  assert.equal(await store.appendEvent({ name: "", data: {}, chatId: chat, turnId }), false);
  assert.equal(await store.appendEvent({ name: "ask-delta", data: {}, chatId: "bad", turnId }), false);
  assert.equal(await store.appendEvent({ name: "ask-delta", data: [], chatId: chat, turnId }), false);
  assert.equal(calls.length, 3);

  const events = await store.readEvents({ actor, chatId: chat, turnId, after: 10 });
  assert.deepEqual(events, [{ seq: 42, name: "ask-delta", data: { text: "Hi" }, chatId: chat,
    turnId, at: 1_700_000_000_000 }]);
  assert.match(calls[3][0], /read_events_v1/);
  assert.deepEqual(calls[3][1], { actor, chat, turn: turnId, after: 10 });
  // Cross-identity refusal is mapped to null without leaking rows.
  assert.equal(await store.readEvents({ actor: other, chatId: chat, turnId, after: 0 }), null);
  assert.equal(await store.readEvents({ actor, chatId: chat, turnId, after: -1 }), null);
  assert.equal(await store.readEvents({ actor, chatId: "bad", turnId, after: 0 }), null);
});

test("Data API executor retries only DatabaseResumingException within its bound", async () => {
  function resuming() {
    const error = new Error("resuming");
    error.name = "DatabaseResumingException";
    return error;
  }
  assert.equal(isDatabaseResuming(resuming()), true);
  assert.equal(isDatabaseResuming(new Error("other")), false);
  const waits = [];
  let attempts = 0;
  const execute = createDataApiExecutor({
    resourceArn: "arn:aws:rds:us-east-2:915087794461:cluster:paige-cloud-staging-accounts",
    secretArn: "arn:aws:secretsmanager:us-east-2:915087794461:secret:runtime",
    database: "paige_cloud", attempts: 4, baseDelayMs: 10, maxDelayMs: 25, wait: async ms => { waits.push(ms); },
    client: { send: async command => {
      attempts += 1;
      if (attempts < 3) throw resuming();
      assert.equal(command.input.sql, "SELECT 1");
      return { records: [[{ stringValue: "true" }]] };
    } },
  });
  assert.equal(await execute("SELECT 1", {}), "true");
  assert.equal(attempts, 3);
  assert.deepEqual(waits, [10, 20]);

  let calls = 0;
  const bounded = createDataApiExecutor({
    resourceArn: "arn:aws:rds:us-east-2:915087794461:cluster:paige-cloud-staging-accounts",
    secretArn: "arn:aws:secretsmanager:us-east-2:915087794461:secret:runtime",
    database: "paige_cloud", attempts: 2, wait: async () => { calls += 1; },
    client: { send: async () => { throw resuming(); } },
  });
  await assert.rejects(() => bounded("SELECT 1", {}), /resuming/);
  assert.equal(calls, 1);

  let otherCalls = 0;
  const fatal = createDataApiExecutor({
    resourceArn: "arn:aws:rds:us-east-2:915087794461:cluster:paige-cloud-staging-accounts",
    secretArn: "arn:aws:secretsmanager:us-east-2:915087794461:secret:runtime",
    database: "paige_cloud", attempts: 4, wait: async () => { otherCalls += 1; },
    client: { send: async () => { const error = new Error("boom"); error.name = "BadRequestException"; throw error; } },
  });
  await assert.rejects(() => fatal("SELECT 1", {}), /boom/);
  assert.equal(otherCalls, 0);
});
