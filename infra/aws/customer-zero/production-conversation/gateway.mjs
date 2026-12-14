import { timingSafeEqual } from "node:crypto";
import { bindHostedAskNativeReads } from "./native-ask-recorded-page.mjs";
import { createThreadBoundAskEvents, sameAttemptSettled } from "./thread-bound-ask-events.mjs";

const commandsPath = "/api/ask/v1/commands";
const eventsPath = "/api/ask/v1/events";
const browserScopeHeader = "x-paige-conversation-scope";
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const digest = /^[a-f0-9]{64}$/;
const maxCommandBytes = 2_048;
const maxSendBytes = 36_000;
const requestKey = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/;
const maxResponseBytes = 2 * 1024 * 1024;
const headers = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };

function json(statusCode, data) {
  const body = JSON.stringify(data);
  if (Buffer.byteLength(body) > maxResponseBytes) return json(503, { error: "conversation_service_unavailable" });
  return { statusCode, headers: { ...headers, "content-type": "application/json; charset=utf-8" }, body };
}

function readCommand(event, allowSend) {
  const maxBytes = allowSend ? maxSendBytes : maxCommandBytes;
  if (typeof event.body !== "string" || event.body.length > Math.ceil(maxBytes / 3) * 4) return null;
  const data = Buffer.from(event.body, event.isBase64Encoded === true ? "base64" : "utf8");
  if (data.length > maxBytes || (event.isBase64Encoded === true && data.toString("base64") !== event.body)) return null;
  try {
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
    if (!value || Object.keys(value).length !== 2 || !value.args || Object.getPrototypeOf(value.args) !== Object.prototype) return null;
    const { command, args } = value;
    if (command === "ask_send" && allowSend) {
      const key = event.headers?.["idempotency-key"];
      if (Object.keys(args).length !== 2 || (args.chatId !== null && (typeof args.chatId !== "string" || !uuid.test(args.chatId))) ||
          typeof args.message !== "string" || !args.message.trim() || Buffer.byteLength(args.message) > 32_768 ||
          typeof key !== "string" || !requestKey.test(key)) return null;
      return { command, input: { chatId: args.chatId, requestKey: key, message: args.message } };
    }
    if (data.length > maxCommandBytes) return null;
    if (["chat_list", "ask_status"].includes(command) && Object.keys(args).length === 0) return { command, input: {} };
    if (command !== "chat_select") return null;
    if (Object.keys(args).length === 0) return { command, input: { chatId: null } };
    if (Object.keys(args).length === 1 && uuid.test(args.id ?? "")) return { command, input: { chatId: args.id } };
    return null;
  } catch {
    return null;
  }
}

function sameAttempt(a, b) {
  return a && b && a.workId === b.workId && a.workAttempt === b.workAttempt &&
    a.turnId === b.turnId && a.requestId === b.requestId;
}

function sameWork(a, b) {
  return sameAttempt(a, b) && a.workVersion === b.workVersion && a.status === b.status;
}

