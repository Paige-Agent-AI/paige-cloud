// Reserved HTTP API carrier for a finite page of original, persisted Ask events.
const headers = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
const path = "/api/ask/v1/events";
const sse = /^text\/event-stream(?:\s*;|$)/i;
export const sameAttemptSettled = Symbol("sameAttemptSettled");
const streamHeaders = { ...headers, "content-type": "text/event-stream; charset=utf-8" };

function withoutBody(status) {
  return new Response(null, { status, headers });
}

function abortable(operation, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    Promise.resolve(operation).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

function cancel(body) {
  if (body && !body.locked) void body.cancel().catch(() => {});
}

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const scopeKeys = ["organization", "project", "application", "environment"];
const reference = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/.test(value);

function readSelector(url, cursor) {
  const keys = [...url.searchParams.keys()];
  const chatId = url.searchParams.get("chat_id");
  const intentId = url.searchParams.get("intent_id");
  if (keys.length !== 2 || !keys.includes("chat_id") || !keys.includes("intent_id") ||
      !uuid.test(chatId ?? "") || !uuid.test(intentId ?? "") ||
      (cursor !== null && !uuid.test(cursor))) return null;
  return Object.freeze({ chatId, intentId, after: cursor });
}

function currentSnapshot(value, selected, expectedScope) {
  const scope = value?.scope;
  const work = value?.work;
  if (!scope || !scopeKeys.every(key => scope[key] === expectedScope[key]) ||
      ![value.actorId, value.sessionId].every(reference) ||
      value.chatId !== selected.chatId || value.intentId !== selected.intentId || value.after !== selected.after ||
      !work || !uuid.test(work.id ?? "") || !Number.isSafeInteger(work.version) || work.version < 1 ||
      !Number.isSafeInteger(work.attempt) || work.attempt < 1) return null;

  return Object.freeze({
    scope: expectedScope, actorId: value.actorId, sessionId: value.sessionId,
    chatId: selected.chatId, intentId: selected.intentId, after: selected.after,
    work: Object.freeze({ id: work.id, version: work.version, attempt: work.attempt }),
  });
}


export function createThreadBoundAskEvents({ origin, scope, openRecordedPage, revalidate, timeoutMs = 3500, maxBytes = 2 * 1024 * 1024 }) {
  const allowed = new URL(origin);
  const expectedScope = Object.freeze(Object.fromEntries(scopeKeys.map(key => [key, scope?.[key]])));
  if (allowed.origin !== origin || allowed.protocol !== "https:" ||
      !scopeKeys.every(key => reference(expectedScope[key])) ||
      ![openRecordedPage, revalidate].every(fn => typeof fn === "function") ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 3500 ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 2 * 1024 * 1024) {
    throw new TypeError("Expected an exact origin, original finite event reader and current authority");
  }
  return async function handle(request) {
    const url = new URL(request.url);
    const browserOrigin = request.headers.get("origin");
    if (request.method !== "GET" || url.origin !== origin || url.pathname !== path ||
        (browserOrigin !== null && browserOrigin !== origin) || request.signal.aborted) return withoutBody(404);

    const selection = readSelector(url, request.headers.get("last-event-id"));
    if (!selection) return withoutBody(404);

    const scope = new AbortController();
    const signal = AbortSignal.any([request.signal, scope.signal, AbortSignal.timeout(timeoutMs)]);
    const protectedRequest = new Request(request, { signal });
    let reader;
    let ended = false;
    try {
      const attempt = Promise.resolve().then(() => {
        signal.throwIfAborted();
        return openRecordedPage(protectedRequest, selection);
      }).then(page => {
        if (signal.aborted) cancel(page?.response?.body);
        return page;
      });
      const page = await abortable(attempt, signal);
      const response = page?.response;
      if (!(response instanceof Response)) return withoutBody(503);
      if (!response.ok) {
        cancel(response.body);
        return withoutBody(response.status >= 400 && response.status <= 599 ? response.status : 503);
      }
      if (response.status !== 200 || !response.body || !sse.test(response.headers.get("content-type") ?? "")) {
        cancel(response.body);
        return withoutBody(503);
      }

      const snapshot = currentSnapshot(page.snapshot, selection, expectedScope);
      if (!snapshot) {
        cancel(response.body);
        return withoutBody(503);
      }
      reader = response.body.getReader();
      const chunks = [];
      let size = 0;
      while (true) {
        const item = await abortable(reader.read(), signal);
        if (item.done) {
          ended = true;
          break;
        }
        if (!(item.value instanceof Uint8Array) || (size += item.value.byteLength) > maxBytes) {
          return withoutBody(503);
        }
        chunks.push(item.value);
      }

      // A buffered response becomes visible all at once. Recheck the original
      // authenticated session and recorded Work authority before releasing it.
      const current = await abortable(Promise.resolve().then(() => {
        signal.throwIfAborted();
        return revalidate(protectedRequest, snapshot, signal);
      }), signal);
      if (signal.aborted) return withoutBody(404);
      if (current === sameAttemptSettled) {
        return new Response('event: ready\ndata: {}\n\n', { headers: streamHeaders });
      }
      if (current !== true) return withoutBody(404);
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return new Response(bytes, { headers: streamHeaders });
    } catch {
      return withoutBody(request.signal.aborted ? 404 : 503);
    } finally {
      scope.abort();
      if (reader) {
        if (!ended) void reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    }
  };
}

