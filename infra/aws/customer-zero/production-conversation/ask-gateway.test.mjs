import assert from "node:assert/strict";
import test from "node:test";
import {
  askConversationScopeHeader, createAskConversationGateway, createAskConversationService,
  createAskLambdaSendPort, paigeAskStatus, projectChatList, projectChatTurns,
} from "./ask-gateway.mjs";

const apiId = "hpo5v1gbtf";
const origin = "https://ask.paigeagent.ai";
const organization = "e5e8967a-215f-4716-8daa-3b6346e08c0d";
const scope = { organization, project: "ask-paige", application: "ask-paige", environment: "production" };
const functionArn = "arn:aws:lambda:us-east-2:915087794461:function:paige-cloud-ask-conversation";
const execution = { functionVersion: "3", invokedFunctionArn: functionArn + ":3" };
const actor = "34950f76-4ec8-4ee1-8f60-b74ca9157619";
const other = "99999999-8888-4777-a666-555555555555";
const chatId = "12345678-1234-4234-8234-123456789abc";
const otherChat = "22345678-1234-4234-8234-123456789abc";
const intentId = "44444444-4444-4444-8444-444444444444";
const assistantRowId = "55555555-5555-4555-8555-555555555555";
const userRowId = "66666666-6666-4666-8666-666666666666";
const key = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const browserScope = "b".repeat(64);
const authority = {
  productionScope: `${organization}/ask-paige/ask-paige/production`,
  productionActor: actor,
  productionBrowserScope: browserScope,
  productionSession: "c".repeat(64),
};

function fixtureStore() {
  const conversations = new Map([
    [chatId, {
      actor,
      row: { chatId, created: 1_700_000_000_000, title: "Hello PAIGE", messageCount: 2, updated: 1_700_000_001_000 },
      messages: [
        { id: userRowId, seq: 1, role: "user", content: "Hello PAIGE" },
        { id: assistantRowId, seq: 2, role: "assistant", content: "Hello owner",
          interactive_intent_id: intentId, interactive_terminal_state: "FINAL" },
      ],
    }],
    [otherChat, {
      actor: other,
      row: { chatId: otherChat, created: 1_700_000_002_000, title: "Private", messageCount: 1, updated: 1_700_000_002_000 },
      messages: [
        { id: "77777777-7777-4777-8777-777777777777", seq: 1, role: "user", content: "secret" },
      ],
    }],
  ]);
  const calls = [];
  const store = {
    calls,
    listConversations: async who => {
      calls.push(["list", who]);
      return [...conversations.values()].filter(row => row.actor === who).map(row => ({ ...row.row }));
    },
    readAskConversation: async (who, id) => {
      calls.push(["read", who, id]);
      const row = conversations.get(id);
      return row && row.actor === who ? { chatId: id, created: row.row.created, messages: row.messages } : null;
    },
  };
  return store;
}

function fixtureGateway(overrides = {}) {
  const store = overrides.store ?? fixtureStore();
  const service = overrides.service ?? createAskConversationService(store);
  const sendCalls = [];
  const send = overrides.send ?? (async input => {
    sendCalls.push(input);
    return { statusCode: 202, payload: { turn_id: intentId, chat_id: input.chatId ?? chatId, turnId: intentId } };
  });
  const gateway = createAskConversationGateway({
    apiId, origin, scope, functionArn, service, send: overrides.send === null ? undefined : send,
    status: overrides.status,
  });
  return { gateway, store, sendCalls };
}

function event(method, path, { body, headers = {}, query = "", resultAuthority = authority, route } = {}) {
  const routeKey = route ?? `${method} ${path}`;
  const finalHeaders = {
    "x-paige-cloud-hosted-origin": origin,
    ...(method === "POST" ? { origin } : {}),
    ...headers,
  };
  return {
    version: "2.0",
    routeKey,
    rawPath: path,
    rawQueryString: query,
    headers: finalHeaders,
    ...(body === undefined ? {} : { body, isBase64Encoded: false }),
    requestContext: {
      apiId,
      domainName: apiId + ".execute-api.us-east-2.amazonaws.com",
      stage: "$default",
      routeKey,
      http: { method },
      authorizer: resultAuthority === null ? undefined : { lambda: resultAuthority },
    },
  };
}

function command(name, args = {}, options = {}) {
  return event("POST", "/api/ask/v1/commands", {
    body: JSON.stringify({ command: name, args }),
    headers: {
      "content-type": "application/json",
      "idempotency-key": key,
      [askConversationScopeHeader]: browserScope,
      ...(options.headers ?? {}),
    },
    ...(options.query === undefined ? {} : { query: options.query }),
    ...(options.authority === undefined ? {} : { resultAuthority: options.authority }),
  });
}

