import assert from "node:assert/strict";
import { test } from "node:test";
import { createOriginalAskExecutionPorts } from "./hosted-work-original-execution.mjs";

const context = { scope: { organization: "o", project: "p", application: "a", environment: "e" }, actorId: "actor-1", sessionId: "s" };
const threadId = "11111111-1111-4111-8111-111111111111";
const turnId = "22222222-2222-4222-8222-222222222222";
const endpoint = "https://project.supabase.co/rest/v1";
const chat = "https://project.supabase.co";

function setup() {
  const calls = [];
  const ports = createOriginalAskExecutionPorts({
    supabaseEndpoint: endpoint, chatEndpoint: chat,
    delegatedToken: async () => "jwt",
    authorityMonitor: { isCurrent: async () => true, signalFor: () => new AbortController().signal },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url.includes("paige_chat_threads") && url.includes("order=last_message_at")) {
        return { ok: true, json: async () => [{ id: threadId, caller_user_id: context.actorId, audience: "workspace", is_archived: false,
          title: "Ask PAIGE", last_message_at: null, message_count: 0, updated_at: null }] };
      }
      if (url.includes("paige_chat_threads")) return { ok: true, json: async () => [{ id: threadId, caller_user_id: context.actorId, audience: "workspace", is_archived: false }] };
      if (url.includes("paige_chat_turns")) return { ok: true, json: async () => [] };
      if (url.includes("paige_chat_thread_create")) return { ok: true, json: async () => threadId };
      return { ok: true, json: async () => [] };
    },
  });
  return { ports, calls };
}

test("chat_list reads original threads; chat_select reads turns and omitted-id refresh is read-only", async () => {
  const { ports, calls } = setup();
  const list = await ports.dispatchWork({ context, action: { command: "chat_list", args: {} }, nonce: null });
  assert.equal(list.status, 200);
  assert.equal(list.body[0].id, threadId);

  const selected = await ports.dispatchWork({ context, action: { command: "chat_select", args: { id: threadId } }, nonce: null });
  assert.equal(selected.status, 200);

  const created = await ports.dispatchWork({ context, action: { command: "chat_select", args: {} }, nonce: null });
  assert.equal(created.status, 200);
  assert.deepEqual(created.body, []);
  assert.equal(calls.some(c => c.url.includes("paige_chat_thread_create")), false);
});

test("ask_receipts reads original recorded receipts and returns an honest empty projection", async () => {
  const { ports } = setup();
  const receipts = await ports.dispatchWork({ context, action: { command: "ask_receipts", args: {} }, nonce: null });
  assert.equal(receipts.status, 200);
  assert.deepEqual(receipts.body, []);
});

test("acquireLease checks current authority before any original conversation read", async () => {
  const ports = createOriginalAskExecutionPorts({
    supabaseEndpoint: endpoint, chatEndpoint: chat,
    delegatedToken: async () => { throw new Error("must not read"); },
    authorityMonitor: { isCurrent: async () => false, signalFor: () => new AbortController().signal },
  });
  assert.equal(await ports.acquireLease(context, new AbortController().signal), null);
  assert.equal(await ports.acquireLease(context, new AbortController().signal, turnId), null);
});
