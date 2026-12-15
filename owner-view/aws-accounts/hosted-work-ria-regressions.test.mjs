import assert from "node:assert/strict";
import { test } from "node:test";
import { createOriginalAskExecutionPorts } from "./hosted-work-original-execution.mjs";
import { resolveOriginalResumeTarget } from "./hosted-work-original-resume.mjs";

// RIA ANT-176 follow-through regressions (2026-12-10):
//  1. approval-authority: WAIT_APPROVAL requires turn_state v1/WAIT_APPROVAL
//     and bundle_ref.interactive.request_intent_id === interactive_intent_id.
//  2. returned-record ownership: ask_send/ask_resume recent reads and
//     ask_receipts filter returned rows to thread_id === owned chatId.
//  3. durable first-send ack: streaming ask_send returns 202 before EOF.
//  4. read-only refresh: omitted-id chat_select creates zero threads.

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const actorId = id(1);
const chatId = id(2);
const foreignChatId = id(99);
const intentId = id(3);
const context = { scope: { organization: "o", project: "p", application: "a", environment: "e" }, actorId, sessionId: "session-1" };
const supabaseEndpoint = "https://project.supabase.co/rest/v1";
const chatEndpoint = "https://project.supabase.co";
const monitor = { isCurrent: async () => true, signalFor: () => new AbortController().signal };

function portsWith(fetchImpl) {
  return createOriginalAskExecutionPorts({
    supabaseEndpoint, chatEndpoint,
    delegatedToken: async () => "jwt", authorityMonitor: monitor, fetchImpl,
  });
}

function approvalTurn(overrides = {}) {
  const fp = `${"a".repeat(16)}:${id(50)}`;
  return {
    id: id(60), role: "assistant", content: "Review", seq: 1, thread_id: chatId,
    created_at: "2026-12-10T15:00:00Z", interactive_intent_id: intentId,
    interactive_terminal_state: "WAIT_APPROVAL",
    bundle_ref: {
      turn_state: { v: 1, state: "WAIT_APPROVAL" },
      interactive: { request_intent_id: intentId },
      paige_confirm: [{ tool: "x", fingerprint: fp }],
    },
    ...overrides,
  };
}

test("RIA-1 approval without matching turn_state/request_intent binding resolves none", () => {
  assert.equal(resolveOriginalResumeTarget([approvalTurn()], chatId).kind, "approval");
  const wrongIntent = approvalTurn();
  wrongIntent.bundle_ref = { ...wrongIntent.bundle_ref, interactive: { request_intent_id: id(77) } };
  assert.equal(resolveOriginalResumeTarget([wrongIntent], chatId).kind, "none");
  const wrongState = approvalTurn();
  wrongState.bundle_ref = { ...wrongState.bundle_ref, turn_state: { v: 1, state: "FINAL" } };
  assert.equal(resolveOriginalResumeTarget([wrongState], chatId).kind, "none");
  const noTurnState = approvalTurn();
  noTurnState.bundle_ref = { paige_confirm: wrongState.bundle_ref.paige_confirm, interactive: { request_intent_id: intentId } };
  assert.equal(resolveOriginalResumeTarget([noTurnState], chatId).kind, "none");
  const driftedIntent = approvalTurn({ interactive_intent_id: id(78) });
  assert.equal(resolveOriginalResumeTarget([driftedIntent], chatId).kind, "none");
});

test("RIA-2 permissive backend foreign-thread approval row cannot dispatch ask_resume", async () => {
  let dispatched = false;
  const foreign = approvalTurn({ thread_id: foreignChatId });
  const ports = portsWith(async (url) => {
    if (url.includes("paige_chat_threads")) return { ok: true, json: async () => [{ id: chatId, caller_user_id: actorId, audience: "workspace", is_archived: false }] };
    if (url.includes("paige_chat_turns")) return { ok: true, json: async () => [foreign] };
    if (url.includes("paige-ai-chat")) { dispatched = true; return { ok: true, status: 200, text: async () => "" }; }
    return { ok: true, json: async () => [] };
  });
  const result = await ports.dispatchWork({ context, action: { command: "ask_resume", args: { chatId } }, nonce: "ria-2-resume" });
  assert.equal(result.status, 409);
  assert.deepEqual(result.body, { error: "no_resumable_work" });
  assert.equal(dispatched, false);
});

