import assert from "node:assert/strict";
import { test } from "node:test";
import { createAskWorkHost } from "./hosted-ask-work-adapter.mjs";
import { createOriginalAskWorkPorts } from "./hosted-ask-work-adapter-ports.mjs";

// Provenance: hosted-ask-work-adapter.mjs is Deno's bundle of the recovered
// original ask-work-host.ts sha256 73784c2398625e2856e16616827a956046fc0bb032f0b2239f00229fb311b7ca.
const endpoint = "https://project.supabase.co/rest/v1";
const context = Object.freeze({
  scope: { organization: "org-1", project: "ask-paige", application: "ask-paige", environment: "preview" },
  actorId: "22222222-2222-4222-8222-222222222222",
  sessionId: "session-1",
});
const binding = Object.freeze({
  ...context.scope,
  workId: "44444444-4444-4444-8444-444444444444",
  workVersion: 2, workAttempt: 1,
  turnId: "66666666-6666-4666-8666-666666666666",
  requestId: "req-9", contractRevision: "contract-1",
  servingRelease: "release-1", model: "gpt-test",
  artifactDigest: "a".repeat(64),
});

function setup(responses) {
  const calls = [];
  const controller = new AbortController();
  const monitor = {
    isCurrent: async () => true,
    signalFor: () => controller.signal,
  };
  const ports = createOriginalAskWorkPorts({
    supabaseEndpoint: endpoint,
    delegatedToken: async () => "short-lived-user-jwt",
    authorityMonitor: monitor,
    fetchImpl: async (url, init) => {
      const name = url.split("/rpc/")[1];
      calls.push({ name, body: JSON.parse(init.body) });
      return { ok: true, json: async () => responses[name] ?? { outcome: "absent" } };
    },
  });
  return { ports, calls, controller, host: createAskWorkHost(ports) };
}

test("constructor fails closed without exact endpoint, delegation or monitor", () => {
  const base = { supabaseEndpoint: endpoint, delegatedToken: async () => "t", authorityMonitor: { isCurrent: async () => true } };
  assert.throws(() => createOriginalAskWorkPorts({ ...base, supabaseEndpoint: "http://x/rest/v1" }), TypeError);
  assert.throws(() => createOriginalAskWorkPorts({ ...base, authorityMonitor: null }), TypeError);
});

test("readTurnLease binds the exact original model binding and expiry", async () => {
  const { ports, calls } = setup({
    paige_hosted_work_binding_by_work: { outcome: "bound", data: binding, expiresAt: Math.floor(Date.now() / 1000) + 300 },
  });
  const lease = await ports.readTurnLease(context, binding, new AbortController().signal);
  assert.ok(lease);
  assert.equal(lease.actorId, context.actorId);
  assert.deepEqual(lease.binding, binding);
  assert.equal(calls[0].name, "paige_hosted_work_binding_by_work");
  assert.equal(calls[0].body.p_work, binding.workId);
});

test("a mismatched binding is refused before a lease is issued", async () => {
  const { ports } = setup({
    paige_hosted_work_binding_by_work: { outcome: "bound", data: { ...binding, model: "other" }, expiresAt: Math.floor(Date.now() / 1000) + 300 },
  });
  assert.equal(await ports.readTurnLease(context, binding, new AbortController().signal), null);
});

test("readRecordedWork preserves chatId=null original conversation selection", async () => {
  const threadId = "11111111-1111-4111-8111-111111111111";
  const work = {
    scope: context.scope, actorId: context.actorId, chatId: threadId,
    workId: binding.workId, workVersion: 2, workAttempt: 1,
  };
  const controller = new AbortController();
  const recordedResponse = { outcome: "recorded", work, cursor: null, events: [] };
  const host = createAskWorkHost(createOriginalAskWorkPorts({
    supabaseEndpoint: endpoint,
    delegatedToken: async () => "short-lived-user-jwt",
    authorityMonitor: { isCurrent: async () => true, signalFor: () => controller.signal },
    fetchImpl: async (url, init) => {
      if (url.includes("/rest/v1/paige_chat_threads?")) {
        return { ok: true, json: async () => [{ id: threadId, caller_user_id: context.actorId, audience: "workspace", is_archived: false }] };
      }
      if (url.includes("/rest/v1/rpc/paige_hosted_work_recorded")) {
        assert.equal(JSON.parse(init.body).p_thread, threadId);
        return { ok: true, json: async () => recordedResponse };
      }
      return { ok: true, json: async () => ({}) };
    },
  }));
  const recorded = await host.openRecordedWork(context, { chatId: null, after: null }, new AbortController().signal);
  assert.ok(recorded);
  assert.equal(recorded.workId, binding.workId);
});

test("adapter acquireLease uses the recovered original algorithm end-to-end", async () => {
  const { host, controller } = setup({
    paige_hosted_work_binding_by_work: { outcome: "bound", data: binding, expiresAt: Math.floor(Date.now() / 1000) + 300 },
  });
  const turn = new AbortController();
  const lease = await host.acquireLease(context, binding, turn.signal);
  assert.ok(lease);
  assert.equal(lease.signal.aborted, false);
  controller.abort();
  assert.equal(lease.signal.aborted, true);
});

test("readRecordedWork reopens original turns as SSE frames with cursor law", async () => {
  const work = {
    scope: context.scope, actorId: context.actorId, chatId: "11111111-1111-4111-8111-111111111111",
    workId: binding.workId, workVersion: 2, workAttempt: 1,
  };
  const { host } = setup({
    paige_hosted_work_recorded: {
      outcome: "recorded", work, cursor: null,
      events: [{ id: "66666666-6666-4666-8666-666666666666", data: { seq: 1, role: "user", content: "hello" } }],
    },
  });
  const recorded = await host.openRecordedWork(context, { chatId: work.chatId, after: null }, new AbortController().signal);
  assert.ok(recorded);
  assert.equal(recorded.workId, binding.workId);
  const reader = recorded.events.getReader();
  const text = new TextDecoder().decode((await reader.read()).value);
  assert.match(text, /^id: 66666666-6666-4666-8666-666666666666\ndata: /);
  await reader.cancel();
});

test("original event data is serialized verbatim, including null", async () => {
  const work = {
    scope: context.scope, actorId: context.actorId, chatId: "11111111-1111-4111-8111-111111111111",
    workId: binding.workId, workVersion: 2, workAttempt: 1,
  };
  const eventId = "66666666-6666-4666-8666-666666666666";
  const { host } = setup({
    paige_hosted_work_recorded: { outcome: "recorded", work, cursor: null, events: [{ id: eventId, data: null }] },
  });
  const recorded = await host.openRecordedWork(context, { chatId: work.chatId, after: null }, new AbortController().signal);
  const reader = recorded.events.getReader();
  const text = new TextDecoder().decode((await reader.read()).value);
  assert.match(text, /data: null/);
  assert.doesNotMatch(text, /data: \{\}/);
  await reader.cancel();
});
