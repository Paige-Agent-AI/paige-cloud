import assert from "node:assert/strict";
import { test } from "node:test";
import { createOriginalAskExecutionPorts } from "./hosted-work-original-execution.mjs";

const context = {
  scope: { organization: "o", project: "p", application: "a", environment: "e" },
  actorId: "22222222-2222-4222-8222-222222222222", sessionId: "session-1",
};
const chatId = "11111111-1111-4111-8111-111111111111";
const turnId = "33333333-3333-4333-8333-333333333333";

function foreignPorts(calls) {
  return createOriginalAskExecutionPorts({
    supabaseEndpoint: "https://project.supabase.co/rest/v1",
    chatEndpoint: "https://project.supabase.co",
    delegatedToken: async () => "jwt",
    authorityMonitor: { isCurrent: async () => true, signalFor: () => new AbortController().signal },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url.includes("paige_chat_threads")) {
        // A permissive/foreign-returning backend cannot bypass explicit
        // ownership checks on values that were returned.
        return { ok: true, json: async () => [{
          id: chatId, caller_user_id: "99999999-9999-4999-8999-999999999999",
          audience: "workspace", is_archived: false, thread_id: chatId, interactive_intent_id: context.actorId,
        }] };
      }
      return { ok: true, json: async () => [] };
    },
  });
}

test("foreign-visible conversation rows never reach original dispatch or conversation reads", async () => {
  const calls = [];
  const ports = foreignPorts(calls);

  const sent = await ports.dispatchWork({ context, action: { command: "ask_send", args: { chatId, message: "hi" } }, nonce: "nonce-1" });
  assert.equal(sent.status, 404);
  const selected = await ports.dispatchWork({ context, action: { command: "chat_select", args: { id: chatId } }, nonce: null });
  assert.equal(selected.status, 404);
  assert.equal(calls.filter(c => c.url.includes("/functions/v1/paige-ai-chat")).length, 0);
});

test("foreign-visible cancel turn threads are refused before dispatch", async () => {
  const calls = [];
  const ports = createOriginalAskExecutionPorts({
    supabaseEndpoint: "https://project.supabase.co/rest/v1",
    chatEndpoint: "https://project.supabase.co",
    delegatedToken: async () => "jwt",
    authorityMonitor: { isCurrent: async () => true, signalFor: () => new AbortController().signal },
    fetchImpl: async url => {
      calls.push(url);
      if (url.includes("paige_chat_turns")) return { ok: true, json: async () => [{ id: turnId, thread_id: chatId, interactive_intent_id: context.actorId }] };
      if (url.includes("paige_chat_threads")) return { ok: true, json: async () => [{ id: chatId, caller_user_id: "99999999-9999-4999-8999-999999999999", audience: "workspace", is_archived: false }] };
      return { ok: true, json: async () => [] };
    },
  });
  const cancelled = await ports.dispatchWork({ context, action: { command: "ask_cancel", args: { turnId } }, nonce: "cancel-1" });
  // `createOriginalDispatchPorts` treats a null resolver result as a
  // definitive original refusal? No: it returns 404 before dispatch. Accept
  // only the honest refusal statuses, never original dispatch.
  assert.ok(cancelled.status === 404 || cancelled.status === 503);
  assert.equal(calls.some(url => url.includes("/functions/v1/paige-ai-chat")), false);
});
