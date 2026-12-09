import { createHmac, timingSafeEqual } from "node:crypto";

// Original Work host — HTTP edge (bounded source-first reconstruction).
//
// Reconstruction scope (owner authorization 2026-12-09, recorded on
// ANT-176/178/186): the successor ask-work-host.ts adapter (sha256
// 73784c23…) is not present in any available checkout, so this module
// reconstructs only the signed HTTP boundary around the original ports.
// It is glue, not an engine: it dispatches no work, persists no
// conversations, opens no inference, and derives no authority itself.
// Production composition binds the injected ports to the original
// canonical implementations (lease authority over the original session/
// Trust records, chat/turn persistence, Harness execution, Model Fabric
// serving, recorded-event feed). When the custody successor is recovered,
// this edge must be diffed against it and any divergence reconciled in
// favour of the original.
//
// Wire contract (mirrors hosted-work-client.mjs exactly):
//   POST /commands  body {context, action, nonce}
//                   sig = HMAC(secret, "POST /commands\0" + rawBody + "\0" + ts)
//   GET  /events    x-paige-work-payload = base64url(JSON {context, cursor})
//                   sig = HMAC(secret, "GET /events\0" + payloadText + "\0" + ts)
//                   last-event-id header, when present, must equal payload cursor
// Headers: x-paige-work-timestamp (integer seconds), x-paige-work-signature (hex).
//
// Resolution of the open protocol questions (G1–G6):
//   G1 events authentication: signed payload header above; the host
//      verifies the HMAC over the exact payload text before parsing, so
//      initial subscribes (cursor null) are authenticated and the lease
//      can be re-derived before any event flows.
//   G2 timestamp window: |now - ts| <= windowSeconds (default 300).
//   G3 replay: a presented nonce is claimed single-use in the injected
//      durable store before dispatch; a completed claim replays its
//      stored result (idempotent retry), an in-flight claim answers 409,
//      and a failed/non-2xx dispatch releases the claim so the caller may
//      retry. GET /events carries no nonce: the short window, per-connect
//      lease recheck, and signature binding of context+cursor bound replay.
//      nonceTtlSeconds must be >= windowSeconds so no claim can expire
//      while a captured assertion is still valid.
//   G4 response vocabulary: owned by the original dispatch port (the
//      browser in custody source is the real consumer). This edge only
//      sanctions the envelope: 200 JSON for reads, 202 {turnId} expected
//      for ask_send/ask_resume acceptances, 204/205 bodyless permitted;
//      1xx/3xx/invalid results are replaced with a sanitized 503.
//   G5 error mapping: 400 malformed body/context/action/cursor/nonce,
//      401 missing/invalid/expired signature or payload header,
//      404 lease denied or work not owned (opaque; no existence leak),
//      409 nonce already in flight, 413 body too large,
//      503 port unavailable or port fault (sanitized, no upstream text).
//   G6 SSE vocabulary: {id, event, data} records from the original feed
//      port; id and event must match the bounded token pattern, data is
//      a single-line string or any JSON value. `ready` (no id) is emitted
//      only after the feed port has resolved, i.e. after its native
//      subscriptions are installed. An invalid record fails closed: the
//      stream ends without emitting it.
//
// Port contracts (all injected; construction fails closed without them):
//   acquireLease(context, signal) -> lease | null
//     lease.signal: optional AbortSignal (turn + withdrawal, original-owned)
//     lease.release(): optional, called exactly once per admission
//   dispatchWork({context, lease, action, nonce, signal}) -> {status, body?}
//   openWorkEvents({context, lease, cursor, signal}) -> AsyncIterable<{id,event,data}>
//     Must resolve only after subscriptions are installed and must stop
//     when signal aborts.
//   replayStore.claim({scope, actorId, command, nonce, ttlSeconds})
//     -> {state:"claimed"} | {state:"in_flight"} | {state:"completed", status, body}
//   replayStore.complete({scope, actorId, command, nonce, ttlSeconds}, {status, body})
//   replayStore.release({scope, actorId, command, nonce})
//     Production must back this with the original durable Work store; an
//     in-memory store is qualification-only and must never be composed
//     into a serving deployment.

