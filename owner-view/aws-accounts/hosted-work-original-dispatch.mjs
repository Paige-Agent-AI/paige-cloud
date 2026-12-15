import { createHash, randomUUID } from "node:crypto";

// Original command dispatch binding (ANT-176/183). This is NOT an inference
// engine: every command is forwarded to the ORIGINAL paige-ai-chat serve
// surface with a genuine, short-lived authenticated user credential obtained
// by the governed federation layer. Authority (thread ownership, tenant,
// interactive protocol) remains in the original handler; this module only
// maps the edge's bounded command vocabulary to the original control
// transport and sanctions the response envelope.
//
// Injected ports (all required, fail closed):
//   delegatedToken({context, signal}) -> short-lived original user JWT
//   resolveConversation({context, args, command, signal}) ->
//        {threadId, requestIntentId?, turnId?} | null
//     Must resolve IDs from ORIGINAL records under verified authority;
//     this module never invents a thread, turn or intent.
//   chatEndpoint: exact HTTPS original paige-ai-chat function URL
const tokenPattern = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function exactEndpoint(value) {
  let url;
  try { url = new URL(value); } catch { throw new TypeError("Expected an exact HTTPS original chat endpoint"); }
  if (url.protocol !== "https:" || url.origin !== value || url.search || url.hash || url.username || url.password) {
    throw new TypeError("Expected an exact HTTPS original chat endpoint");
  }
  return url.origin;
}