test("gateway refuses wrong envelope, origin, scope or authority before reading storage", async () => {
  const { gateway, store } = fixtureGateway();
  assert.equal((await gateway(event("POST", "/api/ask/v1/commands", {
    body: JSON.stringify({ command: "chat_list", args: {} }),
    headers: { "content-type": "application/json", origin, "x-paige-cloud-hosted-origin": "https://other.paigeagent.ai" },
  }), execution)).statusCode, 404);
  assert.equal((await gateway(command("chat_list"), { ...execution, functionVersion: "2" })).statusCode, 404);
  const wrongAuthority = command("chat_list", {}, { authority: { ...authority, productionScope: "other" } });
  assert.equal((await gateway(wrongAuthority, execution)).statusCode, 403);
  assert.equal((await gateway(command("chat_list", {}, { authority: null }), execution)).statusCode, 403);
  const wrongOrigin = command("chat_list", {}, { headers: { origin: "https://evil.example" } });
  assert.equal((await gateway(wrongOrigin, execution)).statusCode, 404);
  assert.equal(store.calls.length, 0);
});

test("ask_status returns the renderable PAIGE Cloud route status", async () => {
  const { gateway } = fixtureGateway();
  const result = await gateway(command("ask_status"), execution);
  assert.equal(result.statusCode, 200);
  const status = JSON.parse(result.body);
  assert.deepEqual(status, paigeAskStatus());
  assert.equal(status.gateways[0].gateway, "paige_cloud");
  assert.equal(status.gateways[0].reachable, true);
  assert.equal(status.gateways[0].authenticated, true);
  assert.equal(status.catalog[0].gateway, "paige_cloud");
  assert.ok(status.catalog[0].id.trim());
  assert.equal((await gateway(command("ask_status", {}, { headers: { "content-type": "text/plain" } }), execution)).statusCode, 415);
  const broken = fixtureGateway({ status: async () => ({ gateways: [], catalog: [] }) });
  assert.equal((await broken.gateway(command("ask_status"), execution)).statusCode, 503);
});

test("chat_list projects owned chats, sorts newest first and echoes verified scope", async () => {
  const { gateway, store } = fixtureGateway();
  const result = await gateway(command("chat_list"), execution);
  assert.equal(result.statusCode, 200);
  assert.equal(result.headers[askConversationScopeHeader], browserScope);
  assert.deepEqual(JSON.parse(result.body), [{
    id: chatId, title: "Hello PAIGE", updated_at: "2023-11-14T22:13:21.000Z",
    is_archived: false, message_count: 2,
  }]);
  assert.deepEqual(store.calls, [["list", actor]]);
  const emptyStore = {
    listConversations: async () => [],
    readAskConversation: async () => null,
  };
  const empty = fixtureGateway({ store: emptyStore });
  const emptyResult = await empty.gateway(command("chat_list"), execution);
  assert.equal(emptyResult.statusCode, 200);
  assert.deepEqual(JSON.parse(emptyResult.body), []);
  assert.equal(emptyResult.headers[askConversationScopeHeader], browserScope);
});

test("chat_select returns wire rows with stable ids and terminal assistant metadata", async () => {
  const { gateway } = fixtureGateway();
  const result = await gateway(command("chat_select", { id: chatId }), execution);
  assert.equal(result.statusCode, 200);
  assert.deepEqual(JSON.parse(result.body), [
    { id: userRowId, seq: 1, role: "user", content: "Hello PAIGE" },
    { id: assistantRowId, seq: 2, role: "assistant", content: "Hello owner",
      interactive_intent_id: intentId, interactive_terminal_state: "FINAL" },
  ]);
  assert.equal((await gateway(command("chat_select", { id: otherChat }), execution)).statusCode, 404);
  assert.equal((await gateway(command("chat_select", { id: "99999999-9999-4999-8999-999999999999" }), execution)).statusCode, 404);
  assert.equal((await gateway(command("chat_select", {}), execution)).statusCode, 404);
});

test("projections reject malformed lists and non-monotonic turns", () => {
  assert.throws(() => projectChatList([{ chatId: "bad", title: null, updated: 1, messageCount: 0 }]));
  assert.throws(() => projectChatList([{ chatId, title: "a", updated: 1, messageCount: 0 },
    { chatId, title: "b", updated: 2, messageCount: 0 }]), /invalid_conversation_list/);
  assert.throws(() => projectChatTurns([{ id: userRowId, seq: 2, role: "user", content: "a" },
    { id: assistantRowId, seq: 1, role: "assistant", content: "b" }]), /invalid_conversation_turns/);
  assert.throws(() => projectChatTurns([{ id: assistantRowId, seq: 1, role: "assistant", content: "b",
    interactive_intent_id: "bad", interactive_terminal_state: "FINAL" }]));
  assert.throws(() => projectChatTurns([{ id: assistantRowId, seq: 1, role: "assistant", content: "b",
    interactive_intent_id: intentId, interactive_terminal_state: "UNKNOWN" }]));
});

