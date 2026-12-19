// Shared Ask PAIGE Conversation API gateway.
//
// This service is the Cloud-owned half of the hosted Ask conversation
// contract. It is authorized upstream by the dedicated Ask owner REQUEST
// authorizer (never a Cloud session) and serves:
//   POST /api/ask/v1/commands  chat_list | chat_select | ask_status |
//                              ask_receipts | ask_send
//   GET  /api/ask/v1/events    finite terminal SSE page + Last-Event-ID
//                              reconnect without duplicate replay.
//
// Ask provider/inference execution belongs to the Ask inference handler. When
// `send` is configured, the gateway forwards the canonical ask_send envelope to
// that handler and validates/relays its 202 receipt and error outcomes.
import { timingSafeEqual } from "node:crypto";

export const askCommandsPath = "/api/ask/v1/commands";
export const askEventsPath = "/api/ask/v1/events";
export const askConversationScopeHeader = "x-paige-conversation-scope";
export const terminalConversationStates = Object.freeze([
  "FINAL", "REFUSED", "WITHHELD", "INTERRUPTED", "LIMIT_REACHED",
]);

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const digest = /^[a-f0-9]{64}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const errorCode = /^[a-z0-9_]{1,64}$/;
const maxCommandBytes = 2_048;
const maxSendBytes = 36_000;
const maxMessageBytes = 8_192;
const maxResponseBytes = 2 * 1024 * 1024;
const maxListRows = 50;
const maxTurnRows = 500;
const terminalStates = new Set(terminalConversationStates);
const responseHeaders = Object.freeze({
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
});
const sseHeaders = Object.freeze({
  ...responseHeaders,
  "content-type": "text/event-stream; charset=utf-8",
});
const relayStatuses = new Set([400, 401, 403, 404, 409, 429, 499, 503, 504]);

