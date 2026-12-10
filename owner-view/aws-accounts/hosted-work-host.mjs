import { createHash, createHmac, timingSafeEqual } from "node:crypto";

// Original Work host — HTTP edge (bounded source-first reconstruction).
//
// Reconstruction scope (owner authorization 2026-12-09, recorded on
// ANT-176/178/186): the recovered ask-work-host.ts adapter (sha256
// 73784c23…) supplies the original recorded-work adapter beneath the
// injected ports; this module reconstructs only the signed HTTP boundary
// around those ports. It is glue, not an engine: it dispatches no work,
// persists no conversations, opens no inference, and derives no authority
// itself.
// Production composition binds the injected ports to the original
// canonical implementations: lease authority over the original session/
// Trust records, chat/turn persistence, dispatch to the original
// paige-ai-chat execution surface (which owns Harness + Model Fabric
// internally), and the recorded-event feed. No separate Model Fabric or
// inference call is exposed at this edge. When the custody successor is
// recovered, this edge must be diffed against it and any divergence
// reconciled in favour of the original.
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
//      durable store before dispatch. The claim is bound to scope, actor,
//      session, command and a SHA-256 hash of the canonical action, so
//      nonce reuse with different args (or another session) conflicts
//      (409 work_nonce_conflict) instead of silently replaying. A
//      completed 2xx claim replays its stored result (idempotent retry);
//      a same-payload in-flight claim answers 409 work_nonce_in_flight;
//      a definitive non-2xx result returned by dispatchWork releases the
//      claim so the caller may retry, and a corrupt non-2xx completed
//      entry is never replayed. Uncertain outcomes are distinct: if
//      dispatchWork throws or returns an invalid result, the effect may
//      already have happened downstream, so the claim is RETAINED
//      (never released) and the caller gets 503 work_outcome_uncertain
//      — a failed response can never license a duplicate effect. On a
//      same-payload retry against a retained in-flight claim, the
//      optional recoverOutcome port (when composed) resolves the
//      original recorded outcome by (nonce, payloadHash) without
//      re-dispatching; dispatchWork implementations MUST persist that
//      idempotency key atomically with the effect in the original store
//      as the durable backstop beyond claim TTL. A corrupt non-2xx
//      completed entry is never replayed
//      (503, claim released). If recording a successful dispatch's result
//      faults, completion is retried internally and the successful result
//      is still returned to the caller — a succeeded dispatch is never
//      reported as failed, and its claim is never released (a retry then
//      sees in-flight until TTL; the original result is recoverable via
//      the receipts/status ports). GET /events carries no nonce: the
//      short window, per-connect lease recheck, and signature binding of
//      context+cursor bound replay. nonceTtlSeconds must be >=
//      windowSeconds (and <= 86400) so no claim can expire while a
//      captured assertion is still valid.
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
//     MUST persist (nonce, payloadHash-of-action) atomically with any
//     effect in the original store, and be safe to re-invoke with the
//     same key (returning the original outcome). A throw or invalid
//     return is treated by this edge as UNCERTAIN (claim retained).
//   recoverOutcome({context, lease, action, nonce, payloadHash, signal}) [optional]
//     -> {status, body} recorded 2xx outcome for this idempotency key,
//        or null when none is recorded. Consulted only on same-payload
//        in-flight retries; a hit completes the claim and returns the
//        recorded outcome without re-dispatching.
//   openWorkEvents({context, lease, cursor, signal}) -> AsyncIterable<{id,event,data}>
//     Must resolve only after subscriptions are installed and must stop
//     when signal aborts.
//   replayStore.claim({scope, actorId, sessionId, command, nonce, payloadHash, ttlSeconds})
//     -> {state:"claimed"} | {state:"in_flight", payloadHash}
//      | {state:"conflict"} | {state:"completed", status, body, payloadHash}
//     The store keys/compared on every bound field above; a hash mismatch
//     on an existing entry is "conflict", never a replay.
//   replayStore.complete({scope, actorId, sessionId, command, nonce, payloadHash, ttlSeconds}, {status, body})
//   replayStore.release({scope, actorId, sessionId, command, nonce, payloadHash})
//     Deletes a claimed entry for this payload; a completed entry whose
//     stored payloadHash differs is corrupt and may be cleared, while a
//     matching completed entry is a receipt and is never released.
//     Production must back this with the original durable Work store; an
//     in-memory store is qualification-only and must never be composed
//     into a serving deployment.

