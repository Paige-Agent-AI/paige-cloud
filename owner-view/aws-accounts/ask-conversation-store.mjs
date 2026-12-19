// Durable Ask PAIGE conversation storage adapter.
//
// Implements the shared-service conversation contract consumed by the hosted
// Ask inference handler (website/inference/{handler,store}.mjs):
//   claimOperation, readHistory, recordTurn, holdReply,
//   listConversations, readConversation
// Every operation is identity-scoped and executes through the owner-only
// SECURITY DEFINER functions in migration 022; the application role has no
// direct table access. Idempotency is keyed by operation id, so a retried
// claim or a reconciled held reply can never duplicate a stored turn.
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function validUuid(value) {
  return typeof value === "string" && uuid.test(value);
}

function parse(value) {
  if (value === undefined || value === null) return null;
  return typeof value === "string" ? JSON.parse(value) : value;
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
      if (raw && typeof raw === "object" && (raw.state === "prior" || raw.state === "saved")) {
        return { state: "prior", saved: raw.saved === true, turn: raw.turn ?? null, response: raw.response ?? null };
      }
      return "unavailable";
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
      const result = await execute(
        `SELECT cloud_ask.record_turn_v1(CAST(:turn AS uuid), CAST(:key AS uuid), CAST(:actor AS uuid),
           CAST(:chat AS uuid), :user, :assistant, :served, CAST(:usage AS jsonb))::text`,
        { turn: turn.turnId, key: turn.idempotencyKey, actor: turn.actor, chat: turn.chatId,
          user: typeof turn.user === "string" ? turn.user : "",
          assistant: typeof turn.assistant === "string" ? turn.assistant : "",
          served: typeof turn.served === "string" ? turn.served : null,
          usage: turn.usage ?? null });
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