function json(statusCode, data, extraHeaders) {
  const body = JSON.stringify(data);
  if (Buffer.byteLength(body) > maxResponseBytes) {
    return json(503, { error: "conversation_service_unavailable" });
  }
  return {
    statusCode,
    headers: {
      ...responseHeaders,
      "content-type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
    body,
  };
}

/** The Ask browser's required renderable PAIGE Cloud route status. */
export function paigeAskStatus() {
  return {
    gateways: [{
      gateway: "paige_cloud", label: "PAIGE Cloud", reachable: true, authenticated: true,
      catalog_count: 1, detail: "Ready", rank: 1,
    }],
    catalog: [{
      id: "openrouter/free", gateway: "paige_cloud", coding_tier: 0, tools: false,
      context_bytes: maxMessageBytes,
    }],
    selection: "auto",
    manual_pin: null,
    openrouter_connected: false,
  };
}

function renderableAskStatus(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { gateways, catalog, selection, manual_pin: manualPin, openrouter_connected: connected } = value;
  return Array.isArray(gateways) && gateways.length > 0 && gateways.length <= 16 &&
    gateways.every(g => g && typeof g.gateway === "string" && typeof g.label === "string") &&
    gateways.some(g => g.gateway === "paige_cloud" && g.reachable === true && g.authenticated === true) &&
    Array.isArray(catalog) && catalog.length > 0 && catalog.length <= 64 &&
    catalog.every(model => model && typeof model.id === "string" && typeof model.gateway === "string") &&
    catalog.some(model => model.gateway === "paige_cloud" && model.id.trim()) &&
    typeof selection === "string" && selection.length <= 32 &&
    (manualPin === null || typeof manualPin === "string") && typeof connected === "boolean";
}

/** Project durable owned-chat rows to the Ask `chat_list` wire shape. */
export function projectChatList(rows) {
  if (!Array.isArray(rows) || rows.length > maxListRows) throw new Error("invalid_conversation_list");
  const seen = new Set();
  const projected = [];
  for (const row of rows) {
    if (!row || typeof row !== "object" || typeof row.chatId !== "string" || !uuid.test(row.chatId) ||
        seen.has(row.chatId) || (row.title !== null && typeof row.title !== "string") ||
        typeof row.updated !== "number" || !Number.isFinite(row.updated) || row.updated < 0 ||
        !Number.isSafeInteger(row.messageCount) || row.messageCount < 0) {
      throw new Error("invalid_conversation_list");
    }
    const updatedAt = new Date(row.updated);
    if (!Number.isFinite(updatedAt.getTime())) throw new Error("invalid_conversation_list");
    seen.add(row.chatId);
    projected.push({
      id: row.chatId,
      title: row.title ?? null,
      updated_at: updatedAt.toISOString(),
      is_archived: false,
      message_count: row.messageCount,
    });
  }
  return projected.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Project durable messages to the Ask `chat_select` wire rows. */
export function projectChatTurns(rows) {
  if (!Array.isArray(rows) || rows.length > maxTurnRows) throw new Error("invalid_conversation_turns");
  let lastSeq = 0;
  const projected = [];
  for (const row of rows) {
    if (!row || typeof row !== "object" || typeof row.id !== "string" || !uuid.test(row.id) ||
        typeof row.seq !== "number" || !Number.isSafeInteger(row.seq) || row.seq <= lastSeq ||
        !["user", "assistant", "system"].includes(row.role) || typeof row.content !== "string") {
      throw new Error("invalid_conversation_turns");
    }
    lastSeq = row.seq;
    if (row.role !== "assistant") {
      projected.push({ id: row.id, seq: row.seq, role: row.role, content: row.content });
      continue;
    }
    const intent = row.interactive_intent_id ?? null;
    const state = row.interactive_terminal_state ?? null;
    if (intent !== null && (typeof intent !== "string" || !uuid.test(intent))) {
      throw new Error("invalid_conversation_turns");
    }
    if (state !== null && !terminalStates.has(state)) throw new Error("invalid_conversation_turns");
    projected.push({
      id: row.id, seq: row.seq, role: "assistant", content: row.content,
      ...(intent === null ? {} : { interactive_intent_id: intent }),
      ...(state === null ? {} : { interactive_terminal_state: state }),
    });
  }
  return projected;
}

/** Identity-scoped durable conversation read service. */
export function createAskConversationService(store) {
  if (!store || typeof store.listConversations !== "function" ||
      typeof store.readAskConversation !== "function") {
    throw new TypeError("Expected the identity-scoped Ask conversation store");
  }
  const read = async (actor, chatId) => {
    const row = await store.readAskConversation(actor, chatId);
    if (row === null || row === undefined) return null;
    if (typeof row !== "object" || row.chatId !== chatId || !Array.isArray(row.messages)) {
      throw new Error("invalid_conversation_read");
    }
    return projectChatTurns(row.messages);
  };
  return Object.freeze({
    async listConversations(actor) {
      return projectChatList(await store.listConversations(actor));
    },
    readConversation: read,
    async requestCancel(actor, turnId) {
      if (typeof store.requestCancel !== "function") return false;
      return (await store.requestCancel({ turnId, actor })) === true;
    },
    async findAssistantTurn(actor, chatId, intentId) {
      const turns = await read(actor, chatId);
      if (turns === null) return null;
      return turns.find(row => row.role === "assistant" &&
        row.interactive_intent_id === intentId) ?? null;
    },
  });
}

function readCommand(event) {
  if (typeof event.body !== "string") return null;
  if (event.body.length > Math.ceil(maxSendBytes / 3) * 4) return null;
  let data;
  if (event.isBase64Encoded === true) {
    data = Buffer.from(event.body, "base64");
    if (data.toString("base64") !== event.body) return null;
  } else {
    data = Buffer.from(event.body, "utf8");
  }
  if (data.length > maxSendBytes) return null;
  let value;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
  } catch {
    return null;
  }
  if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).length !== 2 || !("command" in value) || !("args" in value)) return null;
  const { command, args } = value;
  if (!args || Object.getPrototypeOf(args) !== Object.prototype) return null;
  const keys = Object.keys(args);
  if (command === "chat_list" || command === "ask_status" || command === "ask_receipts") {
    return keys.length === 0 ? { command, args: {} } : null;
  }
  if (command === "chat_select") {
    if (keys.length === 0) return { command, args: { id: null } };
    return keys.length === 1 && keys[0] === "id" && typeof args.id === "string" && uuid.test(args.id)
      ? { command, args: { id: args.id } } : null;
  }
  if (command === "ask_send") {
    if (data.length > maxSendBytes || !keys.every(key => key === "chatId" || key === "message") ||
        !keys.includes("message")) return null;
    const chatId = args.chatId ?? null;
    if (args.chatId !== undefined && args.chatId !== null &&
        (typeof args.chatId !== "string" || !uuid.test(args.chatId))) return null;
    if (typeof args.message !== "string" || !args.message.trim() ||
        Buffer.byteLength(args.message, "utf8") > maxMessageBytes) return null;
    return { command, args: { chatId, message: args.message } };
  }
  if (command === "ask_cancel") {
    return keys.length === 1 && keys[0] === "turnId" && typeof args.turnId === "string" && uuid.test(args.turnId)
      ? { command, args: { turnId: args.turnId } } : null;
  }
  if (command === "ask_resume" || command === "engineering_work_read") {
    return { command, args: {} };
  }
  return null;
}

