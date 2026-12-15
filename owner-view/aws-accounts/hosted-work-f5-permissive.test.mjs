import assert from "node:assert/strict";
import { test } from "node:test";
import { createOriginalAskExecutionPorts } from "./hosted-work-original-execution.mjs";
import { createOriginalConversationResolver } from "./hosted-work-conversation-resolver.mjs";
import { createAskWorkHost } from "./hosted-ask-work-adapter.mjs";
import { createOriginalAskWorkPorts } from "./hosted-ask-work-adapter-ports.mjs";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const actorId = id(1);
const chatId = id(2);
const otherId = id(99);
const context = { scope: { organization: "o", project: "p", application: "a", environment: "e" }, actorId, sessionId: "s" };
const supabaseEndpoint = "https://project.supabase.co/rest/v1";
const chatEndpoint = "https://project.supabase.co";
const monitor = { isCurrent: async () => true, signalFor: () => new AbortController().signal };

function execution(fetchImpl) {
  return createOriginalAskExecutionPorts({ supabaseEndpoint, chatEndpoint, delegatedToken: async () => "jwt", authorityMonitor: monitor, fetchImpl });
}

function ok(value) { return { ok: true, json: async () => value, status: 200, text: async () => "" }; }

test("F5 permissive backend cannot inject foreign / archived / non-workspace chat_list rows or extra private fields", async () => {
  const ports = execution(async () => ok([{
    id: otherId, caller_user_id: "foreign", audience: "other", is_archived: true,
    title: "foreign secret", last_message_at: null, message_count: 1, updated_at: null, secret: "no",
  }]));
  const result = await ports.dispatchWork({ context, action: { command: "chat_list", args: {} }, nonce: null });
  assert.deepEqual(result, { status: 200, body: [] });
  assert.equal(JSON.stringify(result).includes("secret"), false);
});

test("F5 permissive backend cannot inject owned conversation + foreign turn content in chat_select", async () => {
  const ports = execution(async url => {
    if (url.includes("paige_chat_threads")) return ok([{ id: chatId, caller_user_id: actorId, audience: "workspace", is_archived: false }]);
    if (url.includes("paige_chat_turns")) return ok([{ id: id(50), thread_id: otherId, role: "assistant", content: "foreign secret", seq: 1 }]);
    return ok([]);
  });
  const result = await ports.dispatchWork({ context, action: { command: "chat_select", args: { id: chatId } }, nonce: null });
  assert.deepEqual(result, { status: 200, body: [] });
  assert.equal(JSON.stringify(result).includes("foreign secret"), false);
});

test("F5 chat_list scan failure is not an empty conversation list", async () => {
  const ports = execution(async () => ({ ok: false, json: async () => [] }));
  await assert.rejects(() => ports.dispatchWork({ context, action: { command: "chat_list", args: {} }, nonce: null }));
});

test("F5 ask_cancel requires returned id + thread + intent + owned conversation; wrong returned id cannot dispatch", async () => {
  const requestedTurnId = id(60);
  let dispatched = false;
  const ports = execution(async url => {
    if (url.includes("paige_chat_turns")) return ok([{ id: id(61), thread_id: chatId, interactive_intent_id: id(62) }]);
    if (url.includes("paige_chat_threads")) return ok([{ id: chatId, caller_user_id: actorId, audience: "workspace", is_archived: false }]);
    if (url.includes("paige-ai-chat")) { dispatched = true; return ok({}); }
    return ok([]);
  });
  const result = await ports.dispatchWork({ context, action: { command: "ask_cancel", args: { turnId: requestedTurnId } }, nonce: "cancel-x" });
  assert.notEqual(result.status, 202);
  assert.equal(dispatched, false);
});

test("F5 ordinary conversation resolver returns caller-owned workspace not-archived exact id only", async () => {
  for (const change of [{ caller_user_id: "foreign" }, { caller_user_id: actorId, audience: "other" },
    { caller_user_id: actorId, audience: "workspace", is_archived: true }, { id: otherId, caller_user_id: actorId, audience: "workspace", is_archived: false }]) {
    const resolver = createOriginalConversationResolver({ supabaseEndpoint, delegatedToken: async () => "jwt",
      fetchImpl: async () => ok([{ id: chatId, caller_user_id: actorId, audience: "workspace", is_archived: false, ...change }]) });
    assert.equal(await resolver({ context, args: { chatId }, command: "ask_send" }), null);
  }
});

test("F5 recorded chatId=null verifies returned ownership + ids + original after turn + conversation", async () => {
  async function recorded(threads, after = null, turns = []) {
    const calls = [];
    const host = createAskWorkHost(createOriginalAskWorkPorts({ supabaseEndpoint, delegatedToken: async () => "jwt", authorityMonitor: monitor,
      fetchImpl: async url => {
        calls.push(url);
        if (url.includes("paige_chat_threads")) return ok(threads);
        if (url.includes("paige_chat_turns")) return ok(turns);
        if (url.includes("paige_hosted_work_recorded")) return ok({ outcome: "recorded", work: {}, events: [] });
        return ok({});
      } }));
    const result = await host.openRecordedWork(context, { chatId: null, after }, new AbortController().signal);
    void result;
    return calls;
  }
  const foreign = { id: chatId, caller_user_id: "foreign", audience: "workspace", is_archived: false };
  const archived = { id: chatId, caller_user_id: actorId, audience: "workspace", is_archived: true };
  const wrongId = { id: "", caller_user_id: actorId, audience: "workspace", is_archived: false };
  for (const row of [foreign, archived, wrongId]) {
    const calls = await recorded([row]);
    assert.equal(calls.some(url => url.includes("paige_hosted_work_recorded")), false);
  }
  const afterId = id(70);
  const wrongAfterId = await recorded([foreign], afterId, [{ id: id(71), thread_id: chatId }]);
  assert.equal(wrongAfterId.some(url => url.includes("paige_hosted_work_recorded")), false);
  const wrongAfterThread = await recorded([foreign], afterId, [{ id: afterId, thread_id: otherId }]);
  assert.equal(wrongAfterThread.some(url => url.includes("paige_hosted_work_recorded")), false);
});
