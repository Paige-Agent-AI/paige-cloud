// Binds the EXACT recovered createAskWorkHost adapter (compiled byte-for-byte
// from sha256 73784c23... into hosted-ask-work-adapter.mjs) to original
// PAIGE records. This module supplies only the adapter's three ports:
//   sessionCurrent, readTurnLease, readRecordedWork
// It never implements the adapter's checks itself and never creates work.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const encoder = new TextEncoder();

export function createOriginalAskWorkPorts({
  supabaseEndpoint,
  delegatedToken,
  authorityMonitor,
  fetchImpl = fetch,
} = {}) {
  let base;
  try { base = new URL(supabaseEndpoint); } catch { throw new TypeError("Expected an exact HTTPS Supabase REST endpoint"); }
  if (base.protocol !== "https:" || base.pathname !== "/rest/v1" || base.search || base.hash) {
    throw new TypeError("Expected an exact HTTPS Supabase REST endpoint");
  }
  if (![delegatedToken, fetchImpl].every(fn => typeof fn === "function")) throw new TypeError("Expected delegation and fetch ports");
  if (!authorityMonitor || typeof authorityMonitor.isCurrent !== "function") throw new TypeError("Expected the current-authority monitor");
  const root = base.origin + base.pathname;

  async function rpc(name, body, signal) {
    const token = await delegatedToken({ context: body.__context, signal });
    if (typeof token !== "string" || !token) throw new Error("No delegated authority");
    const { __context: _ignored, ...args } = body;
    void _ignored;
    let response;
    try {
      response = await fetchImpl(`${root}/rpc/${name}`, {
        method: "POST",
        headers: { apikey: token, authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(args),
        signal,
      });
    } catch {
      throw new Error("Original Work authority unavailable");
    }
    if (!response || !response.ok) return null;
    let data;
    try { data = await response.json(); } catch { throw new Error("Invalid original Work authority response"); }
    return data && typeof data === "object" ? data : null;
  }

  function scopeArgs(context) {
    return {
      p_organization: context?.scope?.organization, p_project: context?.scope?.project,
      p_application: context?.scope?.application, p_environment: context?.scope?.environment,
    };
  }

  async function sessionCurrent(context, signal) {
    // Current Cloud authority is re-proved from the governed binding store
    // by the injected monitor on every adapter check.
    return authorityMonitor.isCurrent(context, signal);
  }

  async function readTurnLease(context, binding, signal) {
    if (!binding || !uuid.test(binding.workId ?? "")) return null;
    if (![binding.organization, binding.project, binding.application, binding.environment]
      .every(value => typeof value === "string" && value)) return null;
    const result = await rpc("paige_hosted_work_binding_by_work", {
      __context: context, ...scopeArgs(context), p_work: binding.workId, p_actor: context.actorId,
    }, signal);
    if (!result || result.outcome !== "bound" || !result.data || !Number.isInteger(result.expiresAt)) return null;
    const data = result.data;
    // Every field must equal the exact selection the adapter validated.
    for (const field of ["organization", "project", "application", "environment", "workId",
      "workVersion", "workAttempt", "turnId", "requestId", "contractRevision", "servingRelease",
      "model", "artifactDigest"]) {
      if (data[field] !== binding[field]) return null;
    }
    if (signal?.aborted || result.expiresAt <= Date.now() / 1000) return null;
    return Object.freeze({
      actorId: context.actorId,
      binding: Object.freeze({ ...binding }),
      // Original adapter checks expiresAt in MILLISECONDS; the SQL RPC
      // returns seconds. Convert and refuse a lease that has already ended.
      expiresAt: result.expiresAt * 1000,
      signal: authorityMonitor.signalFor ? authorityMonitor.signalFor(context) : new AbortController().signal,
    });
  }

  function frameStream(events, signal) {
    return new ReadableStream({
      start(controller) {
        try {
          for (const event of events) {
            if (!event || typeof event.id !== "string" || !uuid.test(event.id)) throw new Error("Invalid original event id");
            const data = JSON.stringify(event.data ?? {});
            if (/[\r\n]/.test(data)) throw new Error("Invalid original event data");
            controller.enqueue(encoder.encode(`id: ${event.id}\ndata: ${data}\n\n`));
          }
          controller.close();
        } catch (error) {
          controller.error(error);
        }
      },
      cancel() { /* adapter owns cancellation through its guard */ },
      pull() { if (signal?.aborted) { /* no further events */ } },
    });
  }

  async function readRecordedWork(context, selection, signal) {
    if (!selection || typeof selection.chatId !== "string" || !uuid.test(selection.chatId)) return null;
    const result = await rpc("paige_hosted_work_recorded", {
      __context: context, ...scopeArgs(context), p_thread: selection.chatId,
      p_actor: context.actorId, p_after: selection.after ?? null,
    }, signal);
    if (!result || result.outcome !== "recorded" || !result.work || !Array.isArray(result.events)) return null;
    const work = result.work;
    if (work.chatId !== selection.chatId || work.actorId !== context.actorId ||
        !uuid.test(work.workId ?? "") || !Number.isSafeInteger(work.workVersion) ||
        !Number.isSafeInteger(work.workAttempt)) return null;
    const cursor = result.cursor && typeof result.cursor === "object" ? result.cursor : null;
    if (selection.after !== null && (!cursor || cursor.id !== selection.after || !cursor.work)) return null;
    return Object.freeze({
      work: Object.freeze({ ...work }),
      subscription: Object.freeze({
        work: Object.freeze({ ...work }),
        cursor: cursor ? Object.freeze({ ...cursor }) : null,
        signal: authorityMonitor.signalFor ? authorityMonitor.signalFor(context) : new AbortController().signal,
        events: frameStream(result.events, signal),
      }),
    });
  }

  return Object.freeze({ sessionCurrent, readTurnLease, readRecordedWork });
}