function readEventSelector(query, rawCursor) {
  if (typeof query !== "string" || query.length === 0 || query.length > 1_024) return null;
  const entries = [...new URLSearchParams(query).entries()];
  if (entries.length !== 2) return null;
  const keys = entries.map(([key]) => key).sort();
  if (keys[0] !== "chat_id" || keys[1] !== "intent_id") return null;
  const values = Object.fromEntries(entries);
  if (typeof values.chat_id !== "string" || !uuid.test(values.chat_id) ||
      typeof values.intent_id !== "string" || !uuid.test(values.intent_id)) return null;
  if (rawCursor !== undefined && rawCursor !== null &&
      (typeof rawCursor !== "string" || !uuid.test(rawCursor))) return null;
  return Object.freeze({
    chatId: values.chat_id,
    intentId: values.intent_id,
    cursor: rawCursor ?? null,
  });
}

function askSendResponse(result, requestedChatId) {
  if (!result || typeof result !== "object" || !Number.isInteger(result.statusCode)) {
    return json(503, { error: "conversation_service_unavailable" });
  }
  const { statusCode, payload } = result;
  if (statusCode === 202) {
    if (!payload || typeof payload !== "object" ||
        typeof payload.chat_id !== "string" || !uuid.test(payload.chat_id) ||
        typeof payload.turn_id !== "string" || !uuid.test(payload.turn_id) ||
        (payload.turnId !== undefined && payload.turnId !== payload.turn_id) ||
        (requestedChatId !== null && payload.chat_id !== requestedChatId)) {
      return json(503, { error: "conversation_service_unavailable" });
    }
    return json(202, { chat_id: payload.chat_id, turn_id: payload.turn_id });
  }
  if (!relayStatuses.has(statusCode)) {
    return json(503, { error: "conversation_service_unavailable" });
  }
  const error = typeof payload?.error === "string" && errorCode.test(payload.error)
    ? payload.error : "conversation_service_unavailable";
  const out = { error };
  if (typeof payload?.message === "string" && payload.message.length > 0 &&
      payload.message.length <= 400) out.message = payload.message;
  return json(statusCode, out);
}

