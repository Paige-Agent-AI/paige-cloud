// Composition of the recovered original adapter + original execution into the
// qualified hosted Work edge ports. No second engine; dispatch goes to the
// original paige-ai-chat service; lease/authority is re-proven; events read
// original durable turns; conversation choice uses original thread records.
import { createOriginalDispatchPorts } from "./hosted-work-original-dispatch.mjs";
import { createOriginalEventFeed } from "./hosted-work-event-feed.mjs";
import { projectOriginalReceipts, resolveOriginalResumeTarget } from "./hosted-work-original-resume.mjs";

const token = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const approvalTokenPattern = /^[0-9a-f]{16}(?::[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/;

export function createOriginalAskExecutionPorts({
  supabaseEndpoint,
  chatEndpoint,
  delegatedToken,
  authorityMonitor,
  fetchImpl = fetch,
} = {}) {
  let restRoot;
  try { restRoot = new URL(supabaseEndpoint); } catch { throw new TypeError("Expected an exact HTTPS Supabase REST endpoint"); }
  if (restRoot.protocol !== "https:" || restRoot.pathname !== "/rest/v1") throw new TypeError("Expected an exact HTTPS Supabase REST endpoint");
  restRoot = restRoot.origin + restRoot.pathname;
  if (![delegatedToken, fetchImpl].every(fn => typeof fn === "function")) throw new TypeError("Expected delegation and fetch ports");
  if (!authorityMonitor || typeof authorityMonitor.isCurrent !== "function" ||
      typeof authorityMonitor.signalFor !== "function") throw new TypeError("Expected the current-authority monitor and revocation signal");

  async function tokenFor(context, signal) {
    const value = await delegatedToken({ context, signal });
    if (typeof value !== "string" || !value) throw new Error("No delegated authority");
    return value;
  }

  async function supabase(path, tokenValue, signal, method = "GET", body) {
    let response;
    try {
      response = await fetchImpl(`${restRoot}/${path}`, {
        method,
        headers: { apikey: tokenValue, authorization: `Bearer ${tokenValue}`, accept: "application/json",
          ...(body ? { "content-type": "application/json", prefer: "return=representation" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal,
      });
    } catch { throw new Error("Original conversation store unavailable"); }
    if (!response || !response.ok) return null;
    try { return await response.json(); } catch { return null; }
  }

  async function verifiedOwnedConversation(context, chatId, tokenValue, signal) {
    if (!uuid.test(chatId ?? "")) return false;
    const owned = await supabase(
      `paige_chat_threads?select=id,caller_user_id,audience,is_archived&id=eq.${encodeURIComponent(chatId)}&caller_user_id=eq.${encodeURIComponent(context.actorId)}&audience=eq.workspace&is_archived=eq.false&limit=1`,
      tokenValue, signal,
    );
    return Array.isArray(owned) && owned.length === 1 && owned[0].id === chatId &&
      owned[0].caller_user_id === context.actorId && owned[0].audience === "workspace" &&
      owned[0].is_archived === false;
  }

  async function currentChatId(context, signal) {
    const tokenValue = await tokenFor(context, signal);
    const rows = await supabase(
      `paige_chat_threads?select=id,caller_user_id,audience,is_archived&caller_user_id=eq.${encodeURIComponent(context.actorId)}&audience=eq.workspace&is_archived=eq.false&order=last_message_at.desc.nullslast&limit=1`,
      tokenValue, signal,
    );
    if (rows === null) throw new Error("Original conversation store unavailable");
    if (!Array.isArray(rows)) throw new Error("Original conversation store unavailable");
    if (rows.length === 0) return null;
    const row = rows[0];
    return row && uuid.test(row.id ?? "") && row.caller_user_id === context.actorId &&
      row.audience === "workspace" && row.is_archived === false ? row.id : null;
  }

  async function currentChatIdStrict(context, signal) {
    const tokenValue = await tokenFor(context, signal);
    const rows = await supabase(
      `paige_chat_threads?select=id,caller_user_id,audience,is_archived&caller_user_id=eq.${encodeURIComponent(context.actorId)}&audience=eq.workspace&is_archived=eq.false&order=last_message_at.desc.nullslast&limit=1`,
      tokenValue, signal,
    );
    if (!Array.isArray(rows)) throw new Error("Original conversation store unavailable");
    if (rows.length === 0) return null;
    const row = rows[0];
    if (!uuid.test(row?.id ?? "") || row.caller_user_id !== context.actorId ||
        row.audience !== "workspace" || row.is_archived !== false) throw new Error("Original conversation authority unavailable");
    return row.id;
  }

  async function acquireLease(context, signal) {
    if (signal?.aborted || !(await authorityMonitor.isCurrent(context, signal))) return null;
    let threadId = null;
    try { threadId = await currentChatId(context, signal); } catch { return null; }
    return Object.freeze({
      threadId,
      signal: authorityMonitor.signalFor(context),
    });
  }

  // Read authoritative same-intent outcome from original store:
  // returns true if a turn with interactive_intent_id === intentId exists in the thread,
  // meaning the original accepted the turn and landed a durable outcome.
  async function readIntentOutcome({ context, threadId, intentId, signal }) {
    const tokenValue = await tokenFor(context, signal);
    try {
      const rows = await supabase(
        `paige_chat_turns?select=id,thread_id,interactive_intent_id&thread_id=eq.${encodeURIComponent(threadId)}&interactive_intent_id=eq.${encodeURIComponent(intentId)}&limit=1`,
        tokenValue, signal,
      );
      return Array.isArray(rows) && rows.length === 1 && rows[0] &&
        rows[0].thread_id === threadId && rows[0].interactive_intent_id === intentId &&
        uuid.test(rows[0].id ?? "");
    } catch {
      return false;
    }
  }

  const originalDispatch = createOriginalDispatchPorts({
    chatEndpoint,
    delegatedToken,
    resolveConversation: async ({ context, args, command, signal }) => {
      const tokenValue = await tokenFor(context, signal);
      if (command === "ask_send") {
        let chatId = args?.chatId;
        if (chatId === null) {
          // Hosted contract: explicit null = NEW original conversation, not
          // silently reusing currentChatId. No hardcoded id is used.
          const created = await supabase("rpc/paige_chat_thread_create", tokenValue, signal, "POST", {
            p_contact_id: null, p_lens: "coach", p_title: "Ask PAIGE", p_consent_snapshot: {},
          });
          const id = typeof created === "string" ? created : Array.isArray(created) ? created[0]?.paige_chat_thread_create ?? created[0] : created?.id;
          if (!uuid.test(id ?? "")) return null;
          if (!(await verifiedOwnedConversation(context, id, tokenValue, signal))) return null;
          return { threadId: id };
        }
        if (chatId === undefined) chatId = await currentChatId(context, signal);
        if (!uuid.test(chatId ?? "")) return null;
        if (!(await verifiedOwnedConversation(context, chatId, tokenValue, signal))) return null;
        let resume;
        if (typeof args?.message === "string" && args.message.trim() && args.message.length <= 16_000) {
          const recent = await supabase(
            `paige_chat_turns?select=id,thread_id,role,content,bundle_ref,seq,created_at,interactive_intent_id,interactive_terminal_state&thread_id=eq.${encodeURIComponent(chatId)}&order=seq.desc&limit=25`,
            tokenValue, signal,
          );
          if (!Array.isArray(recent)) throw new Error("Original conversation store unavailable");
          const target = resolveOriginalResumeTarget(recent.filter(row => row && row.thread_id === chatId), chatId);
          if (target.kind === "answer-pending") resume = { kind: "answer", askId: target.askId, content: args.message, skipped: false,
            ...(uuid.test(target.supersedesIntentId ?? "") ? { supersedesIntentId: target.supersedesIntentId } : {}) };
        }
        return { threadId: chatId, ...(resume ? { resume } : {}) };
      }
      if (command === "ask_resume") {
        let chatId = args?.chatId;
        if (chatId === null || chatId === undefined) chatId = await currentChatId(context, signal);
        if (!uuid.test(chatId ?? "")) return null;
        if (!(await verifiedOwnedConversation(context, chatId, tokenValue, signal))) return null;
        const recent = await supabase(
          `paige_chat_turns?select=id,thread_id,role,content,bundle_ref,seq,created_at,interactive_intent_id,interactive_terminal_state&thread_id=eq.${encodeURIComponent(chatId)}&order=seq.desc&limit=25`,
          tokenValue, signal,
        );
        if (!Array.isArray(recent)) throw new Error("Original conversation store unavailable");
        const target = resolveOriginalResumeTarget(recent.filter(row => row && row.thread_id === chatId), chatId);
        if (target.kind === "answer") return { threadId: chatId, resume: {
          kind: "answer", askId: target.askId, content: target.content, skipped: target.skipped === true,
          ...(uuid.test(target.supersedesIntentId ?? "") ? { supersedesIntentId: target.supersedesIntentId } : {}),
        } };
        // ask_resume requires an explicit human choice (confirmations in args) for approvals:
        // a generic resume must only recover already-recorded choice or present the pending decision.
        // Without explicit confirmations, the resolver returns kind "approval-pending" and
        // dispatchWork replies 409 presenting the pending decision — it does NOT dispatch.
        if (target.kind === "approval") {
          const argsConfirmations = args?.confirmations;
          const provided = Array.isArray(argsConfirmations) && argsConfirmations.length >= 1 &&
            argsConfirmations.every(token => typeof token === "string" && approvalTokenPattern.test(token));
          const matches = provided && argsConfirmations.length === target.confirmations.length &&
            argsConfirmations.every((token, i) => token === target.confirmations[i]);
          if (!matches) return { threadId: chatId, resume: {
            kind: "approval-pending", confirmations: target.confirmations,
            ...(uuid.test(target.supersedesIntentId ?? "") ? { supersedesIntentId: target.supersedesIntentId } : {}),
          } };
          return { threadId: chatId, resume: {
            kind: "approval", confirmations: target.confirmations,
            ...(uuid.test(target.supersedesIntentId ?? "") ? { supersedesIntentId: target.supersedesIntentId } : {}),
          } };
        }
        if (target.kind === "research") return { threadId: chatId, requestIntentId: target.intentId, resume: {
          kind: "research", workId: target.workId,
          ...(uuid.test(target.supersedesIntentId ?? "") ? { supersedesIntentId: target.supersedesIntentId } : {}),
        } };
        if (target.kind === "answer-pending") return { threadId: chatId, resume: { kind: "answer-pending", askId: target.askId } };
        return { threadId: chatId, resume: { kind: target.kind } };
      }
      if (command === "ask_cancel") {
        const turnId = args?.turnId;
        if (!uuid.test(turnId ?? "")) return null;
        const rows = await supabase(
          `paige_chat_turns?select=id,thread_id,interactive_intent_id&id=eq.${encodeURIComponent(turnId)}&limit=1`,
          tokenValue, signal,
        );
        const row = Array.isArray(rows) ? rows[0] : null;
        if (!row || row.id !== turnId || !uuid.test(row.thread_id ?? "") || !uuid.test(row.interactive_intent_id ?? "")) return null;
        if (!(await verifiedOwnedConversation(context, row.thread_id, tokenValue, signal))) return null;
        return { threadId: row.thread_id, requestIntentId: row.interactive_intent_id, turnId };
      }
      let chatId = args?.chatId;
      if (chatId === null || chatId === undefined) chatId = await currentChatId(context, signal);
      if (!uuid.test(chatId ?? "")) return null;
      if (!(await verifiedOwnedConversation(context, chatId, tokenValue, signal))) return null;
      return { threadId: chatId };
    },
    fetchImpl,
    readIntentOutcome,
  });

  const eventFeed = createOriginalEventFeed({ supabaseEndpoint, delegatedToken, fetchImpl });

  async function dispatchWork(input) {
    const { context, action, nonce, signal } = input ?? {};
    const args = action?.args ?? {};
    const command = action?.command;
    const tokenValue = await tokenFor(context, signal);
    if (command === "chat_list") {
      const rows = await supabase(
        `paige_chat_threads?select=id,caller_user_id,audience,is_archived,title,last_message_at,message_count,updated_at&caller_user_id=eq.${encodeURIComponent(context.actorId)}&audience=eq.workspace&is_archived=eq.false&order=last_message_at.desc.nullslast&limit=50`,
        tokenValue, signal,
      );
      if (rows === null) throw new Error("Original conversation store unavailable");
      if (!Array.isArray(rows)) throw new Error("Original conversation store unavailable");
      return { status: 200, body: rows.filter(row => row && uuid.test(row.id ?? "") &&
        row.caller_user_id === context.actorId && row.audience === "workspace" && row.is_archived === false).map(row => ({
        id: row.id, title: row.title, last_message_at: row.last_message_at, message_count: row.message_count,
        is_archived: row.is_archived, updated_at: row.updated_at,
      })) };
    }
    if (command === "chat_select") {
      // Ordinary refresh (omitted/null id) is READ-ONLY: it resolves the
      // caller's current owned conversation and returns its turns. It never
      // creates a thread — explicit creation belongs to ask_send chatId:null
      // through its effect identity, not to a refresh.
      let id = args.id;
      if (id === undefined || id === null) {
        id = await currentChatIdStrict(context, signal);
        if (!id) return { status: 200, body: [] };
      }
      if (!uuid.test(id)) return { status: 400, body: { error: "work_bad_request" } };
      if (!(await verifiedOwnedConversation(context, id, tokenValue, signal))) return { status: 404, body: { error: "not_found" } };
      const rows = await supabase(
        `paige_chat_turns?select=id,thread_id,role,content,bundle_ref,surfaces_used,seq,created_at,interactive_intent_id,interactive_terminal_state&thread_id=eq.${encodeURIComponent(id)}&order=seq.asc&limit=500`,
        tokenValue, signal,
      );
      if (rows === null) throw new Error("Original conversation store unavailable");
      if (!Array.isArray(rows)) throw new Error("Original conversation store unavailable");
      // Re-prove returned turn scope; a permissive backend cannot smuggle a
      // readable foreign conversation's content through a query filter.
      const checkedRows = rows.filter(row => row && row.thread_id === id).map(row => {
        const { thread_id: _threadId, ...original } = row;
        return original;
      });
      return { status: 200, body: checkedRows };
    }
    if (command === "ask_status" || command === "ask_send" || command === "ask_cancel" || command === "ask_resume") {
      return originalDispatch.dispatchWork({ ...input, action: { ...action, args } });
    }
    if (command === "ask_receipts") {
      const chatId = await currentChatIdStrict(context, signal);
      if (!chatId) return { status: 200, body: [] };
      if (!(await verifiedOwnedConversation(context, chatId, tokenValue, signal))) throw new Error("Original conversation authority unavailable");
      const rows = await supabase(
        `paige_chat_turns?select=id,thread_id,role,content,bundle_ref,seq,created_at,model,interactive_intent_id&thread_id=eq.${encodeURIComponent(chatId)}&order=seq.asc&limit=500`,
        tokenValue, signal,
      );
      if (!Array.isArray(rows)) throw new Error("Original receipt readback unavailable");
      return { status: 200, body: projectOriginalReceipts(rows.filter(row => row && row.thread_id === chatId)) };
    }
    return { status: 400, body: { error: "work_bad_request" } };
  }

  async function openWorkEvents({ context, lease, cursor, signal }) {
    const threadId = lease?.threadId ?? await currentChatId(context, signal);
    if (!threadId) return (async function* () {})();
    return eventFeed({ context, lease: { ...lease, threadId }, cursor, signal });
  }

  return Object.freeze({ acquireLease, dispatchWork, openWorkEvents });
}