test("RIA-2 permissive backend foreign-thread receipts are filtered out", async () => {
  const effect = { tool: "plan_set_reminder", outcome: "reported_success" };
  const foreign = {
    id: id(80), role: "assistant", content: "x", seq: 1, thread_id: foreignChatId,
    created_at: "2026-12-10T15:20:00.000Z", model: "m", interactive_intent_id: intentId,
    bundle_ref: { interactive: { request_intent_id: intentId, effects: [effect] } },
  };
  const ports = portsWith(async (url) => {
    if (url.includes("paige_chat_threads")) return { ok: true, json: async () => [{ id: chatId, caller_user_id: actorId, audience: "workspace", is_archived: false }] };
    if (url.includes("paige_chat_turns")) return { ok: true, json: async () => [foreign] };
    return { ok: true, json: async () => [] };
  });
  const result = await ports.dispatchWork({ context, action: { command: "ask_receipts", args: {} }, nonce: null });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, []);
});

test("RIA-3 sparse streaming ask_send admitted by authoritative same-intent outcome before EOF", async () => {
  let originalBody;
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ paige_turn: { event: "started", state: "WORKING", mode: "pending" } })}\n\n`));
      // Sparse: no further frame and no EOF within the admission window.
    },
  });
  const ports = portsWith(async (url, init = {}) => {
    if (url.includes("paige_chat_threads")) return { ok: true, json: async () => [{ id: chatId, caller_user_id: actorId, audience: "workspace", is_archived: false }] };
    if (url.includes("paige_chat_turns")) {
      const intentMatch = /interactive_intent_id=eq\.([^&]+)/.exec(url);
      if (intentMatch) {
        return { ok: true, json: async () => [{ id: id(71), thread_id: chatId, interactive_intent_id: decodeURIComponent(intentMatch[1]) }] };
      }
      return { ok: true, json: async () => [] };
    }
    if (url.includes("paige-ai-chat")) {
      originalBody = JSON.parse(init.body);
      return {
        ok: true, status: 200,
        headers: { get: (name) => name.toLowerCase() === "content-type" ? "text/event-stream; charset=utf-8" : null },
        body,
        text: () => new Promise(() => {}), // EOF never arrives
      };
    }
    return { ok: true, json: async () => [] };
  });
  const result = await Promise.race([
    ports.dispatchWork({ context, action: { command: "ask_send", args: { chatId, message: "hello" } }, nonce: "ria-3-send" }),
    new Promise((_, reject) => setTimeout(() => reject(new Error("ask_send pending until EOF")), 1000)),
  ]);
  assert.equal(result.status, 202);
  assert.equal(result.body.turn_id, result.body.turnId);
  assert.equal(result.body.chat_id, chatId);
  assert.equal(originalBody.threadId, chatId);
  assert.deepEqual(originalBody.messages, [{ role: "user", content: "hello" }]);
});

test("RIA-6 sparse streaming ask_send with no same-intent outcome is explicit uncertain, never assumed acceptance", async () => {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ paige_turn: { event: "started", state: "WORKING", mode: "pending" } })}\n\n`));
    },
  });
  const ports = portsWith(async (url) => {
    if (url.includes("paige_chat_threads")) return { ok: true, json: async () => [{ id: chatId, caller_user_id: actorId, audience: "workspace", is_archived: false }] };
    if (url.includes("paige_chat_turns")) return { ok: true, json: async () => [] };
    if (url.includes("paige-ai-chat")) {
      return { ok: true, status: 200, headers: { get: (name) => name.toLowerCase() === "content-type" ? "text/event-stream; charset=utf-8" : null }, body, text: () => new Promise(() => {}) };
    }
    return { ok: true, json: async () => [] };
  });
  await assert.rejects(
    ports.dispatchWork({ context, action: { command: "ask_send", args: { chatId, message: "hello" } }, nonce: "ria-6-send" }),
    /uncertain/i,
  );
});

