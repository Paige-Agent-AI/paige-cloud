import assert from "node:assert/strict";
import { test } from "node:test";
import { createOriginalConversationResolver } from "./hosted-work-conversation-resolver.mjs";

const endpoint = "https://project.supabase.co/rest/v1";
const context = {
  scope: { organization: "org-1", project: "ask-paige", application: "ask-paige", environment: "preview" },
  actorId: "actor-1", sessionId: "session-1",
};
const threadId = "11111111-1111-4111-8111-111111111111";
const intentId = "33333333-3333-4333-8333-333333333333";
const turnId = "22222222-2222-4222-8222-222222222222";

function setup(rows) {
  const calls = [];
  const resolver = createOriginalConversationResolver({
    supabaseEndpoint: endpoint,
    delegatedToken: async () => "short-lived-user-jwt",
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return { ok: true, json: async () => rows };
    },
  });
  return { resolver, calls };
}

test("constructor fails closed on invalid endpoint or ports", () => {
  const base = { supabaseEndpoint: endpoint, delegatedToken: async () => "j" };
  assert.throws(() => createOriginalConversationResolver({ ...base, supabaseEndpoint: "http://x/rest/v1" }), TypeError);
  assert.throws(() => createOriginalConversationResolver({ ...base, delegatedToken: null }), TypeError);
});

test("resolves a chatId through the original RLS thread read with the delegated JWT", async () => {
  const { resolver, calls } = setup([{ id: threadId, caller_user_id: context.actorId, tenant_id: "t", audience: "workspace", is_archived: false, interactive_latest_intent: intentId }]);
  const result = await resolver({ context, args: { chatId: threadId }, command: "ask_send" });
  assert.deepEqual(result, { threadId, requestIntentId: intentId });
  assert.match(calls[0].url, /\/paige_chat_threads\?/);
  assert.equal(calls[0].init.headers.authorization, "Bearer short-lived-user-jwt");
});

test("ask_cancel resolves the intent FROM the original turn row", async () => {
  const resolver = createOriginalConversationResolver({
    supabaseEndpoint: endpoint,
    delegatedToken: async () => "short-lived-user-jwt",
    fetchImpl: async url => {
      if (url.includes("paige_chat_turns")) return { ok: true, json: async () => [{ id: turnId, thread_id: threadId, interactive_intent_id: intentId }] };
      if (url.includes("paige_chat_threads")) return { ok: true, json: async () => [{ id: threadId, caller_user_id: context.actorId, audience: "workspace", is_archived: false }] };
      return { ok: true, json: async () => [] };
    },
  });
  const result = await resolver({ context, args: { turnId }, command: "ask_cancel" });
  assert.deepEqual(result, { threadId, requestIntentId: intentId, turnId });
});

test("absent, foreign or malformed records fail closed", async () => {
  for (const rows of [[], [{ id: threadId }], [{}]]) {
    const { resolver } = setup(rows);
    assert.equal(await resolver({ context, args: { chatId: threadId }, command: "ask_send" }), null);
  }
  const { resolver } = setup([]);
  assert.equal(await resolver({ context, args: { chatId: "not-a-uuid" }, command: "ask_send" }), null);
  assert.equal(await resolver({ context, args: { turnId }, command: "ask_cancel" }), null);
});