const eventPattern = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/;
const approvalTokenPattern = /^[0-9a-f]{16}(?::[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/;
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
  ask_resume: ["chatId", "confirmations"],
  ask_cancel: ["turnId"],
});
const scopeFields = ["organization", "project", "application", "environment"];
const neverSignal = new AbortController().signal;

function isAbortSignal(value) {
  if (!value || typeof value !== "object") return false;
  try {
    return typeof value.aborted === "boolean" &&
      typeof value.addEventListener === "function" && typeof value.removeEventListener === "function";
  } catch {
    return false;
  }
}

function requestSignalOf(request) {
  return isAbortSignal(request?.signal) ? request.signal : neverSignal;
}

// AbortSignal.any brand-checks its inputs and THROWS on duck-typed
// (cross-realm or hand-rolled) signals, so combination is done manually
// through one real AbortController mirroring every input's aborted state
// and abort event. dispose() detaches all listeners.
function combineSignals(inputs) {
  const controller = new AbortController();
  const detach = [];
  const mirror = () => { if (!controller.signal.aborted) controller.abort(); };
  for (const input of inputs) {
    if (!isAbortSignal(input)) continue;
    if (input.aborted) { mirror(); continue; }
    try {
      input.addEventListener("abort", mirror, { once: true });
      detach.push(() => { try { input.removeEventListener("abort", mirror); } catch { /* already detached */ } });
    } catch { /* a signal refusing listeners cannot be mirrored; aborted state already checked */ }
  }
  return {
    signal: controller.signal,
    dispose: () => { for (const fn of detach) fn(); detach.length = 0; },
  };
}

function actionPayloadHash(action) {
  return createHash("sha256").update(JSON.stringify(action)).digest("hex");
}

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
  // Canonical field order (declared schema order) so the payload hash in
  // the replay claim is independent of the caller's JSON key order.
  const canonicalArgs = commands[command].filter(key => Object.hasOwn(args, key)).map(key => [key, args[key]]);
  return Object.freeze({ command, args: Object.freeze(Object.fromEntries(canonicalArgs)) });
}

function isMutating({ command, args }) {
  return !(["ask_status", "ask_receipts", "chat_list"].includes(command) ||
    (command === "chat_select" && !Object.hasOwn(args, "id")));
}