// The authorizer and this numeric integration run on the same fixed API.
// All native authority comes from that authorizer, never the command or query.
export function createProductionConversationGateway({ apiId, origin, scope, functionArn, nativeRead, writeAccess, clock = Date.now }) {
  if (!/^[a-z0-9]{10}$/.test(apiId ?? "") || new URL(origin).origin !== origin || !origin.startsWith("https://") ||
      !/^arn:aws:lambda:us-east-2:[0-9]{12}:function:[A-Za-z0-9_-]{1,64}$/.test(functionArn ?? "") ||
      !uuid.test(scope?.organization ?? "") || !slug.test(scope?.project ?? "") || !slug.test(scope?.application ?? "") ||
      scope.environment !== "production" || typeof nativeRead !== "function" ||
      (writeAccess !== undefined && (typeof writeAccess?.status !== "function" || typeof writeAccess?.send !== "function"))) {
    throw new TypeError("Expected the fixed production Conversation route and native reader");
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
    const commands = verb === "POST" && path === commandsPath;
    const events = verb === "GET" && path === eventsPath;
    if (event?.version !== "2.0" || request?.apiId !== apiId || request.domainName !== domain || request.stage !== "$default" ||
        !/^[1-9][0-9]*$/.test(execution?.functionVersion ?? "") ||
        execution.invokedFunctionArn !== functionArn + ":" + execution.functionVersion ||
        (!commands && !events) || route !== verb + " " + path || route !== request.routeKey ||
        event.headers?.["x-paige-cloud-hosted-origin"] !== origin) return json(404, { error: "not_found" });
    if (authority?.productionScope !== projection || !uuid.test(authority.productionActor ?? "") ||
        !digest.test(authority.productionSession ?? "")) return json(403, { error: "conversation_access_denied" });
    const browserOrigin = event.headers?.origin;
    const query = event.rawQueryString ?? "";
    if (typeof query !== "string" || query.length > 1_024 || (commands && query) ||
        (commands ? browserOrigin !== origin : browserOrigin != null && browserOrigin !== origin)) {
      return json(404, { error: "not_found" });
    }

    const signal = AbortSignal.timeout(7_500);
    const context = Object.freeze({ scope: fixedScope, actorId: authority.productionActor,
      sessionId: authority.productionSession, expiresAt: clock() + 7_500 });
    const read = async (operation, input, liveSignal = signal) => {
      liveSignal.throwIfAborted();
      const result = await nativeRead(context, operation, input, liveSignal);
      liveSignal.throwIfAborted();
      return result;
    };
    const session = { ...context, tenantId: organization };
    const current = async liveSignal => {
      const result = await read("verify_subject", {}, liveSignal);
      return result?.current === true && result.actorId === context.actorId && result.tenantId === organization;
    };
    try {
      if (commands) {
        if (event.headers?.["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
          return json(415, { error: "unsupported_media_type" });
        }
        const action = readCommand(event, writeAccess !== undefined);
        if (!action) return json(400, { error: "invalid_conversation_command" });
        const browserScope = authority.productionBrowserScope;
        const scopeIssued = typeof browserScope === "string" && digest.test(browserScope);
        if (action.command === "ask_send") {
          const supplied = event.headers?.[browserScopeHeader];
          if (!scopeIssued || typeof supplied !== "string" || !digest.test(supplied) ||
              !timingSafeEqual(Buffer.from(supplied, "hex"), Buffer.from(browserScope, "hex"))) {
            return json(403, { error: "conversation_access_denied" });
          }
        }
        if (!await current(signal)) return json(403, { error: "conversation_access_denied" });
        if (action.command === "ask_status") {
          const status = scopeIssued ? await writeAccess?.status(context, signal) : null;
          return status ? json(200, status) : json(503, { error: "conversation_service_unavailable" });
        }
        if (action.command === "ask_send") {
          const accepted = await writeAccess.send(context, action.input, signal);
          if (!accepted) return json(403, { error: "conversation_access_denied" });
          if (signal.aborted || !uuid.test(accepted.chat_id ?? "") || !uuid.test(accepted.turn_id ?? "") ||
              (action.input.chatId !== null && action.input.chatId !== accepted.chat_id)) {
            return json(503, { error: "conversation_service_unavailable" });
          }
          return json(202, { chat_id: accepted.chat_id, turn_id: accepted.turn_id });
        }
        const original = await read(action.command, action.input);
        if (original === null) return json(404, { error: "not_found" });
        if (!Array.isArray(original) || original.length > (action.command === "chat_list" ? 50 : 500)) {
          return json(503, { error: "conversation_service_unavailable" });
        }
        const response = json(200, original);
        if (response.statusCode === 200 && action.command === "chat_list" && scopeIssued) {
          response.headers[browserScopeHeader] = browserScope;
        }
        return response;
      }

      if (event.body) return json(400, { error: "invalid_conversation_event_request" });
      const originals = bindHostedAskNativeReads({
        readWorkForIntent: ({ thread, intent }, liveSignal) => read("read_work", { chatId: thread, intentId: intent }, liveSignal),
        readSavedPage: ({ thread, intent, after }, liveSignal) => read("read_page", { chatId: thread, intentId: intent, after }, liveSignal),
      });
      let opened;
      const fetchEvents = createThreadBoundAskEvents({ origin, scope: fixedScope,
        async openRecordedPage(scoped, selection) {
          if (!await current(scoped.signal)) return { response: new Response(null, { status: 403 }) };
          const { chatId, intentId } = selection;
          const work = await originals.readOriginalWorkForIntent(session, chatId, intentId, scoped.signal);
          if (!work) return { response: new Response(null, { status: 404 }) };
          const page = await originals.readOriginalRecordedPage(session, selection, work, scoped.signal);
          if (!page) return { response: new Response(null, { status: 404 }) };
          opened = work;
          return { response: page.response, snapshot: { ...selection, scope: fixedScope, actorId: context.actorId,
            sessionId: context.sessionId, work: { id: work.workId, version: work.workVersion, attempt: work.workAttempt } } };
        },
        async revalidate(_request, selection, liveSignal) {
          if (!await current(liveSignal)) return false;
          const latest = await originals.readOriginalWorkForIntent(session, selection.chatId, selection.intentId, liveSignal);
          if (sameWork(opened, latest)) return true;
          return selection.after === null && sameAttempt(opened, latest) && opened.status === "claimed" &&
            latest.status === "succeeded" && latest.workVersion === opened.workVersion + 1 ? sameAttemptSettled : false;
        },
      });
      const inbound = new Headers();
      if (browserOrigin != null) inbound.set("origin", browserOrigin);
      if (event.headers?.["last-event-id"] != null) inbound.set("last-event-id", event.headers["last-event-id"]);
      const result = await fetchEvents(new Request(origin + path + (query ? "?" + query : ""), { signal, headers: inbound }));
      if (!result.ok) return json(result.status, { error: result.status === 503 ? "conversation_service_unavailable" : "conversation_access_denied" });
      return { statusCode: result.status, headers: Object.fromEntries(result.headers), body: await result.text() };
    } catch {
      return json(503, { error: "conversation_service_unavailable" });
    }
  };
}