function closedWorkingStream() {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ paige_turn: { event: "started", state: "WORKING", mode: "pending" } })}\n\n`));
      controller.close();
    },
  });
}

test("RIA-7 stream ending after WORKING with no same-intent receipt is uncertain, not 202", async () => {
  const ports = portsWith(async (url) => {
    if (url.includes("paige_chat_threads")) return { ok: true, json: async () => [{ id: chatId, caller_user_id: actorId, audience: "workspace", is_archived: false }] };
    if (url.includes("paige_chat_turns")) return { ok: true, json: async () => [] };
    if (url.includes("paige-ai-chat")) {
      return { ok: true, status: 200, headers: { get: (name) => name.toLowerCase() === "content-type" ? "text/event-stream; charset=utf-8" : null }, body: closedWorkingStream(), text: async () => "" };
    }
    return { ok: true, json: async () => [] };
  });
  await assert.rejects(
    ports.dispatchWork({ context, action: { command: "ask_send", args: { chatId, message: "hello" } }, nonce: "ria-7-send" }),
    /uncertain/i,
  );
});

test("RIA-8 stream ending after WORKING with same-intent receipt returns 202", async () => {
  const ports = portsWith(async (url) => {
    if (url.includes("paige_chat_threads")) return { ok: true, json: async () => [{ id: chatId, caller_user_id: actorId, audience: "workspace", is_archived: false }] };
    if (url.includes("paige_chat_turns")) {
      const intentMatch = /interactive_intent_id=eq\.([^&]+)/.exec(url);
      if (intentMatch) return { ok: true, json: async () => [{ id: id(71), thread_id: chatId, interactive_intent_id: decodeURIComponent(intentMatch[1]) }] };
      return { ok: true, json: async () => [] };
    }
    if (url.includes("paige-ai-chat")) {
      return { ok: true, status: 200, headers: { get: (name) => name.toLowerCase() === "content-type" ? "text/event-stream; charset=utf-8" : null }, body: closedWorkingStream(), text: async () => "" };
    }
    return { ok: true, json: async () => [] };
  });
  const result = await ports.dispatchWork({ context, action: { command: "ask_send", args: { chatId, message: "hello" } }, nonce: "ria-8-send" });
  assert.equal(result.status, 202);
  assert.equal(result.body.chat_id, chatId);
});

test("RIA-9 HTTP 200 error body without same-intent receipt is uncertain, not 202", async () => {
  const ports = portsWith(async (url) => {
    if (url.includes("paige_chat_threads")) return { ok: true, json: async () => [{ id: chatId, caller_user_id: actorId, audience: "workspace", is_archived: false }] };
    if (url.includes("paige_chat_turns")) return { ok: true, json: async () => [] };
    if (url.includes("paige-ai-chat")) {
      return { ok: true, status: 200, headers: { get: () => "application/json" }, text: async () => JSON.stringify({ error: "upstream boom" }), json: async () => ({ error: "upstream boom" }) };
    }
    return { ok: true, json: async () => [] };
  });
  await assert.rejects(
    ports.dispatchWork({ context, action: { command: "ask_send", args: { chatId, message: "hello" } }, nonce: "ria-9-send" }),
    /uncertain/i,
  );
});

test("RIA-4 two omitted-id chat_select refreshes create zero threads and zero creations", async () => {
  let creates = 0;
  const ports = portsWith(async (url) => {
    if (url.includes("rpc/paige_chat_thread_create")) { creates++; return { ok: true, json: async () => id(123) }; }
    if (url.includes("paige_chat_threads")) return { ok: true, json: async () => [{ id: chatId, caller_user_id: actorId, audience: "workspace", is_archived: false, title: "Ask PAIGE", last_message_at: null, message_count: 0, updated_at: null }] };
    if (url.includes("paige_chat_turns")) return { ok: true, json: async () => [{ id: id(90), thread_id: chatId, role: "assistant", content: "hi", seq: 1 }] };
    return { ok: true, json: async () => [] };
  });
  for (let i = 0; i < 2; i++) {
    const result = await ports.dispatchWork({ context, action: { command: "chat_select", args: {} }, nonce: null });
    assert.equal(result.status, 200);
    assert.equal(result.body.length, 1);
    assert.equal(result.body[0].content, "hi");
  }
  assert.equal(creates, 0);
});

test("RIA-5 original 200 SSE scope refusal is NOT acked 202; sender sees the refusal", async () => {
  const refusalFrames = [
    `data: ${JSON.stringify({ paige_turn: { event: "started", state: "WORKING", mode: "pending" } })}\n\n`,
    `data: ${JSON.stringify({ client_scope: { status: "refused", kind: "client", reason: "denied" } })}\n\n`,
    `data: ${JSON.stringify({ paige_turn: { event: "completed", state: "REFUSED", mode: "pending" } })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { content: "I couldn't confirm that client." } }] })}\n\n`,
    `data: [DONE]\n\n`,
  ];
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const frame of refusalFrames) controller.enqueue(encoder.encode(frame));
    },
  });
  const ports = portsWith(async (url) => {
    if (url.includes("paige_chat_threads")) return { ok: true, json: async () => [{ id: chatId, caller_user_id: actorId, audience: "workspace", is_archived: false }] };
    if (url.includes("paige_chat_turns")) return { ok: true, json: async () => [] };
    if (url.includes("paige-ai-chat")) {
      return { ok: true, status: 200, headers: new Headers({ "content-type": "text/event-stream" }), body };
    }
    return { ok: true, json: async () => [] };
  });
  const result = await ports.dispatchWork({ context, action: { command: "ask_send", args: { chatId, message: "hello" } }, nonce: "ria-5-refusal" });
  assert.equal(result.status, 502);
  assert.deepEqual(result.body, { error: "original_refusal" });
});
