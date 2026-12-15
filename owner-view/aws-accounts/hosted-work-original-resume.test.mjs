import assert from "node:assert/strict";
import { test } from "node:test";
import {
  projectOriginalReceipts,
  resolveOriginalResumeTarget,
} from "./hosted-work-original-resume.mjs";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const threadId = id(1);
const questionId = id(2);
const intentId = id(3);
const workId = id(4);
const claimId = id(5);

function assistant(seq, state, bundle = {}, extra = {}) {
  return {
    id: id(seq + 20), role: "assistant", content: "", seq,
    interactive_intent_id: intentId, interactive_terminal_state: state,
    bundle_ref: { turn_state: { v: 1, state }, interactive: { request_intent_id: intentId }, ...bundle },
    created_at: `2026-12-10T15:${String(seq).padStart(2, "0")}:00.000Z`, ...extra,
  };
}

test("answer target resolution finds the original ask_id and recovers only an actual saved answer claim", () => {
  const ask = { v: 1, ask_id: id(9), question: "Which start date?", options: [], multi: false, allow_other: true, needs: null, objective: null };
  const question = { ...assistant(1, "ASK_USER", { paige_ask: ask }), id: questionId };
  const pending = resolveOriginalResumeTarget([question], threadId);
  assert.equal(pending.kind, "answer-pending");
  assert.equal(pending.askId, ask.ask_id);

  const claim = {
    id: claimId, role: "user", content: "November 1", seq: 2, created_at: "2026-12-10T15:02:00.000Z",
    bundle_ref: { paige_resume: { kind: "answer", key: `answer:${ask.ask_id}`, from_turn_id: questionId } },
  };
  const claimed = resolveOriginalResumeTarget([claim, question], threadId);
  assert.deepEqual(claimed, {
    kind: "answer", askId: ask.ask_id, targetTurnId: questionId, claimTurnId: claimId,
    content: "November 1", skipped: false, supersedesIntentId: intentId,
  });

  const skipped = resolveOriginalResumeTarget([{ ...claim, content: "Skip, use your best guess", bundle_ref: {
    paige_resume: { kind: "answer", key: `answer:${ask.ask_id}`, from_turn_id: questionId, skipped: true },
  } }, question], threadId);
  assert.equal(skipped.kind, "answer");
  assert.equal(skipped.skipped, true);
});

test("approval target resolution preserves original fingerprints and suspended intent, without granting extra approvals", () => {
  const fp1 = `${"a".repeat(16)}:${id(30)}`;
  const fp2 = "b".repeat(16);
  const cards = [{ tool: "plan_set_reminder", summary: "One", fingerprint: fp1 }, { tool: "x", fingerprint: fp2 },
    { tool: "x", fingerprint: "not-a-token" }, { tool: "x", fingerprint: `${"c".repeat(16)}:${id(31)}` }];
  const turn = assistant(3, "WAIT_APPROVAL", { paige_confirm: cards }, { interactive_intent_id: intentId });
  const target = resolveOriginalResumeTarget([turn], threadId);
  assert.equal(target.kind, "approval");
  assert.deepEqual(target.confirmations, [fp1, fp2, `${"c".repeat(16)}:${id(31)}`]);
  assert.equal(target.supersedesIntentId, intentId);
  assert.equal(target.targetTurnId, turn.id);
  assert.equal("skipped" in target, false);
});

test("research target resolution requires one original durable deep_research WAIT_WORK and reuses its intent + work id", () => {
  const valid = assistant(4, "WAIT_WORK", { interactive: { request_intent_id: intentId,
    effects: [{ tool: "deep_research", outcome: "durable_accepted", work_id: workId }] } });
  const target = resolveOriginalResumeTarget([valid], threadId);
  assert.deepEqual(target, { kind: "research", targetTurnId: valid.id, intentId, workId, supersedesIntentId: intentId });

  for (const change of [
    { interactive_terminal_state: "FINAL" },
    { bundle_ref: { ...valid.bundle_ref, interactive: { request_intent_id: intentId, effects: [] } } },
    { bundle_ref: { ...valid.bundle_ref, interactive: { request_intent_id: intentId,
      effects: [{ tool: "deep_research", outcome: "durable_accepted", work_id: workId },
        { tool: "deep_research", outcome: "durable_accepted", work_id: id(50) }] } } },
    { bundle_ref: { ...valid.bundle_ref, turn_state: { v: 1, state: "FINAL" } } },
  ]) assert.equal(resolveOriginalResumeTarget([{ ...valid, ...change }], threadId).kind, "none");
});

test("no invented resume: ordinary FINAL / WAIT_WORK non-research / malformed records return none", () => {
  assert.equal(resolveOriginalResumeTarget([], threadId).kind, "none");
  assert.equal(resolveOriginalResumeTarget([assistant(1, "FINAL")], threadId).kind, "none");
  assert.equal(resolveOriginalResumeTarget([assistant(1, "WAIT_WORK")], threadId).kind, "none");
  assert.equal(resolveOriginalResumeTarget([{ role: "assistant", bundle_ref: { paige_confirm: [{ fingerprint: "x" }] } }], threadId).kind, "none");
});

test("receipts projection maps actual original interactive effects and paige_resume only; nothing is fabricated", () => {
  const createdAt = "2026-12-10T15:20:30.000Z";
  const effect = { tool: "plan_set_reminder", outcome: "reported_success", record_refs: [{ kind: "plan_item", id: id(40) }] };
  const resume = { kind: "approval", from_turn_id: questionId, outcomes: [{ tool: "plan_set_reminder", outcome: "ran" }],
    approval_outcome: { actions: [{ fingerprint: "a".repeat(16), outcome: "ran" }] } };
  const receipts = projectOriginalReceipts([
    { id: id(60), role: "assistant", content: "private assistant prose", created_at: createdAt, model: "actual-model",
      interactive_intent_id: intentId, bundle_ref: { interactive: { request_intent_id: intentId, effects: [effect, { bad: true }] }, paige_resume: resume } },
    { id: id(61), role: "user", created_at: createdAt, bundle_ref: { interactive: { effects: [effect] } } },
    { id: id(62), role: "assistant", created_at: createdAt, bundle_ref: null },
  ]);

  const timestamp = Date.parse(createdAt);
  assert.deepEqual(receipts[0], { timestamp, turn_id: intentId, kind: "tool", tool: "plan_set_reminder", gateway: "",
    model: "actual-model", summary: "", outcome: "reported_success", details: JSON.stringify(effect), actor: "unknown" });
  assert.deepEqual(receipts[1], { timestamp, turn_id: intentId, kind: "approval", tool: "plan_set_reminder", gateway: "",
    model: "actual-model", summary: "", outcome: "ran", details: JSON.stringify(resume.outcomes[0]), actor: "unknown" });
  assert.deepEqual(receipts[2], { timestamp, turn_id: intentId, kind: "approval", tool: "approval", gateway: "",
    model: "actual-model", summary: "", outcome: "ran", details: JSON.stringify(resume.approval_outcome.actions[0]), actor: "unknown" });
  assert.equal(receipts.some(r => r.summary.includes("private assistant prose")), false);
  assert.equal(receipts.some(r => r.turn_id === id(61)), false);
  assert.equal(receipts.length, 3);
});