const eventPattern = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/;
const timestampPattern = /^\d{1,12}$/;
const signaturePattern = /^[0-9a-f]{64}$/;
const payloadHeaderPattern = /^[A-Za-z0-9_-]+$/;
const requestLimit = 64 * 1024;
const encoder = new TextEncoder();
const quietHeaders = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
// Keep in sync with hosted-ask-transport.mjs (the browser-facing whitelist).
const commands = Object.freeze({
  ask_status: [],
  ask_receipts: [],
  chat_list: [],
  chat_select: ["id"],
  ask_send: ["chatId", "message"],
  ask_resume: ["chatId"],
  ask_cancel: ["turnId"],
});
const scopeFields = ["organization", "project", "application", "environment"];

function errorResponse(status, error) {
  return Response.json({ error }, { status, headers: quietHeaders });
}

function checkedContext(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => key !== "scope" && key !== "actorId" && key !== "sessionId") ||
      !value.scope || typeof value.scope !== "object" || Array.isArray(value.scope) ||
      Object.keys(value.scope).some(key => !scopeFields.includes(key)) ||
      !scopeFields.every(key => typeof value.scope[key] === "string" && eventPattern.test(value.scope[key])) ||
      typeof value.actorId !== "string" || !eventPattern.test(value.actorId) ||
      typeof value.sessionId !== "string" || !eventPattern.test(value.sessionId)) return null;
  return Object.freeze({
    scope: Object.freeze(Object.fromEntries(scopeFields.map(key => [key, value.scope[key]]))),
    actorId: value.actorId,
    sessionId: value.sessionId,
  });
}

function checkedAction(value) {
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
    if (key === "message") {
      if (typeof item !== "string" || !item.trim() || item.length > 16_000) return null;
    } else if (key === "chatId" && command === "ask_send" && item === null) {
      continue;
    } else if (typeof item !== "string" || !eventPattern.test(item)) {
      return null;
    }
  }
  return Object.freeze({ command, args: Object.freeze(Object.fromEntries(fields.map(key => [key, args[key]]))) });
}

function isMutating({ command, args }) {
  return !(["ask_status", "ask_receipts", "chat_list"].includes(command) ||
    (command === "chat_select" && !Object.hasOwn(args, "id")));
}

async function readRawBody(body) {
  if (!body) return "";
  const reader = body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > requestLimit) return null;
      chunks.push(part.value);
    }
  } catch {
    return null;
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const all = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) { all.set(chunk, offset); offset += chunk.byteLength; }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(all);
  } catch {
    return null;
  }
}

function sanitizedResult(result) {
  if (!result || !Number.isInteger(result.status) || result.status < 200 ||
      (result.status >= 300 && result.status < 400) || result.status > 599) return null;
  if (result.status === 204 || result.status === 205) return { status: result.status };
  if (result.body === undefined) return null;
  try {
    JSON.stringify(result.body);
  } catch {
    return null;
  }
  return { status: result.status, body: result.body };
}