// Tagged outcomes: oversize (413) is distinct from unreadable/invalid
// UTF-8 (400); neither leaks into the other.
async function readRawBody(body) {
  if (!body) return { text: "" };
  const reader = body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > requestLimit) return { tooLarge: true };
      chunks.push(part.value);
    }
  } catch {
    return { invalid: true };
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const all = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) { all.set(chunk, offset); offset += chunk.byteLength; }
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(all) };
  } catch {
    return { invalid: true };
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
  recoverOutcome = null,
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
  if (typeof clock !== "function") {
    throw new TypeError("Expected a clock function");
  }
  if (recoverOutcome !== null && typeof recoverOutcome !== "function") {
    throw new TypeError("Expected recoverOutcome to be a function when provided");
  }
  if (!Number.isInteger(windowSeconds) || windowSeconds < 1 || windowSeconds > 3600 ||
      !Number.isInteger(nonceTtlSeconds) || nonceTtlSeconds < windowSeconds || nonceTtlSeconds > 86400) {
    throw new TypeError("Expected a positive timestamp window and nonce TTL at least as long (max 86400s)");
  }
  const key = Buffer.from(secret);

  function signatureValid(material, timestamp, signature) {
    if (typeof timestamp !== "string" || !timestampPattern.test(timestamp) ||
        typeof signature !== "string" || !signaturePattern.test(signature)) return false;
    let now;
    try {
      now = Math.floor(clock().getTime() / 1000);
    } catch {
      return false;
    }
    if (!Number.isFinite(now) || Math.abs(now - Number(timestamp)) > windowSeconds) return false;
    const expected = createHmac("sha256", key).update(material + "\0" + timestamp).digest();
    return timingSafeEqual(expected, Buffer.from(signature, "hex"));
  }

  async function admit(context, requestSignal) {
    let lease;
    try {
      lease = await acquireLease(context, requestSignal);
    } catch {
      return { fault: true, lease: null, signal: requestSignal, dispose: () => {} };
    }
    if (!lease || typeof lease !== "object") {
      return { fault: false, lease: null, signal: requestSignal, dispose: () => {} };
    }
    const combined = combineSignals([requestSignal, lease.signal]);
    return { fault: false, lease, signal: combined.signal, dispose: combined.dispose };
  }

  async function releaseLease(lease) {
    if (typeof lease?.release === "function") {
      try { await lease.release(); } catch { /* lease release is best-effort cleanup */ }
    }
  }

  async function handleCommands(request) {
    const requestSignal = requestSignalOf(request);
    const timestamp = request.headers.get("x-paige-work-timestamp");
    const signature = request.headers.get("x-paige-work-signature");
    const rawResult = await readRawBody(request.body);
    if (rawResult.tooLarge) return errorResponse(413, "work_payload_too_large");
    if (rawResult.invalid) return errorResponse(400, "work_bad_request");
    const raw = rawResult.text;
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
    if (requestSignal.aborted) return errorResponse(404, "not_found");

    const admitted = await admit(context, requestSignal);
    if (admitted.fault) { admitted.dispose(); return errorResponse(503, "work_unavailable"); }
    if (!admitted.lease) { admitted.dispose(); return errorResponse(404, "not_found"); }
    const { lease, signal } = admitted;

    const payloadHash = actionPayloadHash(action);
    const claimKey = {
      scope: context.scope, actorId: context.actorId, sessionId: context.sessionId,
      command: action.command, nonce, payloadHash,
    };
    const claimWithTtl = { ...claimKey, ttlSeconds: nonceTtlSeconds };
    // Releasing after a failed dispatch must never mask the result the
    // caller is owed; release faults here are best-effort cleanup only.
    const releaseClaim = async () => {
      if (!nonce) return;
      try { await replayStore.release(claimKey); } catch { /* best-effort */ }
    };
    let claimed = false;
    try {
      if (nonce !== null) {
        let claim;
        try { claim = await replayStore.claim(claimWithTtl); } catch { return errorResponse(503, "work_unavailable"); }
        if (!claim || typeof claim !== "object") return errorResponse(503, "work_unavailable");
        if (claim.state === "completed") {
          // Only a same-payload 2xx completion may replay. A corrupt or
          // non-2xx completed entry is a store-contract violation: release
          // it so a retry can proceed fresh, answer sanitized 503, and
          // never forward the stored error verbatim.
          const stored = sanitizedResult(claim);
          if (!stored || stored.status < 200 || stored.status >= 300 || claim.payloadHash !== payloadHash) {
            await releaseClaim();
            return errorResponse(503, "work_unavailable");
          }
          return stored.body !== undefined
            ? Response.json(stored.body, { status: stored.status, headers: quietHeaders })
            : new Response(null, { status: stored.status, headers: quietHeaders });
        }
        if (claim.state === "conflict") return errorResponse(409, "work_nonce_conflict");
        if (claim.state === "in_flight") {
          // A legacy/foreign in-flight entry without a payload hash cannot
          // prove payload identity: conflict, and recoverOutcome (keyed by
          // the hash it cannot check) is never consulted.
          if (!claim.payloadHash || claim.payloadHash !== payloadHash) {
            return errorResponse(409, "work_nonce_conflict");
          }
          // Same-payload retry against a retained claim: resolve the
          // original recorded outcome instead of re-dispatching. A
          // failed response must never license a duplicate effect.
          if (recoverOutcome) {
            let recovered;
            try {
              recovered = sanitizedResult(await recoverOutcome({
                context, lease, action, nonce, payloadHash, signal,
              }));
            } catch {
              return errorResponse(503, "work_unavailable");
            }
            if (recovered && recovered.status >= 200 && recovered.status < 300) {
              const completion = recovered.body !== undefined
                ? { status: recovered.status, body: recovered.body }
                : { status: recovered.status };
              for (let attempt = 0; attempt < 3; attempt++) {
                try { await replayStore.complete(claimWithTtl, completion); break; } catch { /* absorb: outcome already recorded downstream */ }
              }
              return recovered.body !== undefined
                ? Response.json(recovered.body, { status: recovered.status, headers: quietHeaders })
                : new Response(null, { status: recovered.status, headers: quietHeaders });
            }
            if (recovered) return errorResponse(503, "work_unavailable");
          }
          return errorResponse(409, "work_nonce_in_flight");
        }
        if (claim.state !== "claimed") return errorResponse(503, "work_unavailable");
        claimed = true;
      }
      if (signal.aborted) {
        if (claimed) await releaseClaim();
        return errorResponse(404, "not_found");
      }
      let result;
      try {
        result = sanitizedResult(await dispatchWork({ context, lease, action, nonce, signal }));
      } catch {
        result = null;
      }
      if (!result) {
        // UNCERTAIN: the port threw or returned an invalid result, so its
        // effect may already have happened downstream. Retain the claim
        // (never release): a same-payload retry resolves via
        // recoverOutcome or 409s in-flight — it must never re-dispatch.
        // (Nonce-less reads have no effect to duplicate: plain 503.)
        return errorResponse(503, claimed ? "work_outcome_uncertain" : "work_unavailable");
      }
      if (claimed) {
        if (result.status >= 200 && result.status < 300) {
          // The side effect has happened: completion faults are retried,
          // then absorbed. Never report a succeeded dispatch as failed,
          // and never release its claim (that would license a duplicate).
          const completion = result.body !== undefined ? { status: result.status, body: result.body } : { status: result.status };
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              await replayStore.complete(claimWithTtl, completion);
              break;
            } catch { /* retry the record; the dispatch result still stands */ }
          }
        } else {
          await releaseClaim();
        }
      }
      return result.body !== undefined
        ? Response.json(result.body, { status: result.status, headers: quietHeaders })
        : new Response(null, { status: result.status, headers: quietHeaders });
    } finally {
      await releaseLease(lease);
      admitted.dispose();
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
    const requestSignal = requestSignalOf(request);
    if (requestSignal.aborted) return errorResponse(404, "not_found");

    // Consumer cancellation must also stop the upstream feed promptly;
    // the combined signal carries it into the original feed port. All
    // combinations go through combineSignals (duck-safe, disposable).
    const stop = new AbortController();
    const onRequestAbort = () => stop.abort();
    try { requestSignal.addEventListener("abort", onRequestAbort, { once: true }); } catch { /* combined mirror below still tracks aborted state */ }
    const detachRequestAbort = () => { try { requestSignal.removeEventListener("abort", onRequestAbort); } catch { /* already detached */ } };

    const stopCombined = combineSignals([requestSignal, stop.signal]);
    const admitted = await admit(context, stopCombined.signal);
    if (admitted.fault || !admitted.lease) {
      admitted.dispose();
      stopCombined.dispose();
      detachRequestAbort();
      return errorResponse(admitted.fault ? 503 : 404, admitted.fault ? "work_unavailable" : "not_found");
    }
    const { lease } = admitted;
    const feedCombined = combineSignals([requestSignal, stop.signal, lease.signal]);
    const signal = feedCombined.signal;
    admitted.dispose();

    let events;
    try {
      events = await openWorkEvents({ context, lease, cursor, signal });
    } catch {
      feedCombined.dispose();
      stopCombined.dispose();
      detachRequestAbort();
      await releaseLease(lease);
      return errorResponse(503, "work_unavailable");
    }
    let iterator = null;
    try {
      iterator = events && typeof events === "object" &&
        (Symbol.asyncIterator in Object(events) || Symbol.iterator in Object(events))
        ? (typeof events[Symbol.asyncIterator] === "function"
            ? events[Symbol.asyncIterator]()
            : events[Symbol.iterator]())
        : null;
      if (!iterator || typeof iterator.next !== "function") iterator = null;
    } catch {
      iterator = null;
    }
    if (!iterator) {
      feedCombined.dispose();
      stopCombined.dispose();
      detachRequestAbort();
      await releaseLease(lease);
      return errorResponse(503, "work_unavailable");
    }

    let released = false;
    const releaseOnce = async () => {
      if (released) return;
      released = true;
      detachRequestAbort();
      feedCombined.dispose();
      stopCombined.dispose();
      await releaseLease(lease);
    };
    let readySent = false;
    let finished = false;
    // Every termination path funnels through stopIteratorOnce()+releaseOnce
    // in that order: the upstream iterator is stopped exactly once (its
    // return() awaited) BEFORE the lease is released, including feed-throw,
    // null-result and serialization-failure paths. Pulls/cancels racing an
    // in-flight next() share the same single stop promise.
    let stopPromise = null;
    const stopIteratorOnce = () => {
      if (!stopPromise) {
        stopPromise = (async () => {
          try { await iterator.return?.(); } catch { /* iterator fault on stop only ends the feed */ }
        })();
      }
      return stopPromise;
    };
    const finishStream = async (controller) => {
      finished = true;
      await stopIteratorOnce();
      if (controller) { try { controller.close(); } catch { /* already closed/cancelled */ } }
      await releaseOnce();
    };
    // Pull-based: records are produced only as the consumer demands them,
    // so a slow consumer or large replay burst cannot accumulate unbounded
    // ahead of demand. The lease is released only after the upstream
    // iterator has stopped (done, invalid record, abort, or cancel).
    const stream = new ReadableStream({
      async pull(controller) {
        if (finished) return;
        try {
          if (!readySent) {
            // No ready frame after withdrawal: an aborted lease ends the
            // stream before anything is emitted.
            if (signal.aborted) { await finishStream(controller); return; }
            readySent = true;
            controller.enqueue(encoder.encode("event: ready\ndata: {}\n\n"));
            return;
          }
          if (signal.aborted) { await finishStream(controller); return; }
          const next = await iterator.next();
          if (finished) return; // cancelled while next() was pending; cancel() owns stop+release
          if (!next || next.done || signal.aborted) { await finishStream(controller); return; }
          const record = next.value;
          const data = record && typeof record === "object" && typeof record.data !== "string"
            ? JSON.stringify(record.data) : record?.data;
          // Fail closed on any record the bounded SSE vocabulary rejects:
          // end the stream rather than emit a malformed event upstream.
          if (!record || typeof record !== "object" ||
              typeof record.id !== "string" || !eventPattern.test(record.id) ||
              typeof record.event !== "string" || !eventPattern.test(record.event) ||
              typeof data !== "string" || /[\r\n]/.test(data)) {
            await finishStream(controller);
            return;
          }
          controller.enqueue(encoder.encode(`id: ${record.id}\nevent: ${record.event}\ndata: ${data}\n\n`));
        } catch {
          await finishStream(controller);
        }
      },
      async cancel() {
        stop.abort();
        finished = true;
        await stopIteratorOnce();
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
