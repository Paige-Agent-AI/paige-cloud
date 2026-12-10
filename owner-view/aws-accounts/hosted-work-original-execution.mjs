// Composition of the recovered original adapter + original execution into the
// qualified hosted Work edge ports. No second engine; dispatch goes to the
// original paige-ai-chat service; lease/authority is re-proven; events read
// original durable turns; conversation choice uses original thread records.
import { createOriginalDispatchPorts } from "./hosted-work-original-dispatch.mjs";
import { createOriginalEventFeed } from "./hosted-work-event-feed.mjs";

const token = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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
      `paige_chat_threads?select=id&caller_user_id=eq.${encodeURIComponent(context.actorId)}&audience=eq.workspace&is_archived=eq.false&order=last_message_at.desc.nullslast&limit=1`,
      tokenValue, signal,
    );
    return Array.isArray(rows) && rows[0] && uuid.test(rows[0].id ?? "") ? rows[0].id : null;
  }

  async function acquireLease(context, signal) {
    if (signal?.aborted || !(await authorityMonitor.isCurrent(context, signal))) return null;
    let threadId = null;
    try { threadId = await currentChatId(context, signal); } catch { threadId = null; }
    return Object.freeze({
      threadId,
      signal: authorityMonitor.signalFor(context),
    });
  }

  const originalDispatch = createOriginalDispatchPorts({
    chatEndpoint,
    delegatedToken,
    resolveConversation: async ({ context, args, command, signal }) => {
      const tokenValue = await tokenFor(context, signal);
      if (command === "ask_cancel") {
        const turnId = args?.turnId;
        if (!uuid.test(turnId ?? "")) return null;
        const rows = await supabase(
          `paige_chat_turns?select=id,thread_id,interactive_intent_id&id=eq.${encodeURIComponent(turnId)}&limit=1`,
          tokenValue, signal,
        );
        const row = Array.isArray(rows) ? rows[0] : null;
        if (!row || !uuid.test(row.thread_id ?? "") || !uuid.test(row.interactive_intent_id ?? "")) return null;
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
  });

  const eventFeed = createOriginalEventFeed({ supabaseEndpoint, delegatedToken, fetchImpl });

  async function dispatchWork(input) {
    const { context, action, nonce, signal } = input ?? {};
    const args = action?.args ?? {};
    const command = action?.command;
    const tokenValue = await tokenFor(context, signal);
    if (command === "chat_list") {
      const rows = await supabase(
        `paige_chat_threads?select=id,title,last_message_at,message_count,is_archived,updated_at&caller_user_id=eq.${encodeURIComponent(context.actorId)}&audience=eq.workspace&is_archived=eq.false&order=last_message_at.desc.nullslast&limit=50`,
        tokenValue, signal,
      );
      return { status: 200, body: Array.isArray(rows) ? rows : [] };
    }
    if (command === "chat_select") {
      if (args.id === undefined || args.id === null) {
        const created = await supabase("rpc/paige_chat_thread_create", tokenValue, signal, "POST", {
          p_contact_id: null, p_lens: "coach", p_title: "Ask PAIGE", p_consent_snapshot: {},
        });
        const id = typeof created === "string" ? created : Array.isArray(created) ? created[0]?.paige_chat_thread_create ?? created[0] : created?.id;
        return uuid.test(id ?? "") ? { status: 200, body: { id } } : { status: 503, body: { error: "work_unavailable" } };
      }
      const id = args.id;
      if (!uuid.test(id)) return { status: 400, body: { error: "work_bad_request" } };
      if (!(await verifiedOwnedConversation(context, id, tokenValue, signal))) return { status: 404, body: { error: "not_found" } };
      const rows = await supabase(
        `paige_chat_turns?select=id,role,content,bundle_ref,surfaces_used,seq,created_at,interactive_intent_id,interactive_terminal_state&thread_id=eq.${encodeURIComponent(id)}&order=seq.asc&limit=500`,
        tokenValue, signal,
      );
      if (rows === null) return { status: 404, body: { error: "not_found" } };
      return { status: 200, body: Array.isArray(rows) ? rows : [] };
    }
    if (command === "ask_status" || command === "ask_send" || command === "ask_cancel") {
      return originalDispatch.dispatchWork({ ...input, action: { ...action, args } });
    }
    if (command === "ask_resume") {
      // Explicitly refused until original answer/research-resume target
      // resolution is bound; never synthesized.
      return { status: 503, body: { error: "work_unavailable" } };
    }
    if (command === "ask_receipts") {
      return { status: 503, body: { error: "work_unavailable" } };
    }
    return { status: 400, body: { error: "work_bad_request" } };
  }

  async function openWorkEvents({ context, lease, cursor, signal }) {
    const threadId = lease?.threadId ?? await currentChatId(context, signal).catch(() => null);
    if (!threadId) return (async function* () {})();
    return eventFeed({ context, lease: { ...lease, threadId }, cursor, signal });
  }

  return Object.freeze({ acquireLease, dispatchWork, openWorkEvents });
}