// Relay a canonical ask_send envelope to the Ask inference Lambda and map its
// API Gateway proxy response to a normalized gateway result.
export function createAskLambdaSendPort({ invoke, functionName }) {
  if (typeof invoke !== "function" || typeof functionName !== "string" || !functionName) {
    throw new TypeError("Expected an invoke port and the Ask inference function name");
  }
  return async function send({ event }) {
    const response = await invoke({
      FunctionName: functionName,
      InvocationType: "RequestResponse",
      Payload: Buffer.from(JSON.stringify(event), "utf8"),
    });
    if (response?.FunctionError !== undefined) return null;
    let raw = response?.Payload;
    if (raw === undefined && response && Number.isInteger(response.statusCode)) {
      raw = response;
    }
    if (raw === undefined || raw === null) return null;
    let handler;
    if (typeof raw === "string" || raw instanceof Uint8Array || Buffer.isBuffer(raw)) {
      const text = Buffer.from(raw).toString("utf8");
      if (!text) return null;
      handler = JSON.parse(text);
    } else if (typeof raw === "object" && Number.isInteger(raw.statusCode)) {
      handler = raw;
    } else {
      return null;
    }
    if (!handler || !Number.isInteger(handler.statusCode)) return null;
    let payload = null;
    try {
      payload = typeof handler.body === "string" ? JSON.parse(handler.body) : handler.body ?? null;
    } catch {
      payload = null;
    }
    return { statusCode: handler.statusCode, payload };
  };
}

