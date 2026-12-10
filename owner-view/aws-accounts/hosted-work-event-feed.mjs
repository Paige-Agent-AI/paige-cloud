// Original recorded-event feed for the hosted Work edge (ANT-176).
// Reads ORIGINAL paige_chat_turns through the genuine short-lived user
// credential (RLS), never a service-role bypass, and emits the bounded
// {id,event,data} records the signed edge serializes as SSE.
// No event is invented: id is the original turn UUID, event is the turn's
// original role or recorded terminal state, data is its original content and
// bundle reference.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const token = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/;
const roles = new Set(["user", "assistant", "system"]);
const terminalStates = new Set(["FINAL", "WAIT_APPROVAL", "WAIT_WORK", "ASK_USER", "LIMIT_REACHED", "INTERRUPTED", "WITHHELD", "REFUSED"]);

export function createOriginalEventFeed({
  supabaseEndpoint,
  delegatedToken,
  fetchImpl = fetch,
  maxRecords = 200,
} = {}) {
  let base;
  try { base = new URL(supabaseEndpoint); } catch { throw new TypeError("Expected an exact HTTPS Supabase REST endpoint"); }
  if (base.protocol !== "https:" || base.pathname !== "/rest/v1" || base.search || base.hash) {
    throw new TypeError("Expected an exact HTTPS Supabase REST endpoint");
  }
  if (![delegatedToken, fetchImpl].every(fn => typeof fn === "function")) throw new TypeError("Expected delegation and fetch ports");
  if (!Number.isInteger(maxRecords) || maxRecords < 1 || maxRecords > 500) throw new TypeError("Invalid event page bound");
  const root = base.origin + base.pathname;

  async function readQuery(query, tokenValue, signal, operation = "Original event feed") {
    let response;
    try {
      response = await fetchImpl(`${root}/${query}`, {
        headers: { apikey: tokenValue, authorization: `Bearer ${tokenValue}`, accept: "application/json" },
        signal,
      });
    } catch {
      throw new Error(`${operation} unavailable`);
    }
    if (!response || !response.ok) throw new Error(`${operation} refused`);
    let data;
    try { data = await response.json(); } catch { throw new Error(`${operation} invalid`); }
    if (!Array.isArray(data)) throw new Error(`${operation} invalid`);
    return data;
  }

  async function page(threadId, afterSeq, tokenValue, signal) {
    const select = "id,seq,role,content,bundle_ref,interactive_terminal_state,interactive_intent_id";
    const filters = [`thread_id=eq.${encodeURIComponent(threadId)}`];
    if (afterSeq !== null) filters.push(`seq=gt.${Number(afterSeq)}`);
    const url = `${root}/paige_chat_turns?select=${encodeURIComponent(select)}&${filters.join("&")}&order=seq.asc&limit=${maxRecords}`;
    let response;
    try {
      response = await fetchImpl(url, {
        headers: { apikey: tokenValue, authorization: `Bearer ${tokenValue}`, accept: "application/json" },
        signal,
      });
    } catch {
      throw new Error("Original event feed unavailable");
    }
    if (!response || !response.ok) throw new Error("Original event feed refused");
    let rows;
    try { rows = await response.json(); } catch { throw new Error("Original event feed invalid"); }
    if (!Array.isArray(rows)) throw new Error("Original event feed invalid");
    return rows;
  }

  function toRecord(row) {
    if (!row || !uuid.test(row.id ?? "") || !Number.isSafeInteger(row.seq) || row.seq < 1) return null;
    const terminal = row.interactive_terminal_state;
    const event = terminalStates.has(terminal) ? terminal
      : roles.has(row.role) ? row.role : null;
    if (!event || typeof row.content !== "string") return null;
    const bundle = row.bundle_ref && typeof row.bundle_ref === "object" ? row.bundle_ref : {};
    const data = { seq: row.seq, role: row.role, content: row.content, bundle_ref: bundle, turn_id: row.id,
      ...(uuid.test(row.interactive_intent_id ?? "") ? { interactive_intent_id: row.interactive_intent_id } : {}) };
    if (JSON.stringify(data).includes("\n") || JSON.stringify(data).includes("\r")) return null;
    return { id: row.id, event, data };
  }

  return async function openWorkEvents({ context, lease, cursor, signal }) {
    const threadId = lease?.threadId;
    if (!context || !uuid.test(threadId ?? "")) throw new Error("No original conversation lease");
    if (cursor !== null && (typeof cursor !== "string" || !uuid.test(cursor))) throw new Error("Invalid event cursor");
    const tokenValue = await delegatedToken({ context, signal });
    if (typeof tokenValue !== "string" || !tokenValue) throw new Error("No delegated authority");
    // This port exposes only conversations this verified caller owns. Do
    // not rely solely on broader original RLS (e.g. platform-owner reads).
    const owned = await readQuery(
      `paige_chat_threads?select=id,caller_user_id,audience,is_archived&id=eq.${encodeURIComponent(threadId)}&caller_user_id=eq.${encodeURIComponent(context.actorId)}&audience=eq.workspace&is_archived=eq.false&limit=1`,
      tokenValue, signal, "Original conversation ownership check",
    );
    if (!owned[0] || owned[0].id !== threadId ||
        owned[0].caller_user_id !== context.actorId || owned[0].audience !== "workspace" ||
        owned[0].is_archived !== false) throw new Error("No original conversation lease");

    let afterSeq = null;
    if (cursor !== null) {
      // Resolve the requested event id INDEPENDENTLY by id + thread, rather
      // than scanning only the first page. Scan faults must fail closed,
      // never silently return an empty replay. Unknown/foreign cursor:
      // return an empty stream (no existence leak).
      const cursorRows = await readQuery(
        `paige_chat_turns?select=id,seq&id=eq.${encodeURIComponent(cursor)}&thread_id=eq.${encodeURIComponent(threadId)}&limit=1`,
        tokenValue, signal, "Original event cursor lookup",
      );
      const found = cursorRows[0];
      if (!found || !Number.isSafeInteger(found.seq)) return (async function* () {})();
      afterSeq = found.seq;
    }
    const rows = await page(threadId, afterSeq, tokenValue, signal);
    const records = [];
    for (const row of rows) {
      const record = toRecord(row);
      if (!record) throw new Error("Invalid original event record");
      records.push(record);
    }
    return (async function* () {
      for (const record of records) {
        if (signal?.aborted) break;
        yield record;
      }
    })();
  };
}