// A stable intent id for a mutating command's replay nonce: the edge's
// durable claim key already owns idempotency; the original receives a
// deterministic UUID so a transport retry presents the SAME intent.
function intentFromNonce(nonce, context) {
  const digest = createHash("sha256")
    .update([context.scope.organization, context.actorId, context.sessionId, nonce].join("\0"))
    .digest();
  const hex = digest.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const approvalTokenPattern = /^[0-9a-f]{16}(?::[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/;

function originalResumeBody(resolved, intentId) {
  const threadId = resolved.threadId;
  const resume = resolved.resume && typeof resolved.resume === "object" && !Array.isArray(resolved.resume)
    ? resolved.resume : null;
  if (!resume || !uuidPattern.test(threadId)) return null;
  const supersedesIntentId = uuidPattern.test(resume.supersedesIntentId ?? "") ? resume.supersedesIntentId : null;
  const interactive = { kind: "message", ...(supersedesIntentId ? { supersedesIntentId } : {}) };
  if (resume.kind === "answer") {
    if (!uuidPattern.test(resume.askId ?? "") || typeof resume.content !== "string" ||
        !resume.content.trim() || resume.content.length > 16_000) return null;
    return { threadId, requestIntentId: intentId, messages: [{ role: "user", content: resume.content }], interactive,
      resume: { kind: "answer", ask_id: resume.askId, ...(resume.skipped === true ? { skipped: true } : {}) } };
  }
  if (resume.kind === "approval") {
    if (!Array.isArray(resume.confirmations) || resume.confirmations.length < 1 || resume.confirmations.length > 16 ||
        !resume.confirmations.every(token => typeof token === "string" && approvalTokenPattern.test(token))) return null;
    return { threadId, requestIntentId: intentId, messages: [{ role: "user", content: "Approved — run it." }], interactive,
      approvedConfirmations: [...resume.confirmations] };
  }
  if (resume.kind === "research") {
    if (!uuidPattern.test(resume.workId ?? "")) return null;
    // Exact original research-work contract; NO mixed approvals / answer /
    // supersedes / research extras, NO replacement question, NO new intent reuse.
    return { threadId, requestIntentId: intentId,
      messages: [{ role: "user", content: "Resume original research" }], interactive: { kind: "message" },
      researchResume: { workId: resume.workId } };
  }
  return null;
}

function controlBody(command, resolved, args, intentId) {
  const threadId = resolved.threadId;
  if (!uuidPattern.test(threadId)) return null;
  if (command === "ask_status") {
    return {
      threadId, requestIntentId: intentId,
      messages: [{ role: "user", content: "Status" }],
      interactive: { kind: "status" },
    };
  }
  if (command === "ask_cancel") {
    return {
      threadId, requestIntentId: intentId,
      messages: [{ role: "user", content: "Stop" }],
      interactive: { kind: "stop", supersedesIntentId: intentId },
    };
  }
  if (command === "ask_send") {
    if (typeof args.message !== "string" || !args.message.trim() || args.message.length > 16_000) return null;
    // If original PAIGE asked a question, an ordinary hosted send supplies the
    // ANSWER; it is not silently reinterpreted as an unrelated new message.
    if (resolved.resume?.kind === "answer") return originalResumeBody(resolved, intentId);
    return {
      threadId, requestIntentId: intentId,
      messages: [{ role: "user", content: args.message }],
      interactive: { kind: "message" },
    };
  }
  if (command === "ask_resume") return originalResumeBody(resolved, intentId);
  return null;
}

export function createOriginalDispatchPorts({
  chatEndpoint,
  delegatedToken,
  resolveConversation,
  readIntentOutcome,
  fetchImpl = fetch,
} = {}) {
  const base = exactEndpoint(chatEndpoint);
  if (![delegatedToken, resolveConversation, fetchImpl].every(fn => typeof fn === "function")) {
    throw new TypeError("Expected the delegation, conversation and fetch ports");
  }
  if (readIntentOutcome !== undefined && typeof readIntentOutcome !== "function") {
    throw new TypeError("Expected the same-intent outcome port");
  }
  const supported = new Set(["ask_status", "ask_cancel", "ask_send", "ask_resume"]);

  // Streaming admission (ANT-176/182): the original emits its first frames
  // synchronously at stream start, so a short elapsed window is ample to see
  // refusal markers if present. Beyond that window the authoritative
  // same-intent outcome (the landed original turn) decides; with no proof
  // the outcome is explicit uncertain, never an assumed acceptance.
  const ADMISSION_WINDOW_MS = 150;
  // Bounded authoritative receipt wait: a 202 on send/resume requires proof
  // the original landed the exact claimed Work (same-intent turn) within
  // this budget. TransportEOF / HTTP 200 alone never prove acceptance.
  const RECEIPT_TIMEOUT_MS = 1500;
  const REFUSAL_RE = /client_scope\s*:\s*\{\s*["']status["']\s*:\s*["']refused["']|"state"\s*:\s*["']REFUSED["']/;

  async function boundedOutcome(promise, ms = RECEIPT_TIMEOUT_MS) {
    let timer = null;
    try {
      const winner = await Promise.race([
        Promise.resolve(promise).then((v) => ({ v }), () => ({ v: null })),
        new Promise((res) => { timer = setTimeout(() => res({ v: null }), Math.max(0, ms)); timer.unref?.(); }),
      ]);
      return winner.v === true;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function hasReceipt({ context, threadId, intentId, signal }) {
    if (typeof readIntentOutcome !== "function") return false;
    try {
      return await boundedOutcome(readIntentOutcome({ context, threadId, intentId, signal }));
    } catch {
      return false;
    }
  }

  async function admitStreaming(response, { context, threadId, intentId, signal }) {
    let reader = null;
    try { reader = response.body?.getReader ? response.body.getReader() : null; } catch { reader = null; }
    // One total admission deadline bounds prefix + outcome lookup together.
    const startedAt = Date.now();
    const totalDeadlineAt = startedAt + RECEIPT_TIMEOUT_MS;
    const deadlineAt = startedAt + ADMISSION_WINDOW_MS;
    const remaining = () => Math.max(0, deadlineAt - Date.now());

    const readPrefix = (async () => {
      if (!reader) return "inconclusive";
      const decoder = new TextDecoder();
      let prefix = "";
      try {
        for (let i = 0; i < 4 && prefix.length < 8192; i++) {
          const ms = remaining();
          if (ms <= 0) return "inconclusive";
          const part = await Promise.race([
            reader.read().then(
              (r) => ({ done: r.done, value: r.value }),
              () => ({ error: true }),
            ),
            new Promise((res) => { const t = setTimeout(() => res({ timeout: true }), ms); t.unref?.(); }),
          ]);
          if (part.timeout || part.error) return "inconclusive";
          if (part.done) return "complete";
          if (!part.value) return "inconclusive";
          prefix += decoder.decode(part.value, { stream: true });
          if (REFUSAL_RE.test(prefix)) return "refused";
        }
      } catch { return "inconclusive"; }
      return "inconclusive";
    })();

    const readOutcome = (async () => {
      if (typeof readIntentOutcome !== "function") return null;
      try {
        const accepted = await readIntentOutcome({ context, threadId, intentId, signal });
        return accepted === true;
      } catch { return null; }
    })();

    let result;
    try {
      // Prefix decides first within the bounded window: an immediate refusal
      // must never be outrun by a fast outcome read. The outcome read runs
      // concurrently from the start, so a sparse stream is admitted by the
      // authoritative same-intent outcome as soon as the window elapses.
      const pv = await readPrefix;
      if (pv === "refused") result = "refused";
      // A closed/complete stream is NOT acceptance: only the bounded
      // authoritative same-intent receipt proves the claimed Work landed.
      else result = (await boundedOutcome(readOutcome, totalDeadlineAt - Date.now())) ? "accepted" : "uncertain";
    } finally {
      try { reader?.releaseLock(); } catch { /* reader locked with a pending read */ }
      try { Promise.resolve(response.body?.cancel?.()).catch(() => {}); } catch { /* body already detached */ }
    }
    if (result === "uncertain") throw new Error("Original streaming admission uncertain");
    return result;
  }

  async function dispatchWork({ context, action, nonce, signal }) {
    if (!supported.has(action?.command) || !context || !tokenPattern.test(context.actorId ?? "")) {
      return { status: 400, body: { error: "work_bad_request" } };
    }
    const resolved = await resolveConversation({ context, args: action.args, command: action.command, signal });
    if (!resolved || !uuidPattern.test(resolved.threadId ?? "")) return { status: 404, body: { error: "not_found" } };
    if (action.command === "ask_resume") {
      if (resolved.resume?.kind === "answer-pending") return { status: 409, body: {
        error: "answer_required", askId: resolved.resume.askId ?? null,
      } };
      if (resolved.resume?.kind === "approval-pending") return { status: 409, body: {
        error: "answer_required", askId: resolved.resume.supersedesIntentId ?? null,
      } };
      if (resolved.resume?.kind === "none") return { status: 409, body: { error: "no_resumable_work" } };
    }
    const intentId = resolved.requestIntentId ?? (nonce ? intentFromNonce(nonce, context) : randomUUID());
    if (!uuidPattern.test(intentId)) return { status: 400, body: { error: "work_bad_request" } };
    const body = controlBody(action.command, resolved, action.args, intentId);
    if (!body) return { status: 400, body: { error: "work_bad_request" } };
    const token = await delegatedToken({ context, signal });
    if (typeof token !== "string" || !token) return { status: 503, body: { error: "work_unavailable" } };

    const control = action.command === "ask_status" ? "status"
      : action.command === "ask_cancel" ? "stop" : null;
    let response;
    try {
      response = await fetchImpl(`${base}/functions/v1/paige-ai-chat`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "authorization": `Bearer ${token}`,
          "apikey": token,
          ...(control ? { "x-paige-chat-control": control } : {}),
        },
        body: JSON.stringify(body),
        signal,
      });
    } catch {
      // Effect may have landed downstream; throw so the edge treats it as
      // UNCERTAIN and retains the replay claim.
      throw new Error("Original execution transport uncertain");
    }
    if (response.status >= 300 && response.status < 400) throw new Error("Original refused the redirect");
    if (response.status < 200 || response.status > 599) throw new Error("Invalid original status");

    // Streaming admission (SSE / NDJSON): delegate to admitStreaming which
    // races a bounded prefix read against the authoritative same-intent
    // outcome. Only genuine acceptance returns 202; refusal is surfaced as
    // original_refusal; inconclusive without proof is UNCERTAIN (claim retained).
    const isStreamingAcceptance = action.command === "ask_send" || action.command === "ask_resume";
    let contentType = "";
    try {
      contentType = typeof response.headers?.get === "function" ? (response.headers.get("content-type") ?? "") : "";
    } catch { contentType = ""; }
    if (isStreamingAcceptance && /text\/event-stream|application\/x-ndjson/i.test(contentType)) {
      if (response.status < 200 || response.status >= 300) {
        return { status: response.status, body: { error: "original_refusal" } };
      }
      let admission;
      try {
        admission = await admitStreaming(response, { context, threadId: resolved.threadId, intentId, signal });
      } catch (err) {
        // admitStreaming throws on uncertain -> retain claim, 503
        throw err;
      }
      if (admission === "accepted") {
        return { status: 202, body: { turnId: intentId, turn_id: intentId, chat_id: resolved.threadId } };
      }
      // admission === "refused": definitive original refusal. Surface as a
      // failed command (non-2xx) so the browser adapter rejects it instead
      // of resolving it as AskTurnStarted; no acceptance is claimed.
      return { status: 502, body: { error: "original_refusal" } };
    }

    const text = await response.text().catch(() => null);
    if (text === null) throw new Error("Original response lost after dispatch");
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { /* streaming message reply: acceptance only */ }

    if (action.command === "ask_cancel") {
      if (response.status === 200 || (parsed && parsed.code === "INTERACTIVE_STOPPED")) {
        return { status: 202, body: { turnId: resolved.turnId ?? intentId } };
      }
      return { status: response.status, body: parsed ?? { error: "original_refusal" } };
    }
    if (action.command === "ask_status") {
      if (response.status !== 200 || !parsed || typeof parsed !== "object") {
        return { status: response.status, body: parsed ?? { error: "original_refusal" } };
      }
      return { status: 200, body: parsed };
    }
    // ask_send / ask_resume: HTTP 2xx alone never proves acceptance — an
    // HTTP 200 error body or an empty/closed reply can arrive with nothing
    // landed. Require the bounded authoritative receipt for the exact
    // claimed Work (landed same-intent turn) before returning 202. An
    // explicit original_refusal stays a definitive failed command; any
    // other outcome without receipt is UNCERTAIN (claim retained; the
    // recorded outcome is recoverable on the original Work by nonce).
    if (response.status >= 200 && response.status < 300) {
      if (parsed && typeof parsed === "object" && parsed.error === "original_refusal") {
        return { status: 502, body: { error: "original_refusal" } };
      }
      const receipt = await hasReceipt({ context, threadId: resolved.threadId, intentId, signal });
      if (!receipt) throw new Error("Original acceptance receipt missing (uncertain)");
      return { status: 202, body: { turnId: parsed?.turnId ?? intentId, turn_id: parsed?.turnId ?? intentId, chat_id: resolved.threadId } };
    }
    return { status: response.status, body: parsed ?? { error: "original_refusal" } };
  }

  return Object.freeze({ dispatchWork });
}
