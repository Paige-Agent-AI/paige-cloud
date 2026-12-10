const eventPattern = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/;
const approvalTokenPattern = /^[0-9a-f]{16}(?::[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/;
const requestLimit = 32 * 1024;
const quietHeaders = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
const commands = Object.freeze({
  ask_status: [],
  ask_receipts: [],
  chat_list: [],
  chat_select: ["id"],
  ask_send: ["chatId", "message"],
  ask_resume: ["chatId", "confirmations"],
  ask_cancel: ["turnId"],
});
const scopeFields = ["organization", "project", "application", "environment"];

function bodyless(status) {
  return new Response(null, { status, headers: quietHeaders });
}

async function readBoundedJson(body) {
  if (!body) return null;
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    let bytes = 0;
    let json = "";
    while (true) {
      const part = await reader.read();
      if (part.done) return JSON.parse(json + decoder.decode());
      bytes += part.value.byteLength;
      if (bytes > requestLimit) return null;
      json += decoder.decode(part.value, { stream: true });
    }
  } catch {
    return null;
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function checkedCommand(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => key !== "command" && key !== "args") ||
      typeof value.command !== "string" || !Object.hasOwn(commands, value.command)) return null;
  const { command } = value;
  const args = value.args === undefined ? {} : value.args;
  if (!args || typeof args !== "object" || Array.isArray(args)) return null;
  const fields = Object.keys(args);
  if (fields.some(key => !commands[command].includes(key))) return null;
  for (const key of commands[command]) {
    const item = args[key];
    if (command === "chat_select" && key === "id" && !Object.hasOwn(args, "id")) continue;
    if (key === "confirmations" && command === "ask_resume" && !Object.hasOwn(args, "confirmations")) continue;
    if (key === "message") {
      if (typeof item !== "string" || !item.trim() || item.length > 16_000) return null;
    } else if (key === "confirmations") {
      if (!Array.isArray(item) || item.length < 1 || item.length > 16 ||
          !item.every(token => typeof token === "string" && approvalTokenPattern.test(token))) return null;
    } else if (key === "chatId" && command === "ask_send" && item === null) {
      continue;
    } else if (typeof item !== "string" || !eventPattern.test(item)) {
      return null;
    }
  }
  return Object.freeze({ command, args: Object.freeze(Object.fromEntries(fields.map(key => [key, args[key]]))) });
}

// This only adapts HTTP. Original Accounts/Trust owns session resolution;
// the original Ask/Work host owns authorization, idempotency, receipts, and replay.
// The event host sends ready only after all native subscriptions are installed.
export function createHostedAskTransport({ origin, scope, resolveSession, invokeOriginal, openOriginalEvents }) {
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.origin !== origin || !scopeFields.every(key => typeof scope?.[key] === "string" && scope[key]) ||
      ![resolveSession, invokeOriginal, openOriginalEvents].every(port => typeof port === "function")) {
    throw new TypeError("Expected one admitted application origin and the original authenticated Ask ports");
  }
  const selected = Object.freeze(Object.fromEntries(scopeFields.map(key => [key, scope[key]])));
  return async function handle(request) {
    const route = new URL(request.url);
    if (route.origin !== origin || route.search || (request.headers.has("origin") && request.headers.get("origin") !== origin)) return bodyless(404);
    const wantsCommand = route.pathname === "/api/ask/v1/commands" && request.method === "POST";
    const wantsEvents = route.pathname === "/api/ask/v1/events" && request.method === "GET";
    if ((!wantsCommand && !wantsEvents) ||
        (wantsCommand && (request.headers.get("origin") !== origin ||
          request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json"))) return bodyless(404);

    const admitted = await resolveSession(request, selected);
    if (!admitted || !scopeFields.every(key => admitted.scope?.[key] === selected[key]) ||
        typeof admitted.actorId !== "string" || !admitted.actorId ||
        typeof admitted.sessionId !== "string" || !admitted.sessionId ||
        !(admitted.signal instanceof AbortSignal) || admitted.signal.aborted || request.signal.aborted) return bodyless(404);
    const context = Object.freeze({ scope: selected, actorId: admitted.actorId, sessionId: admitted.sessionId });
    const signal = AbortSignal.any([request.signal, admitted.signal]);

    if (wantsEvents) {
      const cursor = request.headers.get("last-event-id");
      if (cursor !== null && !eventPattern.test(cursor)) return bodyless(400);
      const stream = await openOriginalEvents(context, cursor, signal);
      if (!(stream instanceof ReadableStream)) return bodyless(503);
      if (signal.aborted) {
        void stream.cancel().catch(() => {});
        return bodyless(404);
      }
      const guarded = stream.pipeThrough(new TransformStream({
        transform(bytes, output) {
          signal.throwIfAborted();
          output.enqueue(bytes);
        },
      }), { signal });
      return new Response(guarded, { headers: { ...quietHeaders, "content-type": "text/event-stream; charset=utf-8" } });
    }

    const parsed = checkedCommand(await readBoundedJson(request.body));
    if (!parsed) return bodyless(400);
    const nonce = request.headers.get("idempotency-key");
    const readOnly = ["ask_status", "ask_receipts", "chat_list"].includes(parsed.command) ||
      (parsed.command === "chat_select" && !Object.hasOwn(parsed.args, "id"));
    const mutates = !readOnly;
    if ((nonce !== null || mutates) && (nonce === null || !eventPattern.test(nonce))) return bodyless(400);
    if (signal.aborted) return bodyless(404);
    const result = await invokeOriginal(context, parsed, nonce, signal);
    if (signal.aborted) return bodyless(404);
    if (!result || !Number.isInteger(result.status) || result.status < 200 ||
        (result.status >= 300 && result.status < 400) || result.status > 599) return bodyless(503);
    if (result.status === 204 || result.status === 205) return bodyless(result.status);
    if (result.body === undefined) return bodyless(503);
    return Response.json(result.body, { status: result.status, headers: quietHeaders });
  };
}
