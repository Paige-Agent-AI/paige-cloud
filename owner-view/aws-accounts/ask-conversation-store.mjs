// Durable Ask PAIGE conversation storage adapter.
//
// Implements the shared-service conversation contract consumed by the hosted
// Ask inference handler (website/inference/{handler,store}.mjs):
//   claimOperation, acceptTurn, claimGeneration, readHistory, recordTurn,
//   holdReply, appendEvent, readEvents, listConversations, readConversation
// plus the wire read (readAskConversation). Every operation is identity-scoped
// and executes through the owner-only SECURITY DEFINER functions in migrations
// 022 + 061-064; the application role has no direct table access. Idempotency is
// keyed by operation id and generation is claimed atomically per accepted turn,
// so a retried claim, a worker redelivery or a reconciled held reply can never
// duplicate a stored turn or re-run inference.
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function validUuid(value) {
  return typeof value === "string" && uuid.test(value);
}

function parse(value) {
  if (value === undefined || value === null) return null;
  return typeof value === "string" ? JSON.parse(value) : value;
}

// Deterministic-clock helpers: pass an explicit epoch-ms/lease only from tests;
// production omits them and the SQL uses authoritative database time.
function safeEpochMs(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function safeLease(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= 3_600_000 ? value : null;
}

export function serializedTurn(turn) {
  return {
    turnId: turn.turnId,
    chatId: turn.chatId,
    model: "openrouter/free",
    served: turn.served ?? null,
    usage: turn.usage ?? null,
    reply: turn.assistant ?? "",
  };
}

export function createAskConversationStore({ execute }) {
  if (typeof execute !== "function") {
    throw new TypeError("A database executor is required for the Ask conversation store");
  }

  return Object.freeze({
    /** Identity-scoped operation claim: fresh | prior(saved/held) | conflict. */
    claimOperation: async ({ idempotencyKey, actor, chatId } = {}) => {
      if (!validUuid(idempotencyKey) || !validUuid(actor)) return "unavailable";
      if (chatId !== null && chatId !== undefined && !validUuid(chatId)) return "unavailable";
      const raw = parse(await execute(
        "SELECT cloud_ask.claim_operation_v1(CAST(:key AS uuid), CAST(:actor AS uuid), CAST(:chat AS uuid))::text",
        { key: idempotencyKey, actor, chat: chatId ?? null }));
      if (typeof raw === "string") return raw;
      if (raw && typeof raw === "object" && raw.generating === true &&
          validUuid(raw.turnId) && validUuid(raw.chatId)) {
        // The turn is durably accepted while the worker generates. Replay the
        // ORIGINAL receipt, never saved:true, so the retry keeps its key, turn
        // and chat id and the browser keeps its EventSource cursor.
        return { state: "prior", saved: false, generating: true, turnId: raw.turnId,
          chatId: raw.chatId, user: typeof raw.user === "string" ? raw.user : "" };
      }
      if (raw && typeof raw === "object" && (raw.state === "prior" || raw.state === "saved")) {
        return { state: "prior", saved: raw.saved === true, turn: raw.turn ?? null, response: raw.response ?? null };
      }
      return "unavailable";
    },

    /** Atomic accepted -> generating claim: exactly-once worker dispatch.
     *  now/leaseMs are staging-test only (deterministic lease expiry); production
     *  omits them and uses authoritative database time. */
    claimGeneration: async ({ turnId, actor, now, leaseMs } = {}) => {
      if (!validUuid(turnId) || !validUuid(actor)) return "unavailable";
      const result = await execute(
        `SELECT cloud_ask.claim_generation_v1(CAST(:turn AS uuid), CAST(:actor AS uuid),
           CAST(:now AS bigint), CAST(:lease AS integer))::text`,
        { turn: turnId, actor, now: safeEpochMs(now), lease: safeLease(leaseMs) });
      const state = typeof result === "string" ? result : result;
      return ["fresh", "already", "uncertain", "conflict", "unavailable"].includes(state)
        ? state : "unavailable";
    },

    /** Durably mark the provider attempt BEFORE the external call (stale fence). */
    beginAttempt: async ({ turnId, actor, now, leaseMs } = {}) => {
      if (!validUuid(turnId) || !validUuid(actor)) return false;
      const result = await execute(
        `SELECT cloud_ask.begin_attempt_v1(CAST(:turn AS uuid), CAST(:actor AS uuid),
           CAST(:now AS bigint), CAST(:lease AS integer))::text`,
        { turn: turnId, actor, now: safeEpochMs(now), lease: safeLease(leaseMs) });
      if (result === null || result === undefined || result === "null") return false;
      const epoch = typeof result === "number" ? result : Number(result);
      return Number.isSafeInteger(epoch) && epoch >= 1 ? epoch : false;
    },

    /** Heartbeat the lease while generating; false once saved or terminal. */
    renewLease: async ({ turnId, actor, now, leaseMs } = {}) => {
      if (!validUuid(turnId) || !validUuid(actor)) return false;
      const result = await execute(
        `SELECT cloud_ask.renew_lease_v1(CAST(:turn AS uuid), CAST(:actor AS uuid),
           CAST(:now AS bigint), CAST(:lease AS integer))::text`,
        { turn: turnId, actor, now: safeEpochMs(now), lease: safeLease(leaseMs) });
      return result === "true" || result === true;
    },

    /** Owner mid-response interruption. True only while accepted+generating and
     * unsaved (or remembered before the claim, inherited by claim_generation);
     * false once saved/terminal ("too late") or for a foreign actor. */
    requestCancel: async ({ turnId, actor } = {}) => {
      if (!validUuid(turnId) || !validUuid(actor)) return false;
      const result = await execute(
        "SELECT cloud_ask.request_cancel_v1(CAST(:turn AS uuid), CAST(:actor AS uuid))::text",
        { turn: turnId, actor });
      return result === "true" || result === true;
    },

    /** Durable generation state for recovery decisions (never re-infers). */
    generationState: async (turnId) => {
      if (!validUuid(turnId)) return null;
      const row = parse(await execute("SELECT cloud_ask.generation_state_v1(CAST(:turn AS uuid))::text",
        { turn: turnId }));
      if (!row || typeof row !== "object") return null;
      return {
        state: row.state ?? null,
        hasProgress: row.hasProgress === true,
        attemptStarted: row.attemptStarted === true,
        terminal: row.terminal ?? null,
        rowId: row.rowId ?? null,
        leaseExpires: Number.isSafeInteger(row.leaseExpires) ? row.leaseExpires : null,
        cancelRequested: row.cancelRequested === true,
      };
    },

    /** Durably accept the user turn before the 202 receipt (streaming contract). */
    acceptTurn: async (turn) => {
      if (!validUuid(turn?.turnId) || !validUuid(turn?.actor) || !validUuid(turn?.idempotencyKey) ||
          !validUuid(turn?.chatId)) return false;
      const result = await execute(
        `SELECT cloud_ask.accept_turn_v1(CAST(:turn AS uuid), CAST(:key AS uuid), CAST(:actor AS uuid),
           CAST(:chat AS uuid), :user)::text`,
        { turn: turn.turnId, key: turn.idempotencyKey, actor: turn.actor, chat: turn.chatId,
          user: typeof turn.user === "string" ? turn.user : "" });
      return result === "true" || result === true;
    },

    /** Durable history for the actor's chat; never crosses identities. */
    readHistory: async ({ actor, chatId } = {}) => {
      if (!validUuid(actor) || !validUuid(chatId)) throw new Error("conversation_access_denied");
      try {
        const rows = parse(await execute(
          "SELECT cloud_ask.read_history_v1(CAST(:actor AS uuid), CAST(:chat AS uuid))::text",
          { actor, chat: chatId }));
        return Array.isArray(rows) ? rows.map(({ role, content }) => ({ role, content })) : [];
      } catch (error) {
        if (String(error?.message ?? "").includes("conversation_access_denied")) {
          throw new Error("conversation_access_denied");
        }
        throw error;
      }
    },

    /** Store one finalized turn idempotently by operation key. */
    recordTurn: async (turn) => {
      if (!validUuid(turn?.turnId) || !validUuid(turn?.actor) || !validUuid(turn?.idempotencyKey) ||
          !validUuid(turn?.chatId)) return false;
      const streamRow = validUuid(turn?.rowId);
      const result = await execute(
        streamRow
          ? `SELECT cloud_ask.record_turn_stream_v1(CAST(:turn AS uuid), CAST(:key AS uuid), CAST(:actor AS uuid),
               CAST(:chat AS uuid), :user, :assistant, :served, CAST(:usage AS jsonb), CAST(:row AS uuid))::text`
          : `SELECT cloud_ask.record_turn_v1(CAST(:turn AS uuid), CAST(:key AS uuid), CAST(:actor AS uuid),
               CAST(:chat AS uuid), :user, :assistant, :served, CAST(:usage AS jsonb))::text`,
        { turn: turn.turnId, key: turn.idempotencyKey, actor: turn.actor, chat: turn.chatId,
          user: typeof turn.user === "string" ? turn.user : "",
          assistant: typeof turn.assistant === "string" ? turn.assistant : "",
          served: typeof turn.served === "string" ? turn.served : null,
          usage: turn.usage ?? null,
          ...(streamRow ? { row: turn.rowId } : {}) });
      return result === "true" || result === true;
    },

    /** Hold a generated reply when the save fails, keyed by operation id. */
    holdReply: async (turn) => {
      if (!validUuid(turn?.turnId) || !validUuid(turn?.actor) || !validUuid(turn?.idempotencyKey) ||
          !validUuid(turn?.chatId)) return false;
      const held = {
        turnId: turn.turnId, idempotencyKey: turn.idempotencyKey, chatId: turn.chatId,
        actor: turn.actor, user: typeof turn.user === "string" ? turn.user : "",
        assistant: typeof turn.assistant === "string" ? turn.assistant : "",
        served: typeof turn.served === "string" ? turn.served : null, usage: turn.usage ?? null,
      };
      const result = await execute(
        "SELECT cloud_ask.hold_reply_v1(CAST(:key AS uuid), CAST(:actor AS uuid), CAST(:chat AS uuid), CAST(:turn AS jsonb), CAST(:response AS jsonb))::text",
        { key: turn.idempotencyKey, actor: turn.actor, chat: turn.chatId,
          turn: held, response: serializedTurn(turn) });
      return result === "true" || result === true;
    },

    /** Append one ordered event to an owned conversation's accepted turn. */
    appendEvent: async ({ name, data, chatId, turnId } = {}) => {
      if (typeof name !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(name) ||
          !data || typeof data !== "object" || Array.isArray(data) ||
          !validUuid(chatId) || !validUuid(turnId)) return false;
      const raw = await execute(
        `SELECT cloud_ask.append_event_v1(:name, CAST(:data AS jsonb), CAST(:chat AS uuid),
           CAST(:turn AS uuid))::text`,
        { name, data, chat: chatId, turn: turnId });
      if (raw === null || raw === undefined || raw === false) return false;
      const seq = typeof raw === "number" ? raw : Number(raw);
      return Number.isSafeInteger(seq) && seq > 0 ? seq : false;
    },

    /** Ordered event replay for one owner's accepted turn, after a cursor. */
    readEvents: async ({ actor, chatId, turnId, after = 0 } = {}) => {
      if (!validUuid(actor) || !validUuid(chatId) || !validUuid(turnId)) return null;
      const cursor = after ?? 0;
      if (!Number.isSafeInteger(cursor) || cursor < 0) return null;
      try {
        const rows = parse(await execute(
          `SELECT cloud_ask.read_events_v1(CAST(:actor AS uuid), CAST(:chat AS uuid),
             CAST(:turn AS uuid), CAST(:after AS bigint))::text`,
          { actor, chat: chatId, turn: turnId, after: cursor }));
        if (rows === null || rows === undefined) return null;
        if (!Array.isArray(rows)) return null;
        return rows.map(entry => ({
          seq: Number(entry.seq),
          name: entry.name,
          data: entry.data,
          chatId: entry.chatId,
          turnId: entry.turnId,
          at: Number(entry.at),
        }));
      } catch (error) {
        if (String(error?.message ?? "").includes("conversation_access_denied")) return null;
        throw error;
      }
    },

    /** Owned-chat listing for the sidebar. */
    listConversations: async (actor) => {
      if (!validUuid(actor)) return [];
      const rows = parse(await execute(
        "SELECT cloud_ask.list_conversations_v1(CAST(:actor AS uuid))::text", { actor }));
      return Array.isArray(rows) ? rows : [];
    },

    /** Read one chat, enforcing ownership. */
    readConversation: async (actor, chatId) => {
      if (!validUuid(actor) || !validUuid(chatId)) return null;
      const row = parse(await execute(
        "SELECT cloud_ask.read_conversation_v1(CAST(:actor AS uuid), CAST(:chat AS uuid))::text",
        { actor, chat: chatId }));
      return row ?? null;
    },

    /** Read one owned chat projected to the hosted Ask wire rows (migration 061). */
    readAskConversation: async (actor, chatId) => {
      if (!validUuid(actor) || !validUuid(chatId)) return null;
      const row = parse(await execute(
        "SELECT cloud_ask.read_conversation_wire_v1(CAST(:actor AS uuid), CAST(:chat AS uuid))::text",
        { actor, chat: chatId }));
      return row && typeof row === "object" && Array.isArray(row.messages) ? row : null;
    },
  });
}
