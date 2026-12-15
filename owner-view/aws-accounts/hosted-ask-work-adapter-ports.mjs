// Binds the EXACT recovered createAskWorkHost adapter (compiled byte-for-byte
// from sha256 73784c23... into hosted-ask-work-adapter.mjs) to original
// PAIGE records. This module supplies only the adapter's three ports:
//   sessionCurrent, readTurnLease, readRecordedWork
// It never implements the adapter's checks itself and never creates work.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const encoder = new TextEncoder();

function strictJsonValue(value, seen = new Set()) {
  if (value === null) return true;
  if (typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object") return false;
  if (seen.has(value)) return false;
  if (Object.hasOwn(value, "toJSON")) return false;
  const prototype = Object.getPrototypeOf(value);
  const isArray = Array.isArray(value);
  if (isArray) { if (prototype !== Array.prototype) return false; }
  else if (prototype !== Object.prototype && prototype !== null) return false;
  if (prototype && typeof prototype.toJSON === "function") return false;
  if (Object.getOwnPropertySymbols(value).length) return false;
  seen.add(value);
  try {
    const propertyNames = Object.getOwnPropertyNames(value);
    const readEnumerableData = (target, key) => {
      const descriptor = Object.getOwnPropertyDescriptor(target, key);
      if (!descriptor || descriptor.get || descriptor.set || !descriptor.enumerable) return false;
      return strictJsonValue(target[key], seen); // safe: no accessor can mutate on re-read
    };
    if (isArray) {
      const length = value.length;
      if (!Number.isSafeInteger(length) || length < 0 || length > 4_294_967_294) return false;
      for (let i = 0; i < length; i++) {
        if (!Object.hasOwn(value, i)) return false; // holes
        if (!readEnumerableData(value, String(i))) return false;
      }
      for (const key of propertyNames) {
        if (key === "length") continue;
        const numeric = Number(key);
        if (!/^(0|[1-9][0-9]*)$/.test(key) || !Number.isSafeInteger(numeric) ||
            numeric < 0 || numeric >= length || String(numeric) !== key) return false;
        // any extra own prop incl. non-enumerable is rejected
      }
      // Index keys already proven present; verify array length own data only.
      const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
      if (!lengthDescriptor || lengthDescriptor.get || lengthDescriptor.set) return false;
    } else {
      for (const key of propertyNames) if (!readEnumerableData(value, key)) return false;
    }
    return true;
  } finally {
    seen.delete(value);
  }
}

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
  if (!authorityMonitor || typeof authorityMonitor.isCurrent !== "function" ||
      typeof authorityMonitor.signalFor !== "function") throw new TypeError("Expected the current-authority monitor and revocation signal");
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

  async function restQuery(context, query, signal) {
    const token = await delegatedToken({ context, signal });
    if (typeof token !== "string" || !token) throw new Error("No delegated authority");
    let response;
    try {
      response = await fetchImpl(`${root}/${query}`, {
        headers: { apikey: token, authorization: `Bearer ${token}`, accept: "application/json" }, signal,
      });
    } catch { throw new Error("Original conversation lookup unavailable"); }
    if (!response || !response.ok) return null;
    let data;
    try { data = await response.json(); } catch { throw new Error("Invalid conversation lookup response"); }
    return Array.isArray(data) ? data : null;
  }

  async function resolveRecordedChatId(context, after, signal) {
    const ownedThread = (row, id) => !!row && row.id === id && row.caller_user_id === context.actorId &&
      row.audience === "workspace" && row.is_archived === false;
    if (after === null) {
      const rows = await restQuery(context,
        `paige_chat_threads?select=id,caller_user_id,audience,is_archived&caller_user_id=eq.${encodeURIComponent(context.actorId)}&audience=eq.workspace&is_archived=eq.false&order=last_message_at.desc.nullslast&limit=1`,
        signal);
      const id = rows?.[0]?.id;
      return typeof id === "string" && uuid.test(id) && ownedThread(rows[0], id) ? id : null;
    }
    const turns = await restQuery(context,
      `paige_chat_turns?select=id,thread_id&id=eq.${encodeURIComponent(after)}&limit=1`, signal);
    const turn = turns?.[0];
    if (!turn || turn.id !== after || typeof turn.thread_id !== "string" || !uuid.test(turn.thread_id)) return null;
    const threadId = turn.thread_id;
    const threads = await restQuery(context,
      `paige_chat_threads?select=id,caller_user_id,audience,is_archived&id=eq.${encodeURIComponent(threadId)}&caller_user_id=eq.${encodeURIComponent(context.actorId)}&audience=eq.workspace&is_archived=eq.false&limit=1`,
      signal);
    return ownedThread(threads?.[0], threadId) ? threadId : null;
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
      signal: authorityMonitor.signalFor(context),
    });
  }

  function frameStream(events, signal) {
    return new ReadableStream({
      start(controller) {
        try {
          for (const event of events) {
            if (!event || typeof event.id !== "string" || !uuid.test(event.id)) throw new Error("Invalid original event id");
            // Preserve original data verbatim, INCLUDING null; reject missing,
            // undefined, non-JSON and any raw CR/LF in the serialized frame.
            if (!Object.hasOwn(event, "data")) throw new Error("Missing original event data");
            if (!strictJsonValue(event.data)) throw new Error("Invalid original event data");
            let data;
            try { data = JSON.stringify(event.data); } catch { throw new Error("Invalid original event data"); }
            if (typeof data !== "string" || /[\r\n]/.test(data)) throw new Error("Invalid original event data");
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
    if (!selection || !(selection.chatId === null ||
        (typeof selection.chatId === "string" && uuid.test(selection.chatId)))) return null;
    if (selection.chatId !== null && selection.chatId !== undefined) {
      // exact matching against original work.chatId is enforced by the
      // recovered adapter; a string chatId here must select an original
      // conversation, not a synthetic one.
    }
    let chatId = selection.chatId;
    if (chatId === null) {
      try { chatId = await resolveRecordedChatId(context, selection.after ?? null, signal); }
      catch { return null; }
      if (!chatId) return null;
    }
    const result = await rpc("paige_hosted_work_recorded", {
      __context: context, ...scopeArgs(context), p_thread: chatId,
      p_actor: context.actorId, p_after: selection.after ?? null,
    }, signal);
    if (!result || result.outcome !== "recorded" || !result.work || !Array.isArray(result.events)) return null;
    const work = result.work;
    if (work.chatId !== chatId || work.actorId !== context.actorId ||
        !uuid.test(work.workId ?? "") || !Number.isSafeInteger(work.workVersion) ||
        !Number.isSafeInteger(work.workAttempt)) return null;
    const cursor = result.cursor && typeof result.cursor === "object" ? result.cursor : null;
    if (selection.after !== null && (!cursor || cursor.id !== selection.after || !cursor.work)) return null;
    return Object.freeze({
      work: Object.freeze({ ...work }),
      subscription: Object.freeze({
        work: Object.freeze({ ...work }),
        cursor: cursor ? Object.freeze({ ...cursor }) : null,
        signal: authorityMonitor.signalFor(context),
        events: frameStream(result.events, signal),
      }),
    });
  }

  return Object.freeze({ sessionCurrent, readTurnLease, readRecordedWork });
}
