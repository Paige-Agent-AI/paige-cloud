import assert from "node:assert/strict";
import { test } from "node:test";
import { createOriginalDispatchPorts } from "./hosted-work-original-dispatch.mjs";

const chatEndpoint = "https://project.supabase.co";
const context = {
  scope: { organization: "org-1", project: "ask-paige", application: "ask-paige", environment: "preview" },
  actorId: "actor-1", sessionId: "session-1",
};
const threadId = "11111111-1111-4111-8111-111111111111";
const turnId = "22222222-2222-4222-8222-222222222222";
const nonce = "turn-1";

function setup(responseStatus = 200, responseBody = {}) {
  const calls = [];
  const ports = createOriginalDispatchPorts({
    chatEndpoint,
    delegatedToken: async () => "short-lived-user-jwt",
    resolveConversation: async input => {
      calls.push({ kind: "resolve", input });
      return { threadId, turnId };
    },
    readIntentOutcome: async () => true,
    fetchImpl: async (url, init) => {
      calls.push({ kind: "fetch", url, init });
      return {
        status: responseStatus,
        text: async () => typeof responseBody === "string" ? responseBody : JSON.stringify(responseBody),
      };
    },
  });
  return { ports, calls };
}

test("constructor fails closed without exact HTTPS endpoint and ports", () => {
  const base = { chatEndpoint, delegatedToken: async () => "t", resolveConversation: async () => null };
  assert.throws(() => createOriginalDispatchPorts({ ...base, chatEndpoint: "http://x" }), TypeError);
  assert.throws(() => createOriginalDispatchPorts({ ...base, chatEndpoint: chatEndpoint + "?x" }), TypeError);
  assert.throws(() => createOriginalDispatchPorts({ ...base, delegatedToken: null }), TypeError);
});

test("ask_send forwards the exact original control body and credentials", async () => {
  const { ports, calls } = setup(200, "data: first\n\n");
  const result = await ports.dispatchWork({
    context, action: { command: "ask_send", args: { chatId: threadId, message: "Hello PAIGE" } }, nonce,
  });
  assert.equal(result.status, 202);
  assert.match(result.body.turnId, /^[0-9a-f]{8}-/);
  const fetchCall = calls.find(c => c.kind === "fetch");
  assert.equal(fetchCall.url, `${chatEndpoint}/functions/v1/paige-ai-chat`);
  assert.equal(fetchCall.init.headers.authorization, "Bearer short-lived-user-jwt");
  assert.equal(fetchCall.init.headers["x-paige-chat-control"], undefined);
  const body = JSON.parse(fetchCall.init.body);
  assert.deepEqual(Object.keys(body).sort(), ["interactive", "messages", "requestIntentId", "threadId"]);
  assert.equal(body.threadId, threadId);
  assert.deepEqual(body.messages, [{ role: "user", content: "Hello PAIGE" }]);
  assert.equal(body.interactive.kind, "message");
});

test("ask_status and ask_cancel use the original control header and bounded bodies", async () => {
  const status = setup(200, { executor_active: false, settled: true });
  const statusResult = await status.ports.dispatchWork({
    context, action: { command: "ask_status", args: {} }, nonce: null,
  });
  assert.deepEqual(statusResult, { status: 200, body: { executor_active: false, settled: true } });
  const statusFetch = status.calls.find(c => c.kind === "fetch");
  assert.equal(statusFetch.init.headers["x-paige-chat-control"], "status");
  assert.equal(JSON.parse(statusFetch.init.body).messages[0].content, "Status");

  const cancel = setup(200, { code: "INTERACTIVE_STOPPED", status: 200 });
  const cancelResult = await cancel.ports.dispatchWork({
    context, action: { command: "ask_cancel", args: { turnId } }, nonce: "cancel-1",
  });
  assert.equal(cancelResult.status, 202);
  assert.equal(cancelResult.body.turnId, turnId);
  const cancelFetch = cancel.calls.find(c => c.kind === "fetch");
  assert.equal(cancelFetch.init.headers["x-paige-chat-control"], "stop");
  const control = JSON.parse(cancelFetch.init.body).interactive;
  assert.equal(control.kind, "stop");
  assert.equal(control.supersedesIntentId, JSON.parse(cancelFetch.init.body).requestIntentId);
});

test("transport loss throws (uncertain) and refusals are definitive results", async () => {
  const lost = createOriginalDispatchPorts({
    chatEndpoint,
    delegatedToken: async () => "jwt",
    resolveConversation: async () => ({ threadId, turnId }),
    fetchImpl: async () => { throw new Error("connection lost"); },
  });
  await assert.rejects(() => lost.dispatchWork({
    context, action: { command: "ask_send", args: { chatId: null, message: "hi" } }, nonce,
  }));
  const refused = setup(500, { error: "original_refusal" });
  const result = await refused.ports.dispatchWork({
    context, action: { command: "ask_send", args: { chatId: null, message: "hi" } }, nonce,
  });
  assert.equal(result.status, 500);
  assert.deepEqual(result.body, { error: "original_refusal" });
});

test("streaming admission is fully bounded when the outcome lookup never resolves", async () => {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ paige_turn: { event: "started", state: "WORKING" } })}\n\n`));
    },
  });
  const ports = createOriginalDispatchPorts({
    chatEndpoint,
    delegatedToken: async () => "jwt",
    resolveConversation: async () => ({ threadId, turnId }),
    readIntentOutcome: () => new Promise(() => {}),
    fetchImpl: async () => ({ status: 200, headers: new Headers({ "content-type": "text/event-stream" }), body }),
  });
  const started = Date.now();
  await assert.rejects(
    ports.dispatchWork({ context, action: { command: "ask_send", args: { chatId: threadId, message: "hi" } }, nonce: "bounded-1" }),
    /uncertain/i,
  );
  assert.ok(Date.now() - started < 2500, "admission decision exceeded its total bound");
});

test("ask_send without an outcome port cannot claim acceptance from a closed 200 reply", async () => {
  const ports = createOriginalDispatchPorts({
    chatEndpoint,
    delegatedToken: async () => "jwt",
    resolveConversation: async () => ({ threadId, turnId }),
    fetchImpl: async () => ({ status: 200, text: async () => JSON.stringify({ error: "boom" }) }),
  });
  await assert.rejects(
    ports.dispatchWork({ context, action: { command: "ask_send", args: { chatId: threadId, message: "hi" } }, nonce: "no-receipt-1" }),
    /uncertain/i,
  );
});

test("foreign or unresolved conversations fail closed before dispatch", async () => {
  const { ports, calls } = setup();
  const missing = createOriginalDispatchPorts({
    chatEndpoint,
    delegatedToken: async () => { throw new Error("must not delegate"); },
    resolveConversation: async () => null,
    fetchImpl: async () => { throw new Error("must not dispatch"); },
  });
  const result = await missing.dispatchWork({
    context, action: { command: "ask_send", args: { chatId: null, message: "hi" } }, nonce,
  });
  assert.equal(result.status, 404);
  assert.equal(calls.length, 0);
});

test("unsupported commands are refused without touching originals", async () => {
  const { ports, calls } = setup();
  const result = await ports.dispatchWork({
    context, action: { command: "chat_list", args: {} }, nonce: null,
  });
  assert.equal(result.status, 400);
  assert.equal(calls.length, 0);
});
