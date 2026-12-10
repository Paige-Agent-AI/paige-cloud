import assert from "node:assert/strict";
import { test } from "node:test";
import { createHostedAskTransport } from "./hosted-ask-transport.mjs";

const origin = "https://ask.example";
const scope = { organization: "org", project: "ask-paige", application: "ask-paige", environment: "preview" };
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function command(body, extra = {}) {
  return new Request(origin + "/api/ask/v1/commands", {
    method: "POST",
    headers: { origin, "content-type": "application/json", "idempotency-key": "operation-1", ...extra },
    body: JSON.stringify(body),
  });
}

function harness(overrides = {}) {
  const authority = new AbortController();
  const audit = { invokes: 0, subscriptions: 0, cancelled: 0 };
  let controller;
  const stream = new ReadableStream({
    start(ctl) { controller = ctl; },
    cancel() { audit.cancelled += 1; },
  });
  const handle = createHostedAskTransport({
    origin, scope,
    resolveSession: overrides.session ?? (() => ({ scope, actorId: "actor", sessionId: "session", signal: authority.signal })),
    invokeOriginal(context, action, nonce) {
      audit.invokes += 1;
      audit.invocation = { context, action, nonce };
      authority.signal.throwIfAborted();
      return { status: 202, body: { turn_id: "from-original" } };
    },
    openOriginalEvents(context, cursor, signal) {
      audit.subscriptions += 1;
      audit.observed = { context, cursor, signal };
      if (overrides.events) return overrides.events;
      controller.enqueue(encoder.encode("event: ready\ndata: {}\n\n"));
      return stream;
    },
  });
  return { handle, audit, controller, authority };
}

test("normal same-origin send invokes only the scoped original command with caller idempotency", async () => {
  const { handle, audit } = harness();
  const r = await handle(command({ command: "ask_send", args: { chatId: "chat-1", message: "Hello" } }));
  assert.equal(r.status, 202);
  assert.deepEqual(await r.json(), { turn_id: "from-original" });
  assert.deepEqual(audit.invocation, {
    context: { scope, actorId: "actor", sessionId: "session" },
    action: { command: "ask_send", args: { chatId: "chat-1", message: "Hello" } },
    nonce: "operation-1",
  });
});

test("explicit approval confirmations forward on ask_resume; malformed confirmations never dispatch", async () => {
  const { handle, audit } = harness();
  const fp = `${"a".repeat(16)}:11111111-1111-4111-8111-111111111111`;
  const r = await handle(command({ command: "ask_resume", args: { chatId: "chat-1", confirmations: [fp] } }));
  assert.equal(r.status, 202);
  assert.deepEqual(audit.invocation.action, { command: "ask_resume", args: { chatId: "chat-1", confirmations: [fp] } });
  assert.equal((await handle(command({ command: "ask_resume", args: { chatId: "chat-1", confirmations: ["not-a-token"] } }))).status, 400);
  assert.equal((await handle(command({ command: "ask_resume", args: { chatId: "chat-1", confirmations: [] } }))).status, 400);
  assert.equal(audit.invokes, 1);
});

test("cross-origin, wrong scope and native command or authority injection never dispatch", async () => {
  const { handle, audit } = harness();
  assert.equal((await handle(command({ command: "ask_status" }, { origin: "https://other.example" }))).status, 404);
  for (const commandBody of [
    { command: "terminal_run", args: { command: "whoami" } },
    { command: "ask_send", args: { chatId: "x", message: "hello", useOpenrouterFree: true } },
    { command: "ask_cancel", args: { turnId: "x", scope } },
    { command: "ask_send", args: { chatId: "x", message: "x".repeat(33_000) } },
  ]) {
    assert.equal((await handle(command(commandBody))).status, 400);
  }
  const foreign = harness({ session: () => ({ scope: { ...scope, organization: "other" } }) });
  assert.equal((await foreign.handle(command({ command: "ask_status" }))).status, 404);
  assert.equal(audit.invokes, 0);
  assert.equal(foreign.audit.invokes, 0);
});

test("the original events stream supplies ready and scoped replay, then stops on withdrawal", async () => {
  const { handle, audit, authority } = harness();
  const response = await handle(new Request(origin + "/api/ask/v1/events", { headers: { "last-event-id": "opaque-1" } }));
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  assert.equal(decoder.decode((await reader.read()).value), "event: ready\ndata: {}\n\n");
  assert.equal(audit.observed.cursor, "opaque-1");
  assert.deepEqual(audit.observed.context, { scope, actorId: "actor", sessionId: "session" });
  const pending = reader.read();
  authority.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(audit.observed.signal.aborted, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(audit.cancelled, 1);
});

test("an unavailable original event port cannot return a ready stream", async () => {
  const { handle } = harness({ events: {} });
  const response = await handle(new Request(origin + "/api/ask/v1/events"));
  assert.equal(response.status, 503);
  assert.equal(response.body, null);
});

test("durable chat list and selection bind the same signed-in original actor", async () => {
  const { handle, audit } = harness();
  const send = body => new Request(origin + "/api/ask/v1/commands", {
    method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  assert.equal((await handle(send({ command: "chat_list" }))).status, 202);
  assert.equal(audit.invocation.context.actorId, "actor");
  assert.equal(audit.invocation.nonce, null);
  assert.equal((await handle(send({ command: "chat_select" }))).status, 202);
  assert.equal((await handle(send({ command: "chat_select", args: { id: "chat-1" } }))).status, 400);
  assert.equal((await handle(command({ command: "chat_select", args: { id: "chat-1", accountId: "other" } }))).status, 400);
  assert.equal((await handle(command({ command: "chat_select", args: { id: "chat-1" } }))).status, 202);
  assert.deepEqual(audit.invocation.action, { command: "chat_select", args: { id: "chat-1" } });
  assert.equal(audit.invokes, 3);
});
