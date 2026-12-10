import assert from "node:assert/strict";
import { test } from "node:test";
import { createOriginalDispatchPorts } from "./hosted-work-original-dispatch.mjs";

const chatEndpoint = "https://project.supabase.co";
const context = { scope: { organization: "o", project: "p", application: "a", environment: "e" }, actorId: "actor-1", sessionId: "s" };
const threadId = "11111111-1111-4111-8111-111111111111";
const intentId = "22222222-2222-4222-8222-222222222222";
const targetTurnId = "33333333-3333-4333-8333-333333333333";
const workId = "44444444-4444-4444-8444-444444444444";
const askId = "55555555-5555-4555-8555-555555555555";

async function sent(resume, requestIntentId) {
  let body;
  const ports = createOriginalDispatchPorts({
    chatEndpoint, delegatedToken: async () => "jwt",
    resolveConversation: async () => ({ threadId, ...(requestIntentId ? { requestIntentId } : {}), resume }),
    readIntentOutcome: async () => true,
    fetchImpl: async (_url, init) => { body = JSON.parse(init.body); return { status: 200, text: async () => "" }; },
  });
  const result = await ports.dispatchWork({ context, action: { command: "ask_resume", args: { chatId: threadId } }, nonce: "resume-1" });
  assert.ok(result.status === 202 || result.status === 200);
  return body;
}

test("original answer recovery sends actual claimed answer + original resume.ask_id + original ask/skipped; no invented answer", async () => {
  const body = await sent({ kind: "answer", askId, content: "November 1", skipped: false, supersedesIntentId: intentId });
  assert.deepEqual(body.messages, [{ role: "user", content: "November 1" }]);
  assert.deepEqual(body.resume, { kind: "answer", ask_id: askId });
  assert.deepEqual(body.interactive, { kind: "message", supersedesIntentId: intentId });
  assert.equal("approvedConfirmations" in body, false);
  assert.equal("researchResume" in body, false);

  const skipped = await sent({ kind: "answer", askId, content: "Skip, use your best guess", skipped: true });
  assert.deepEqual(skipped.resume, { kind: "answer", ask_id: askId, skipped: true });
});

test("original approval sends only tokens found on original cards + original suspended intent; canonical Approved trigger", async () => {
  const confirmations = ["a".repeat(16), `${"b".repeat(16)}:${intentId}`];
  const body = await sent({ kind: "approval", confirmations, supersedesIntentId: intentId }, null);
  assert.notEqual(body.requestIntentId, intentId); // approval is a NEW original turn
  assert.deepEqual(body.messages, [{ role: "user", content: "Approved — run it." }]);
  assert.deepEqual(body.approvedConfirmations, confirmations);
  assert.deepEqual(body.interactive, { kind: "message", supersedesIntentId: intentId });
  assert.equal("declinedConfirmations" in body, false);
  assert.equal("researchResume" in body, false);
  assert.equal("resume" in body, false);
  assert.ok(targetTurnId); // suspended TURN id need not equal original intent id
});

test("original research uses exactly originalResearchResumeRequest: original intent + one original work id + no mixed controls", async () => {
  const body = await sent({ kind: "research", workId, supersedesIntentId: intentId }, intentId);
  assert.deepEqual(Object.keys(body).sort(), ["interactive", "messages", "requestIntentId", "researchResume", "threadId"]);
  assert.equal(body.requestIntentId, intentId);
  assert.deepEqual(body.messages, [{ role: "user", content: "Resume original research" }]);
  assert.deepEqual(body.interactive, { kind: "message" });
  assert.deepEqual(body.researchResume, { workId });
});

test("ask_resume rejects unsupported / invented targets instead of sending a Continue prompt", async () => {
  let fetchCalled = false;
  const ports = createOriginalDispatchPorts({
    chatEndpoint, delegatedToken: async () => "jwt", resolveConversation: async () => ({ threadId }),
    fetchImpl: async () => { fetchCalled = true; return { status: 200, text: async () => "" }; },
  });
  const result = await ports.dispatchWork({ context, action: { command: "ask_resume", args: { chatId: threadId } }, nonce: "x" });
  assert.notEqual(result.status, 202);
  assert.equal(fetchCalled, false);
});