export function createHostedWorkHost({
  secret,
  acquireLease,
  dispatchWork,
  openWorkEvents,
  replayStore,
  clock = () => new Date(),
  windowSeconds = 300,
  nonceTtlSeconds = 600,
} = {}) {
  if (typeof secret !== "string" || Buffer.byteLength(secret) < 32) {
    throw new TypeError("Expected a Work host secret of at least 32 bytes");
  }
  if (![acquireLease, dispatchWork, openWorkEvents].every(port => typeof port === "function")) {
    throw new TypeError("Expected the original lease, dispatch and event-feed ports");
  }
  if (!replayStore || ![replayStore.claim, replayStore.complete, replayStore.release].every(port => typeof port === "function")) {
    throw new TypeError("Expected the durable replay store port (claim/complete/release)");
  }
  if (!Number.isInteger(windowSeconds) || windowSeconds < 1 || windowSeconds > 3600 ||
      !Number.isInteger(nonceTtlSeconds) || nonceTtlSeconds < windowSeconds) {
    throw new TypeError("Expected a positive timestamp window and nonce TTL at least as long");
  }
  const key = Buffer.from(secret);

  function signatureValid(material, timestamp, signature) {
    if (typeof timestamp !== "string" || !timestampPattern.test(timestamp) ||
        typeof signature !== "string" || !signaturePattern.test(signature)) return false;
    const now = Math.floor(clock().getTime() / 1000);
    if (!Number.isFinite(now) || Math.abs(now - Number(timestamp)) > windowSeconds) return false;
    const expected = createHmac("sha256", key).update(material + "\0" + timestamp).digest();
    return timingSafeEqual(expected, Buffer.from(signature, "hex"));
  }

  async function admit(context, requestSignal) {
    let lease;
    try {
      lease = await acquireLease(context, requestSignal);
    } catch {
      return { fault: true };
    }
    if (!lease || typeof lease !== "object") return { fault: false, lease: null };
    const signals = [requestSignal];
    if (lease.signal instanceof AbortSignal) signals.push(lease.signal);
    return { fault: false, lease, signal: AbortSignal.any(signals) };
  }

  async function releaseLease(lease) {
    if (typeof lease?.release === "function") {
      try { await lease.release(); } catch { /* lease release is best-effort cleanup */ }
    }
  }

  async function handleCommands(request) {
    const timestamp = request.headers.get("x-paige-work-timestamp");
    const signature = request.headers.get("x-paige-work-signature");
    const raw = await readRawBody(request.body);
    if (raw === null) return errorResponse(413, "work_payload_too_large");
    if (!raw || !signatureValid(`POST /commands\0${raw}`, timestamp, signature)) {
      return errorResponse(401, "work_unauthenticated");
    }
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return errorResponse(400, "work_bad_request"); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
        Object.keys(parsed).some(key => !["context", "action", "nonce"].includes(key))) {
      return errorResponse(400, "work_bad_request");
    }
    const context = checkedContext(parsed.context);
    const action = checkedAction(parsed.action);
    const nonce = parsed.nonce === undefined ? null : parsed.nonce;
    if (!context || !action || !(nonce === null || (typeof nonce === "string" && eventPattern.test(nonce))) ||
        (nonce === null && isMutating(action))) {
      return errorResponse(400, "work_bad_request");
    }
    if (request.signal.aborted) return errorResponse(404, "not_found");

    const admitted = await admit(context, request.signal);
    if (admitted.fault) return errorResponse(503, "work_unavailable");
    if (!admitted.lease) return errorResponse(404, "not_found");
    const { lease, signal } = admitted;

    const claimKey = { scope: context.scope, actorId: context.actorId, command: action.command, nonce };
    const claimWithTtl = { ...claimKey, ttlSeconds: nonceTtlSeconds };
    let claimed = false;
    try {
      if (nonce !== null) {
        let claim;
        try { claim = await replayStore.claim(claimWithTtl); } catch { return errorResponse(503, "work_unavailable"); }
        if (!claim || typeof claim !== "object") return errorResponse(503, "work_unavailable");
        if (claim.state === "completed") {
          const stored = sanitizedResult(claim);
          return stored && stored.body !== undefined
            ? Response.json(stored.body, { status: stored.status, headers: quietHeaders })
            : (stored ? new Response(null, { status: stored.status, headers: quietHeaders }) : errorResponse(503, "work_unavailable"));
        }
        if (claim.state !== "claimed") return errorResponse(409, "work_nonce_in_flight");
        claimed = true;
      }
      if (signal.aborted) {
        if (claimed) await replayStore.release(claimKey).catch(() => {});
        return errorResponse(404, "not_found");
      }
      let result;
      try {
        result = sanitizedResult(await dispatchWork({ context, lease, action, nonce, signal }));
      } catch {
        result = null;
      }
      if (!result) {
        if (claimed) await replayStore.release(claimKey).catch(() => {});
        return errorResponse(503, "work_unavailable");
      }
      if (claimed) {
        try {
          if (result.status >= 200 && result.status < 300) {
            await replayStore.complete(claimWithTtl, result.body !== undefined ? { status: result.status, body: result.body } : { status: result.status });
          } else {
            await replayStore.release(claimKey);
          }
        } catch {
          return errorResponse(503, "work_unavailable");
        }
      }
      return result.body !== undefined
        ? Response.json(result.body, { status: result.status, headers: quietHeaders })
        : new Response(null, { status: result.status, headers: quietHeaders });
    } finally {
      await releaseLease(lease);
    }
  }

  async function handleEvents(request) {
    const timestamp = request.headers.get("x-paige-work-timestamp");
    const signature = request.headers.get("x-paige-work-signature");
    const payloadHeader = request.headers.get("x-paige-work-payload");
    if (!payloadHeader || !payloadHeaderPattern.test(payloadHeader)) {
      return errorResponse(401, "work_unauthenticated");
    }
    let payloadText;
    try {
      payloadText = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(payloadHeader, "base64url"));
    } catch {
      return errorResponse(401, "work_unauthenticated");
    }
    if (!signatureValid(`GET /events\0${payloadText}`, timestamp, signature)) {
      return errorResponse(401, "work_unauthenticated");
    }
    let parsed;
    try { parsed = JSON.parse(payloadText); } catch { return errorResponse(400, "work_bad_request"); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
        Object.keys(parsed).some(key => key !== "context" && key !== "cursor")) {
      return errorResponse(400, "work_bad_request");
    }
    const context = checkedContext(parsed.context);
    if (!context) return errorResponse(400, "work_bad_request");
    const payloadCursor = parsed.cursor === undefined ? null : parsed.cursor;
    if (!(payloadCursor === null || (typeof payloadCursor === "string" && eventPattern.test(payloadCursor)))) {
      return errorResponse(400, "work_bad_request");
    }
    const headerCursor = request.headers.get("last-event-id");
    if (headerCursor !== null && !eventPattern.test(headerCursor)) return errorResponse(400, "work_bad_request");
    if (headerCursor !== null && headerCursor !== payloadCursor) return errorResponse(400, "work_bad_request");
    const cursor = headerCursor ?? payloadCursor;
    if (request.signal.aborted) return errorResponse(404, "not_found");

    // Consumer cancellation must also stop the upstream feed promptly;
    // the combined signal carries it into the original feed port.
    const stop = new AbortController();
    const onRequestAbort = () => stop.abort();
    request.signal.addEventListener("abort", onRequestAbort, { once: true });

    const admitted = await admit(context, AbortSignal.any([request.signal, stop.signal]));
    if (admitted.fault || !admitted.lease) {
      request.signal.removeEventListener("abort", onRequestAbort);
      return errorResponse(admitted.fault ? 503 : 404, admitted.fault ? "work_unavailable" : "not_found");
    }
    const { lease } = admitted;
    const signal = AbortSignal.any([request.signal, stop.signal,
      ...(lease.signal instanceof AbortSignal ? [lease.signal] : [])]);

    let events;
    try {
      events = await openWorkEvents({ context, lease, cursor, signal });
    } catch {
      request.signal.removeEventListener("abort", onRequestAbort);
      await releaseLease(lease);
      return errorResponse(503, "work_unavailable");
    }
    const iterable = events && typeof events === "object" &&
      (Symbol.asyncIterator in Object(events) || Symbol.iterator in Object(events)) ? events : null;
    if (!iterable) {
      request.signal.removeEventListener("abort", onRequestAbort);
      await releaseLease(lease);
      return errorResponse(503, "work_unavailable");
    }

    let released = false;
    const releaseOnce = async () => {
      if (released) return;
      released = true;
      request.signal.removeEventListener("abort", onRequestAbort);
      await releaseLease(lease);
    };
    const stream = new ReadableStream({
      async start(controller) {
        try {
          controller.enqueue(encoder.encode("event: ready\ndata: {}\n\n"));
          for await (const record of iterable) {
            if (signal.aborted) break;
            // Fail closed on any record the bounded SSE vocabulary rejects:
            // end the stream rather than emit a malformed event upstream.
            if (!record || typeof record !== "object" ||
                typeof record.id !== "string" || !eventPattern.test(record.id) ||
                typeof record.event !== "string" || !eventPattern.test(record.event)) break;
            const data = typeof record.data === "string" ? record.data : JSON.stringify(record.data);
            if (typeof data !== "string" || /[\r\n]/.test(data)) break;
            controller.enqueue(encoder.encode(`id: ${record.id}\nevent: ${record.event}\ndata: ${data}\n\n`));
          }
          controller.close();
        } catch {
          try { controller.close(); } catch { /* already closed/cancelled */ }
        } finally {
          await releaseOnce();
        }
      },
      async cancel() {
        stop.abort();
        await releaseOnce();
      },
    });
    return new Response(stream, {
      headers: { ...quietHeaders, "content-type": "text/event-stream; charset=utf-8" },
    });
  }

  return async function handleWorkHost(request) {
    let url;
    try {
      url = new URL(request.url);
    } catch {
      return errorResponse(404, "not_found");
    }
    if (url.search) return errorResponse(400, "work_bad_request");
    if (url.pathname === "/commands" && request.method === "POST") return handleCommands(request);
    if (url.pathname === "/events" && request.method === "GET") return handleEvents(request);
    return errorResponse(404, "not_found");
  };
}
