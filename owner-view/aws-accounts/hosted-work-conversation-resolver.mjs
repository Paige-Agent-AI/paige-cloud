// Original conversation resolution for hosted Work dispatch (ANT-176).
// Resolves the edge's chatId/turnId to ORIGINAL thread/intent ids through
// RLS-gated table reads using the genuine short-lived user credential from
// the federation layer. No identity, thread or intent is invented here.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function createOriginalConversationResolver({
  supabaseEndpoint,
  delegatedToken,
  fetchImpl = fetch,
} = {}) {
  let base;
  try { base = new URL(supabaseEndpoint); } catch { throw new TypeError("Expected an exact HTTPS Supabase REST endpoint"); }
  if (base.protocol !== "https:" || base.pathname !== "/rest/v1" || base.search || base.hash) {
    throw new TypeError("Expected an exact HTTPS Supabase REST endpoint");
  }
  if (![delegatedToken, fetchImpl].every(fn => typeof fn === "function")) {
    throw new TypeError("Expected the delegation and fetch ports");
  }
  const root = base.origin + base.pathname;

  async function read(table, select, field, value, token, signal, extraFilters = []) {
    let response;
    try {
      const filters = [`${field}=eq.${encodeURIComponent(value)}`, ...extraFilters];
      const url = `${root}/${table}?select=${encodeURIComponent(select)}&${filters.join("&")}&limit=1`;
      response = await fetchImpl(url, {
        headers: { apikey: token, authorization: `Bearer ${token}`, accept: "application/json" },
        signal,
      });
    } catch {
      return null;
    }
    if (!response || !response.ok) return null;
    let rows;
    try { rows = await response.json(); } catch { return null; }
    if (!Array.isArray(rows) || rows.length !== 1) return null;
    return rows[0];
  }

  return async function resolveConversation({ context, args, command, signal }) {
    if (!context || typeof context.actorId !== "string") return null;
    const token = await delegatedToken({ context, signal });
    if (typeof token !== "string" || !token) return null;

    if (command === "ask_cancel") {
      const turnId = args?.turnId;
      if (typeof turnId !== "string" || !uuid.test(turnId)) return null;
      // A user-JWT RLS read: the turn is visible only through a thread the
      // verified caller owns. The intent is read FROM the original row.
      const turn = await read("paige_chat_turns", "id,thread_id,interactive_intent_id", "id", turnId, token, signal);
      if (!turn || turn.id !== turnId || !uuid.test(turn.thread_id ?? "") ||
          !uuid.test(turn.interactive_intent_id ?? "")) return null;
      // Re-prove caller-owned workspace conversation explicitly; never rely
      // solely on a backend returning a readable foreign row.
      const turnThread = await read("paige_chat_threads", "id,caller_user_id,audience,is_archived", "id", turn.thread_id, token, signal, [
        `caller_user_id=eq.${encodeURIComponent(context.actorId)}`, "audience=eq.workspace", "is_archived=eq.false",
      ]);
      if (!turnThread || turnThread.id !== turn.thread_id ||
          turnThread.caller_user_id !== context.actorId || turnThread.audience !== "workspace" ||
          turnThread.is_archived !== false) return null;
      return { threadId: turn.thread_id, requestIntentId: turn.interactive_intent_id, turnId };
    }

    const chatId = args?.chatId;
    if (typeof chatId !== "string" || !uuid.test(chatId)) return null;
    const thread = await read("paige_chat_threads", "id,caller_user_id,tenant_id,audience,is_archived,interactive_latest_intent",
      "id", chatId, token, signal, [
        `caller_user_id=eq.${encodeURIComponent(context.actorId)}`, "audience=eq.workspace", "is_archived=eq.false",
      ]);
    if (!thread || thread.id !== chatId || thread.caller_user_id !== context.actorId ||
        thread.audience !== "workspace" || thread.is_archived !== false) return null;
    return {
      threadId: thread.id,
      ...(uuid.test(thread.interactive_latest_intent ?? "")
        ? { requestIntentId: thread.interactive_latest_intent } : {}),
    };
  };
}
