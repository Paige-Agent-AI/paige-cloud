import assert from "node:assert/strict";
import { test } from "node:test";
import { createOriginalAskExecutionPorts } from "./hosted-work-original-execution.mjs";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const actorId = id(1);
const chatId = id(2);
const intentId = id(3);
const workId = id(4);
const context = { scope: { organization: "o", project: "p", application: "a", environment: "e" }, actorId, sessionId: "session-1" };
const supabaseEndpoint = "https://project.supabase.co/rest/v1";
const chatEndpoint = "https://project.supabase.co";

function fixture(originalTurns, chatRows = []) {
  const calls = [];
  let originalBody;
  const ports = createOriginalAskExecutionPorts({
    supabaseEndpoint, chatEndpoint, delegatedToken: async () => "short-lived-user-jwt",
    authorityMonitor: { isCurrent: async () => true, signalFor: () => new AbortController().signal },
    fetchImpl: async (url, init = {}) => {
      calls.push({ url, init });
      if (url.includes("paige_chat_threads")) {
        if (url.includes("order=last_message_at")) return { ok: true, json: async () => [{ id: chatId, caller_user_id: actorId, audience: "workspace", is_archived: false }] };
        return { ok: true, json: async () => [{ id: chatId, caller_user_id: actorId, audience: "workspace", is_archived: false }] };
      }
      if (url.includes("paige_chat_turns")) {
        const intentMatch = /interactive_intent_id=eq\.([^&]+)/.exec(url);
        if (intentMatch) return { ok: true, json: async () => [{ id: id(71), thread_id: chatId, interactive_intent_id: decodeURIComponent(intentMatch[1]) }] };
        return { ok: true, json: async () => originalTurns.map(turn => ({ thread_id: chatId, ...turn })) };
      }
      if (url.includes("/functions/v1/paige-ai-chat")) {
        originalBody = JSON.parse(init.body);
        return { ok: true, status: 200, text: async () => "" };
      }
      return { ok: true, json: async () => chatRows };
    },
  });
  return { ports, calls, originalBody: () => originalBody };
}

test("real original execution routes approval tokens from original WAIT_APPROVAL, not invented tokens", async () => {
  const fp = `${"a".repeat(16)}:${id(50)}`;
  const turn = { id: id(60), role: "assistant", content: "Review proposed changes", seq: 1, created_at: "2026-12-10T15:00:00Z",
    interactive_intent_id: intentId, interactive_terminal_state: "WAIT_APPROVAL", bundle_ref: {
      turn_state: { v: 1, state: "WAIT_APPROVAL" }, interactive: { request_intent_id: intentId }, paige_confirm: [{ tool: "x", summary: "x", fingerprint: fp }],
    } };
  const f = fixture([turn]);
  // ask_resume now requires explicit confirmations in args (affirmative human choice)
  const result = await f.ports.dispatchWork({
    context, action: { command: "ask_resume", args: { chatId, confirmations: [fp] } }, nonce: "resume-approval"
  });
  assert.equal(result.status, 202);
  assert.deepEqual(f.originalBody().approvedConfirmations, [fp]);
  assert.deepEqual(f.originalBody().messages, [{ role: "user", content: "Approved — run it." }]);
  assert.equal(f.originalBody().interactive.supersedesIntentId, intentId);
});

test("ask_resume without explicit confirmations returns 409 for pending approval", async () => {
  const fp = `${"a".repeat(16)}:${id(50)}`;
  const turn = { id: id(60), role: "assistant", content: "Review proposed changes", seq: 1, created_at: "2026-12-10T15:00:00Z",
    interactive_intent_id: intentId, interactive_terminal_state: "WAIT_APPROVAL", bundle_ref: {
      turn_state: { v: 1, state: "WAIT_APPROVAL" }, interactive: { request_intent_id: intentId }, paige_confirm: [{ tool: "x", summary: "x", fingerprint: fp }],
    } };
  const f = fixture([turn]);
  // Generic ask_resume without confirmations presents pending decision (409), no dispatch
  const result = await f.ports.dispatchWork({ context, action: { command: "ask_resume", args: { chatId } }, nonce: "resume-approval-pending" });
  assert.equal(result.status, 409);
  assert.equal(result.body.error, "answer_required");
  assert.equal(result.body.askId, intentId);
});

test("real original execution routes researchResume only from readable original WAIT_WORK", async () => {
  const turn = { id: id(61), role: "assistant", content: "Research accepted", seq: 1, created_at: "2026-12-10T15:00:00Z",
    interactive_intent_id: intentId, interactive_terminal_state: "WAIT_WORK", bundle_ref: { turn_state: { v: 1, state: "WAIT_WORK" },
      interactive: { request_intent_id: intentId, effects: [{ tool: "deep_research", outcome: "durable_accepted", work_id: workId }] } } };
  const f = fixture([turn]);
  const result = await f.ports.dispatchWork({ context, action: { command: "ask_resume", args: { chatId } }, nonce: "resume-research" });
  assert.equal(result.status, 202);
  assert.equal(f.originalBody().requestIntentId, intentId);
  assert.deepEqual(f.originalBody().researchResume, { workId });
  assert.deepEqual(Object.keys(f.originalBody()).sort(), ["interactive", "messages", "requestIntentId", "researchResume", "threadId"]);
});

