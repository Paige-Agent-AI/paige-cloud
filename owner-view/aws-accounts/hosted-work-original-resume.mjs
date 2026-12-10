// Read-only projection + target resolution for original PAIGE conversation
// records. No new conversation store, workflow, approval path, or inference.
const object = (value) => !!value && typeof value === "object" && !Array.isArray(value);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CARD_TOKEN = new RegExp(`^[0-9a-f]{16}(?::${UUID.source.slice(1, -1)})?$`);
const PAUSED = new Set(["WAIT_APPROVAL", "WAIT_WORK", "ASK_USER"]);

function bundle(turn) { return object(turn?.bundle_ref) ? turn.bundle_ref : {}; }
function state(turn) {
  return typeof turn?.interactive_terminal_state === "string" ? turn.interactive_terminal_state : null;
}
function intent(turn) { return typeof turn?.interactive_intent_id === "string" ? turn.interactive_intent_id : null; }
function turnId(turn) { return typeof turn?.id === "string" ? turn.id : null; }
function string(value) { return typeof value === "string" ? value : ""; }

function approvalConfirmations(turn) {
  const cards = bundle(turn).paige_confirm;
  if (!Array.isArray(cards)) return [];
  return cards.flatMap(card => {
    if (!object(card) || typeof card.fingerprint !== "string" || !CARD_TOKEN.test(card.fingerprint)) return [];
    return [card.fingerprint];
  }).slice(0, 16);
}

function answerClaims(turns) {
  return turns.flatMap(turn => {
    if (turn?.role !== "user") return [];
    const resume = object(bundle(turn).paige_resume) ? bundle(turn).paige_resume : null;
    if (!resume || resume.kind !== "answer" || typeof resume.key !== "string" ||
        !resume.key.startsWith("answer:") || !UUID.test(resume.key.slice(7)) ||
        typeof resume.from_turn_id !== "string" || !UUID.test(resume.from_turn_id)) return [];
    return [{ turn, askId: resume.key.slice(7).toLowerCase(), fromTurnId: resume.from_turn_id,
      skipped: resume.skipped === true }];
  });
}

function askRecord(turn) {
  const value = bundle(turn).paige_ask;
  if (!object(value) || value.v !== 1 || typeof value.ask_id !== "string" || !UUID.test(value.ask_id)) return null;
  return value;
}

function originalApproval(turn) {
  if (state(turn) !== "WAIT_APPROVAL") return null;
  const id = intent(turn);
  const value = bundle(turn);
  if (!id || !UUID.test(id) || !object(value.turn_state) || value.turn_state.v !== 1 ||
      value.turn_state.state !== "WAIT_APPROVAL" || !object(value.interactive) ||
      value.interactive.request_intent_id !== id || !Array.isArray(value.paige_confirm) ||
      value.paige_confirm.length < 1 || value.paige_confirm.length > 16) return null;
  const confirmations = approvalConfirmations(turn);
  if (confirmations.length < 1) return null;
  return { intentId: id, confirmations };
}

function originalResearch(turn) {
  if (state(turn) !== "WAIT_WORK") return null;
  const id = intent(turn);
  const value = bundle(turn);
  if (!id || !UUID.test(id) || !object(value.turn_state) || value.turn_state.v !== 1 ||
      value.turn_state.state !== "WAIT_WORK" || !object(value.interactive) ||
      value.interactive.request_intent_id !== id || !Array.isArray(value.interactive.effects)) return null;
  const effects = value.interactive.effects.filter(effect => object(effect) && effect.tool === "deep_research" &&
    effect.outcome === "durable_accepted" && typeof effect.work_id === "string" && UUID.test(effect.work_id));
  if (effects.length !== 1 || value.interactive.effects.length !== 1) return null;
  return { intentId: id, workId: effects[0].work_id };
}

/**
 * Resolve ONLY targets present in original paige_chat_turns, newest first.
 * An `answer-pending` result names the original question but cannot invent an
 * answer; use original ask_send to supply one, or recover an already saved
 * answer claim (`answer`). Approval tokens are copied, never created.
 */