test("ask_send requires verified scope and idempotency key, forwards the canonical envelope and validates 202", async () => {
  const { gateway, sendCalls } = fixtureGateway();
  const noScope = command("ask_send", { chatId: null, message: "Hello PAIGE" }, { headers: { [askConversationScopeHeader]: "" } });
  assert.equal((await gateway(noScope, execution)).statusCode, 403);
  const wrongScope = command("ask_send", { chatId: null, message: "Hello" }, {
    headers: { [askConversationScopeHeader]: "a".repeat(64) },
  });
  assert.equal((await gateway(wrongScope, execution)).statusCode, 403);
  assert.equal(sendCalls.length, 0);

  const badKey = command("ask_send", { chatId: null, message: "Hello" }, { headers: { "idempotency-key": "not-uuid" } });
  assert.equal((await gateway(badKey, execution)).statusCode, 400);
  assert.equal(sendCalls.length, 0);

  const result = await gateway(command("ask_send", { message: "Hello PAIGE" }), execution);
  assert.equal(result.statusCode, 202);
  assert.deepEqual(JSON.parse(result.body), { chat_id: chatId, turn_id: intentId });
  assert.equal(sendCalls.length, 1);
  assert.equal(sendCalls[0].actor, actor);
  assert.equal(sendCalls[0].chatId, null);
  assert.equal(sendCalls[0].message, "Hello PAIGE");
  assert.deepEqual(JSON.parse(sendCalls[0].event.body), {
    command: "ask_send", args: { chatId: null, message: "Hello PAIGE" },
  });
  assert.equal(sendCalls[0].event.headers["idempotency-key"], key);

  const scoped = await gateway(command("ask_send", { chatId, message: "Follow up" }), execution);
  assert.equal(scoped.statusCode, 202);
  assert.equal(sendCalls.length, 2);
  assert.equal(sendCalls[1].chatId, chatId);
});

test("ask_send fails closed on malformed receipts, mismatches and unavailable inference", async () => {
  const mismatched = fixtureGateway({ send: async input => ({
    statusCode: 202, payload: { chat_id: otherChat, turn_id: intentId },
  }) });
  assert.equal((await mismatched.gateway(command("ask_send", { chatId, message: "Hi" }), execution)).statusCode, 503);
  const wrongTurn = fixtureGateway({ send: async () => ({
    statusCode: 202, payload: { chat_id: chatId, turn_id: intentId, turnId: other },
  }) });
  assert.equal((await wrongTurn.gateway(command("ask_send", { chatId, message: "Hi" }), execution)).statusCode, 503);
  const invalidId = fixtureGateway({ send: async () => ({
    statusCode: 202, payload: { chat_id: chatId, turn_id: "not-uuid" },
  }) });
  assert.equal((await invalidId.gateway(command("ask_send", { chatId, message: "Hi" }), execution)).statusCode, 503);

  const refused = fixtureGateway({ send: async () => ({
    statusCode: 503, payload: { error: "operation_state_unavailable", message: "Retry with the same message." },
  }) });
  const refusedResult = await refused.gateway(command("ask_send", { chatId, message: "Hi" }), execution);
  assert.equal(refusedResult.statusCode, 503);
  assert.deepEqual(JSON.parse(refusedResult.body), {
    error: "operation_state_unavailable", message: "Retry with the same message.",
  });
  const conflict = fixtureGateway({ send: async () => ({
    statusCode: 403, payload: { error: "operation_identity_conflict" },
  }) });
  assert.deepEqual(JSON.parse((await conflict.gateway(command("ask_send", { chatId, message: "Hi" }), execution)).body), {
    error: "operation_identity_conflict",
  });
  const unavailable = fixtureGateway({ send: null });
  assert.equal((await unavailable.gateway(command("ask_send", { chatId, message: "Hi" }), execution)).statusCode, 503);
  const throwing = fixtureGateway({ send: async () => { throw new Error("boom"); } });
  assert.equal((await throwing.gateway(command("ask_send", { chatId, message: "Hi" }), execution)).statusCode, 503);
});