test("explicit null ask_send chatId creates one original conversation; it never reuses currentChatId", async () => {
  const newChatId = id(99);
  let created = 0;
  let originalBody;
  let sawCurrentChatQuery = false;
  const ports = createOriginalAskExecutionPorts({
    supabaseEndpoint, chatEndpoint, delegatedToken: async () => "jwt",
    authorityMonitor: { isCurrent: async () => true, signalFor: () => new AbortController().signal },
    fetchImpl: async (url, init = {}) => {
      if (url.includes("rpc/paige_chat_thread_create")) { created++; return { ok: true, json: async () => newChatId }; }
      if (url.includes("paige_chat_threads")) {
        if (url.includes("order=last_message_at")) sawCurrentChatQuery = true;
        return { ok: true, json: async () => [{ id: newChatId, caller_user_id: actorId, audience: "workspace", is_archived: false }] };
      }
      if (url.includes("paige_chat_turns")) {
        const intentMatch = /interactive_intent_id=eq\.([^&]+)/.exec(url);
        if (intentMatch) return { ok: true, json: async () => [{ id: id(71), thread_id: newChatId, interactive_intent_id: decodeURIComponent(intentMatch[1]) }] };
      }
      if (url.includes("/functions/v1/paige-ai-chat")) { originalBody = JSON.parse(init.body); return { ok: true, status: 200, text: async () => "" }; }
      return { ok: true, json: async () => [] };
    },
  });
  await ports.dispatchWork({ context, action: { command: "ask_send", args: { chatId: null, message: "hello" } }, nonce: "new-chat" });
  assert.equal(created, 1);
  assert.equal(sawCurrentChatQuery, false);
  assert.equal(originalBody.threadId, newChatId);
  assert.deepEqual(originalBody.messages, [{ role: "user", content: "hello" }]);
});

test("ordinary ask_send on an original unanswered ASK_USER becomes original resume, not an unrelated message", async () => {
  const askId = id(73);
  const question = { id: id(74), role: "assistant", content: "Which start date?", seq: 1, created_at: "2026-12-10T15:00:00Z",
    interactive_intent_id: intentId, interactive_terminal_state: "ASK_USER", bundle_ref: { turn_state: { v: 1, state: "ASK_USER" },
      paige_ask: { v: 1, ask_id: askId, question: "Which start date?", options: [], multi: false, allow_other: true, needs: null, objective: null } } };
  const f = fixture([question]);
  await f.ports.dispatchWork({ context, action: { command: "ask_send", args: { chatId, message: "November 1" } }, nonce: "answer-1" });
  assert.deepEqual(f.originalBody().messages, [{ role: "user", content: "November 1" }]);
  assert.deepEqual(f.originalBody().resume, { kind: "answer", ask_id: askId });
  assert.equal("approvedConfirmations" in f.originalBody(), false);
});

test("real original execution recovers actual claimed answer; live unanswered ASK_USER returns answer_required", async () => {
  const askId = id(70);
  const question = { id: id(71), role: "assistant", content: "Which start date?", seq: 1, created_at: "2026-12-10T15:00:00Z",
    interactive_intent_id: intentId, interactive_terminal_state: "ASK_USER", bundle_ref: { turn_state: { v: 1, state: "ASK_USER" },
      paige_ask: { v: 1, ask_id: askId, question: "Which start date?", options: [], multi: false, allow_other: true, needs: null, objective: null } } };
  const claimed = { id: id(72), role: "user", content: "November 1", seq: 2, created_at: "2026-12-10T15:01:00Z",
    bundle_ref: { paige_resume: { kind: "answer", key: `answer:${askId}`, from_turn_id: question.id } } };
  const recovered = fixture([claimed, question]);
  await recovered.ports.dispatchWork({ context, action: { command: "ask_resume", args: { chatId } }, nonce: "resume-answer" });
  assert.deepEqual(recovered.originalBody().messages, [{ role: "user", content: "November 1" }]);
  assert.deepEqual(recovered.originalBody().resume, { kind: "answer", ask_id: askId });

  const pending = fixture([question]);
  const result = await pending.ports.dispatchWork({ context, action: { command: "ask_resume", args: { chatId } }, nonce: "resume-answer-2" });
  assert.equal(result.status, 409);
  assert.deepEqual(result.body, { error: "answer_required", askId });
});

test("real original execution ask_receipts reads only caller-owned recorded receipts + honestly maps missing fields", async () => {
  const createdAt = "2026-12-10T15:20:00.000Z";
  const effect = { tool: "plan_set_reminder", outcome: "reported_success" };
  const turn = { id: id(80), role: "assistant", content: "not receipt prose", seq: 1, created_at: createdAt, model: "actual-model",
    interactive_intent_id: intentId, bundle_ref: { interactive: { request_intent_id: intentId, effects: [effect] } } };
  const f = fixture([turn]);
  const result = await f.ports.dispatchWork({ context, action: { command: "ask_receipts", args: {} }, nonce: null });
  assert.equal(result.status, 200);
  assert.equal(result.body.length, 1);
  assert.equal(result.body[0].timestamp, Date.parse(createdAt));
  assert.equal(result.body[0].turn_id, intentId);
  assert.equal(result.body[0].tool, "plan_set_reminder");
  assert.equal(result.body[0].outcome, "reported_success");
  assert.equal(result.body[0].details, JSON.stringify(effect));
  assert.equal(result.body[0].summary, "");
  assert.equal(result.body[0].gateway, "");
  assert.equal(result.body[0].actor, "unknown");
  assert.ok(f.calls.some(c => c.url.includes(`caller_user_id=eq.${actorId}`)));
});