export function resolveOriginalResumeTarget(turns, threadId) {
  if (!Array.isArray(turns) || typeof threadId !== "string" || !UUID.test(threadId)) return { kind: "none" };
  const rows = turns.filter(object);

  // Newest original paused objective wins; an older claim can NEVER override a
  // newer approval / research / other original turn.
  const pausedIndex = rows.findIndex(row => row.role === "assistant" && PAUSED.has(state(row) ?? ""));
  if (pausedIndex < 0) return { kind: "none" };
  const paused = rows[pausedIndex];
  const targetTurnId = turnId(paused);
  if (!targetTurnId || !UUID.test(targetTurnId)) return { kind: "none" };
  const supersedesIntentId = intent(paused);

  if (state(paused) === "WAIT_APPROVAL") {
    const approval = originalApproval(paused);
    if (approval) return { kind: "approval", targetTurnId, supersedesIntentId: approval.intentId, confirmations: approval.confirmations };
  }
  if (state(paused) === "WAIT_WORK") {
    const research = originalResearch(paused);
    if (research) return { kind: "research", targetTurnId, supersedesIntentId: research.intentId,
      intentId: research.intentId, workId: research.workId };
  }
  if (state(paused) === "ASK_USER") {
    const ask = askRecord(paused);
    if (!ask) return { kind: "none" };
    const askId = ask.ask_id.toLowerCase();
    // Recover an answer claim after a lost response; original paige-ai-chat
    // re-proves liveness, uniqueness, ordering, actor and workspace at claim time.
    const claim = answerClaims(rows).find(candidate =>
      candidate.askId === askId && candidate.fromTurnId.toLowerCase() === targetTurnId.toLowerCase());
    if (claim) {
      const claimIndex = rows.indexOf(claim.turn);
      const alreadyResponded = claimIndex > 0 && rows.slice(0, claimIndex).some(row => row.role === "assistant");
      if (alreadyResponded) return { kind: "none" };
      return { kind: "answer", askId, targetTurnId, claimTurnId: typeof claim.turn.id === "string" ? claim.turn.id : null,
        content: typeof claim.turn.content === "string" ? claim.turn.content : "",
        skipped: claim.skipped, supersedesIntentId };
    }
    return { kind: "answer-pending", targetTurnId, supersedesIntentId, askId };
  }
  return { kind: "none" };
}

function receipt(turn, kind, tool, outcome, details, timestamp, turn_id, model) {
  return { timestamp, turn_id, kind, tool, gateway: "", model, summary: "", outcome, details, actor: "unknown" };
}

/** Project actual original PAIGE receipts into the original AskReceipt shape.
 * Empty strings mean no such fact was recorded; no provider, model output,
 * approval, result or summary is inferred. */
export function projectOriginalReceipts(turns) {
  if (!Array.isArray(turns)) return [];
  const out = [];
  for (const turn of turns.filter(object)) {
    if (turn.role !== "assistant") continue;
    const createdAt = typeof turn.created_at === "string" ? Date.parse(turn.created_at) : NaN;
    if (!Number.isFinite(createdAt)) continue;
    const turn_id = string(turn.interactive_intent_id) || string(turn.id);
    if (!turn_id) continue;
    const model = string(turn.model);
    const value = bundle(turn);
    const interactive = object(value.interactive) ? value.interactive : {};
    const effects = Array.isArray(interactive.effects) ? interactive.effects : [];
    for (const effect of effects.filter(object)) {
      if (typeof effect.tool !== "string" || !/^[a-z][a-z0-9_]{0,95}$/.test(effect.tool)) continue;
      let details;
      try { details = JSON.stringify(effect); } catch { continue; }
      out.push(receipt(turn, "tool", effect.tool, string(effect.outcome), details, createdAt, turn_id, model));
    }
    const resume = object(value.paige_resume) ? value.paige_resume : null;
    if (!resume) continue;
    const resumeKind = typeof resume.kind === "string" ? resume.kind : "";
    if (Array.isArray(resume.outcomes)) {
      for (const outcome of resume.outcomes.filter(object)) {
        if (typeof outcome.tool !== "string" || typeof outcome.outcome !== "string") continue;
        let details;
        try { details = JSON.stringify(outcome); } catch { continue; }
        out.push(receipt(turn, resumeKind || "approval", outcome.tool, outcome.outcome, details, createdAt, turn_id, model));
      }
    }
    const approval = object(resume.approval_outcome) ? resume.approval_outcome : null;
    if (approval && Array.isArray(approval.actions)) {
      for (const action of approval.actions.filter(object)) {
        if (typeof action.outcome !== "string") continue;
        let details;
        try { details = JSON.stringify(action); } catch { continue; }
        out.push(receipt(turn, "approval", "approval", action.outcome, details, createdAt, turn_id, model));
      }
    }
  }
  return out;
}

// No local tool registry is consulted or expanded; original paige-ai-chat
// re-derives offered tools, scope, pending confirmation and execution authority.