export function createAskConversationGateway({
  apiId, origin, scope, functionArn, service, send, status = paigeAskStatus, timeoutMs = 7_500,
}) {
  const originUrl = typeof origin === "string" ? (() => { try { return new URL(origin); } catch { return null; } })() : null;
  if (!/^[a-z0-9]{10}$/.test(apiId ?? "") || !originUrl || originUrl.origin !== origin ||
      originUrl.protocol !== "https:" || !/^arn:aws:lambda:us-east-2:[0-9]{12}:function:[A-Za-z0-9_-]{1,64}$/.test(functionArn ?? "") ||
      !uuid.test(scope?.organization ?? "") || !slug.test(scope?.project ?? "") ||
      !slug.test(scope?.application ?? "") || scope.environment !== "production" ||
      !service || typeof service.listConversations !== "function" ||
      typeof service.readConversation !== "function" || typeof service.findAssistantTurn !== "function" ||
      (send !== undefined && typeof send !== "function") || typeof status !== "function" ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) {
    throw new TypeError("Expected the fixed Ask Conversation route, service and ports");
  }
  const { organization, project, application, environment } = scope;
  const fixedScope = Object.freeze({ organization, project, application, environment });
  const projection = [organization, project, application, environment].join("/");
  const domain = apiId + ".execute-api.us-east-2.amazonaws.com";

  return async function handle(event, execution) {
    const request = event?.requestContext;
    const authority = request?.authorizer?.lambda;
    const verb = request?.http?.method;
    const route = event?.routeKey;
    const path = event?.rawPath;
    const commands = verb === "POST" && path === askCommandsPath;
    const events = verb === "GET" && path === askEventsPath;
    if (event?.version !== "2.0" || request?.apiId !== apiId || request.domainName !== domain ||
        request.stage !== "$default" ||
        !/^[1-9][0-9]*$/.test(execution?.functionVersion ?? "") ||
        execution.invokedFunctionArn !== functionArn + ":" + execution.functionVersion ||
        (!commands && !events) || route !== verb + " " + path || route !== request.routeKey ||
        event.headers?.["x-paige-cloud-hosted-origin"] !== origin) {
      return json(404, { error: "not_found" });
    }
    if (authority?.productionScope !== projection || !uuid.test(authority.productionActor ?? "") ||
        !digest.test(authority.productionSession ?? "")) {
      return json(403, { error: "conversation_access_denied" });
    }
    const browserOrigin = event.headers?.origin;
    const query = event.rawQueryString ?? "";
    if (typeof query !== "string" || query.length > 1_024 || (commands && query) ||
        (commands ? browserOrigin !== origin : browserOrigin != null && browserOrigin !== origin)) {
      return json(404, { error: "not_found" });
    }
    const browserScope = typeof authority.productionBrowserScope === "string" &&
      digest.test(authority.productionBrowserScope) ? authority.productionBrowserScope : null;
    const actor = authority.productionActor;

    if (commands) {
      if (event.headers?.["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
        return json(415, { error: "unsupported_media_type" });
      }
      const action = readCommand(event);
      if (!action) return json(400, { error: "invalid_conversation_command" });
      try {
        if (action.command === "ask_status") {
          let value;
          try {
            value = await status(Object.freeze({
              actor, sessionId: authority.productionSession, scope: fixedScope,
            }));
          } catch {
            value = null;
          }
          return renderableAskStatus(value)
            ? json(200, value)
            : json(503, { error: "conversation_service_unavailable" });
        }
        if (action.command === "ask_receipts") return json(200, []);
        if (action.command === "chat_list") {
          const list = await service.listConversations(actor);
          const response = json(200, list);
          if (browserScope) response.headers[askConversationScopeHeader] = browserScope;
          return response;
        }
        if (action.command === "chat_select") {
          if (action.args.id === null) return json(404, { error: "not_found" });
          const turns = await service.readConversation(actor, action.args.id);
          return turns === null ? json(404, { error: "not_found" }) : json(200, turns);
        }
        if (action.command === "ask_cancel") {
          const cancelled = await service.requestCancel(actor, action.args.turnId);
          return json(200, { cancelled });
        }
        if (action.command === "ask_send") {
          const supplied = event.headers?.[askConversationScopeHeader];
          if (!browserScope || typeof supplied !== "string" || !digest.test(supplied) ||
              !timingSafeEqual(Buffer.from(supplied, "hex"), Buffer.from(browserScope, "hex"))) {
            return json(403, { error: "conversation_access_denied" });
          }
          const key = event.headers?.["idempotency-key"];
          if (typeof key !== "string" || !uuid.test(key)) {
            return json(400, { error: "idempotency_key_required" });
          }
          if (typeof send !== "function") {
            return json(503, { error: "conversation_service_unavailable" });
          }
          const forwarded = {
            ...event,
            body: JSON.stringify({
              command: "ask_send",
              args: { chatId: action.args.chatId, message: action.args.message },
            }),
          };
          let result;
          try {
            result = await send({
              event: forwarded, actor, scope: fixedScope, sessionId: authority.productionSession,
              idempotencyKey: key, chatId: action.args.chatId, message: action.args.message,
              signal: AbortSignal.timeout(timeoutMs),
            });
          } catch {
            result = null;
          }
          return askSendResponse(result, action.args.chatId);
        }
        return json(503, { error: "conversation_service_unavailable" });
      } catch {
        return json(503, { error: "conversation_service_unavailable" });
      }
    }

    if (event.body) return json(400, { error: "invalid_conversation_event_request" });
    const selection = readEventSelector(query, event.headers?.["last-event-id"]);
    if (!selection) return json(404, { error: "not_found" });
    try {
      const row = await service.findAssistantTurn(actor, selection.chatId, selection.intentId);
      if (!row || typeof row.interactive_terminal_state !== "string" ||
          !terminalStates.has(row.interactive_terminal_state)) {
        return json(404, { error: "not_found" });
      }
      if (selection.cursor !== null) {
        if (selection.cursor !== row.id) return json(404, { error: "not_found" });
        return {
          statusCode: 200,
          headers: { ...sseHeaders },
          body: "event: ready\ndata: {}\n\n",
        };
      }
      const payload = {
        role: "assistant",
        turn_id: row.id,
        thread_id: selection.chatId,
        interactive_intent_id: selection.intentId,
        content: row.content,
      };
      return {
        statusCode: 200,
        headers: { ...sseHeaders },
        body: `retry: 100\n\nevent: ${row.interactive_terminal_state}\nid: ${row.id}\ndata: ${JSON.stringify(payload)}\n\n`,
      };
    } catch {
      return json(503, { error: "conversation_service_unavailable" });
    }
  };
}