test("the Lambda send port relays the canonical ask_send event and normalizes 202/error payloads", async () => {
  const seen = [];
  const send = createAskLambdaSendPort({
    functionName: "ask-paige-inference",
    invoke: async request => {
      seen.push(request);
      if (request.FunctionName !== "ask-paige-inference") throw new Error("bad function");
      const forwarded = JSON.parse(request.Payload.toString("utf8"));
      const body = JSON.parse(forwarded.body);
      if (body.args.message === "refuse") {
        return { Payload: Buffer.from(JSON.stringify({ statusCode: 409, body: JSON.stringify({ error: "duplicate_request" }) })) };
      }
      return { Payload: Buffer.from(JSON.stringify({ statusCode: 202,
        body: JSON.stringify({ turn_id: intentId, chat_id: chatId, model: "openrouter/free" }) })) };
    },
  });
  const event = { body: JSON.stringify({ command: "ask_send", args: { chatId, message: "Hello" } }) };
  const accepted = await send({ event });
  assert.deepEqual(accepted, { statusCode: 202, payload: { turn_id: intentId, chat_id: chatId, model: "openrouter/free" } });
  assert.equal(seen.length, 1);
  assert.equal(JSON.parse(JSON.parse(seen[0].Payload.toString("utf8")).body).args.message, "Hello");
  const refused = await send({ event: { body: JSON.stringify({ command: "ask_send", args: { chatId, message: "refuse" } }) } });
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.payload.error, "duplicate_request");
  const failed = createAskLambdaSendPort({ functionName: "f", invoke: async () => ({ FunctionError: "Unhandled" }) });
  assert.equal(await failed({ event }), null);
});

test("events returns a terminal FINAL page and reconnect yields ready without duplicate replay", async () => {
  const { gateway } = fixtureGateway();
  const query = `chat_id=${chatId}&intent_id=${intentId}`;
  const first = await gateway(event("GET", "/api/ask/v1/events", { query }), execution);
  assert.equal(first.statusCode, 200);
  assert.match(first.headers["content-type"], /^text\/event-stream/);
  assert.ok(first.body.includes("event: FINAL\n"));
  assert.ok(first.body.includes(`id: ${assistantRowId}\n`));
  const dataLine = first.body.split("\n").find(line => line.startsWith("data: "));
  assert.deepEqual(JSON.parse(dataLine.slice(6)), {
    role: "assistant", turn_id: assistantRowId, thread_id: chatId,
    interactive_intent_id: intentId, content: "Hello owner",
  });

  const reconnect = await gateway(event("GET", "/api/ask/v1/events", {
    query, headers: { "last-event-id": assistantRowId },
  }), execution);
  assert.equal(reconnect.statusCode, 200);
  assert.equal(reconnect.body, "event: ready\ndata: {}\n\n");

  const wrongCursor = await gateway(event("GET", "/api/ask/v1/events", {
    query, headers: { "last-event-id": userRowId },
  }), execution);
  assert.equal(wrongCursor.statusCode, 404);
  assert.equal((await gateway(event("GET", "/api/ask/v1/events", { query: `chat_id=${otherChat}&intent_id=${intentId}` }), execution)).statusCode, 404);
  assert.equal((await gateway(event("GET", "/api/ask/v1/events", { query: `chat_id=${chatId}&intent_id=${other}` }), execution)).statusCode, 404);
  assert.equal((await gateway(event("GET", "/api/ask/v1/events", { query: `chat_id=${chatId}` }), execution)).statusCode, 404);
  assert.equal((await gateway(event("GET", "/api/ask/v1/events", {
    query, headers: { "last-event-id": "bad" },
  }), execution)).statusCode, 404);
  assert.equal((await gateway(event("GET", "/api/ask/v1/events", {
    query, headers: { origin: "https://evil.example" },
  }), execution)).statusCode, 404);
});

test("events and chat_select never cross identities and unexpected commands fail closed", async () => {
  const { gateway } = fixtureGateway();
  const otherAuthority = { ...authority, productionActor: other };
  const list = await gateway(command("chat_list", {}, { authority: otherAuthority }), execution);
  assert.deepEqual(JSON.parse(list.body).map(row => row.id), [otherChat]);
  const query = `chat_id=${chatId}&intent_id=${intentId}`;
  assert.equal((await gateway(event("GET", "/api/ask/v1/events", {
    query, resultAuthority: otherAuthority,
  }), execution)).statusCode, 404);
  assert.equal((await gateway(command("chat_select", { id: chatId }, { authority: otherAuthority }), execution)).statusCode, 404);
  assert.equal((await gateway(command("ask_resume", { chatId }), execution)).statusCode, 503);
  assert.equal((await gateway(command("unknown_command"), execution)).statusCode, 400);
  assert.deepEqual(JSON.parse((await gateway(command("ask_receipts"), execution)).body), []);
});
