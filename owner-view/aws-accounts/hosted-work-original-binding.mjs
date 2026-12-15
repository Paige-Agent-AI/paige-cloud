// Binding of the qualified hosted Work edge's durable ports to the original
// PAIGE durable Work store (ANT-176/178/186). This module is glue only: it
// calls the original RPCs in Paige-Local-Dev and converts their outcomes to
// the host port vocabulary. It dispatches no work and opens no inference.
//
// Migration 20271133000031_paige_work_replay_claims.sql supplies:
//   paige_work_replay_claim(...), paige_work_replay_complete(...),
//   paige_work_replay_release(...), paige_work_replay_read(...)
// all SECURITY DEFINER, service_role-only. The read RPC resolves an
// uncertain dispatch outcome by exact (key, payloadHash) without mutating
// anything — the durable backstop behind recoverOutcome.
//
// The event adapter converts the recovered createAskWorkHost adapter's
// byte stream (already-SSE frames, read-only reopen) into the {id,event,data}
// records the edge's G6 vocabulary requires. Failure to parse a frame fails
// closed: the caller must end the stream rather than emit a malformed event.

const tokenPattern = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/;

function requireKey(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new TypeError("Expected a service-role key for the original Work store");
  }
}

function requireRpcEndpoint(value) {
  let url;
  try { url = new URL(value); } catch { throw new TypeError("Expected an exact HTTPS Supabase REST endpoint"); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new TypeError("Expected an exact HTTPS Supabase REST endpoint");
  }
  if (!/^\/rest\/v1$/.test(url.pathname)) {
    throw new TypeError("Expected a /rest/v1 Supabase REST endpoint");
  }
  return url.origin + url.pathname;
}

function keyArgs(input) {
  const { scope, actorId, sessionId, command, nonce, payloadHash } = input;
  if (!scope || typeof scope !== "object" ||
      ![scope.organization, scope.project, scope.application, scope.environment,
        actorId, sessionId, command, nonce].every(value => typeof value === "string" && tokenPattern.test(value)) ||
      typeof payloadHash !== "string" || !/^[0-9a-f]{64}$/.test(payloadHash)) {
    throw new TypeError("Invalid replay claim input");
  }
  return {
    p_organization: scope.organization,
    p_project: scope.project,
    p_application: scope.application,
    p_environment: scope.environment,
    p_actor_id: actorId,
    p_session_id: sessionId,
    p_command: command,
    p_nonce: nonce,
    p_payload_hash: payloadHash,
  };
}

function claimArgs(input) {
  const { ttlSeconds } = input;
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 86400) {
    throw new TypeError("Invalid replay claim TTL");
  }
  return { ...keyArgs(input), p_ttl_seconds: ttlSeconds };
}

export function createOriginalReplayPorts({
  endpoint,
  serviceRoleKey,
  fetchImpl = fetch,
} = {}) {
  const base = requireRpcEndpoint(endpoint);
  requireKey(serviceRoleKey);
  if (typeof fetchImpl !== "function") throw new TypeError("Expected a fetch implementation");

  async function rpc(name, body) {
    let response;
    try {
      response = await fetchImpl(`${base}/rpc/${name}`, {
        method: "POST",
        headers: {
          "apikey": serviceRoleKey,
          "authorization": `Bearer ${serviceRoleKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
    } catch {
      throw new Error("Original Work store unavailable");
    }
    if (!response || !response.ok) throw new Error("Original Work store refused the operation");
    let data;
    try { data = await response.json(); } catch { throw new Error("Original Work store returned an invalid outcome"); }
    if (!data || typeof data !== "object") throw new Error("Original Work store returned an invalid outcome");
    return data;
  }

  const replayStore = {
    async claim(input) {
      const args = { ...claimArgs(input), p_ttl_seconds: input.ttlSeconds };
      const result = await rpc("paige_work_replay_claim", args);
      switch (result.outcome) {
        case "claimed": return { state: "claimed" };
        case "in_flight":
          return typeof result.payload_hash === "string" && /^[0-9a-f]{64}$/.test(result.payload_hash)
            ? { state: "in_flight", payloadHash: result.payload_hash }
            : { state: "conflict" };
        case "conflict": return { state: "conflict" };
        case "replay": {
          const stored = result.result;
          if (!stored || !Number.isInteger(stored.status) || stored.status < 200 || stored.status >= 300) {
            throw new Error("Original Work store returned a corrupt completion");
          }
          return {
            state: "completed",
            status: stored.status,
            ...(Object.hasOwn(stored, "body") ? { body: stored.body } : {}),
            payloadHash: typeof result.payload_hash === "string" ? result.payload_hash : input.payloadHash,
          };
        }
        default: throw new Error("Original Work store returned an unknown claim outcome");
      }
    },
    async complete(input, result) {
      if (!result || !Number.isInteger(result.status) || result.status < 200 || result.status >= 300) {
        throw new TypeError("Only a sanitized 2xx completion may be recorded");
      }
      const args = { ...claimArgs(input), p_result: result };
      await rpc("paige_work_replay_complete", args);
    },
    async release(input) {
      // The edge calls release with the base claim key (no TTL).
      await rpc("paige_work_replay_release", keyArgs(input));
    },
  };

  async function recoverOutcome(input) {
    // The edge calls recoverOutcome with the key + action only (no TTL).
    const result = await rpc("paige_work_replay_read", keyArgs(input));
    if (result.outcome === "absent") return null;
    if (result.outcome !== "replay" || !result.result ||
        !Number.isInteger(result.result.status) || result.result.status < 200 || result.result.status >= 300) {
      throw new Error("Original Work store returned an invalid recorded outcome");
    }
    return {
      status: result.result.status,
      ...(Object.hasOwn(result.result, "body") ? { body: result.result.body } : {}),
    };
  }

  return Object.freeze({ replayStore, recoverOutcome });
}

// Resolve a verified (issuer, subject) + Cloud actor to an original
// principal via the original governed binding store. This is the injected
// resolveBinding port of createCognitoFederation; email is never consulted.
export function createOriginalBindingResolver({
  endpoint,
  serviceRoleKey,
  fetchImpl = fetch,
} = {}) {
  const base = requireRpcEndpoint(endpoint);
  requireKey(serviceRoleKey);
  if (typeof fetchImpl !== "function") throw new TypeError("Expected a fetch implementation");

  return async function resolveOriginalBinding({ issuer, subject, actorId, scope }) {
    if (typeof issuer !== "string" || !issuer.startsWith("https://cognito-idp.") ||
        typeof subject !== "string" || !/^[0-9a-f-]{36}$/i.test(subject) ||
        typeof actorId !== "string" || !tokenPattern.test(actorId) ||
        !scope || ![scope.organization, scope.project, scope.application, scope.environment]
          .every(value => typeof value === "string" && tokenPattern.test(value))) return null;
    let response;
    try {
      response = await fetchImpl(`${base}/rpc/paige_hosted_identity_resolve`, {
        method: "POST",
        headers: {
          "apikey": serviceRoleKey,
          "authorization": `Bearer ${serviceRoleKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          p_issuer: issuer, p_subject: subject, p_cloud_actor_id: actorId,
          p_organization: scope.organization, p_project: scope.project,
          p_application: scope.application, p_environment: scope.environment,
        }),
      });
    } catch {
      return null;
    }
    if (!response || !response.ok) return null;
    let data;
    try { data = await response.json(); } catch { return null; }
    if (!data || data.outcome !== "bound" ||
        typeof data.userId !== "string" || !/^[0-9a-f-]{36}$/i.test(data.userId) ||
        typeof data.tenantId !== "string" || !/^[0-9a-f-]{36}$/i.test(data.tenantId) ||
        data.application !== scope.application ||
        data.organization !== scope.organization || data.project !== scope.project ||
        data.environment !== scope.environment) return null;
    return { userId: data.userId, tenantId: data.tenantId, application: data.application };
  };
}

// Convert a recovered adapter ReadableStream<Uint8Array> of SSE frames into
// the edge's record iterable. Pull-based: no frame is read ahead of demand.
// eventOf(payload) must return a bounded token naming the original event
// (e.g. the original turn role or terminal state) or null to skip an event.
export function createAdapterRecords({
  bytes,
  signal,
  eventOf = payload => (payload && typeof payload.event === "string" && tokenPattern.test(payload.event) ? payload.event : null),
} = {}) {
  if (!(bytes instanceof ReadableStream)) throw new TypeError("Expected the original adapter byte stream");
  if (typeof eventOf !== "function") throw new TypeError("Expected an original event-name mapping");

  return (async function* records() {
    const reader = bytes.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let buffer = "";
    try {
      while (true) {
        if (signal?.aborted) break;
        const part = await reader.read();
        if (part.done) break;
        buffer += decoder.decode(part.value, { stream: true });
        let boundary;
        while ((boundary = buffer.indexOf("\n\n")) >= 0) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          let id = null;
          let dataText = null;
          for (const line of frame.split("\n")) {
            if (line.startsWith("id:")) {
              const value = line.slice(3).trim();
              if (!tokenPattern.test(value)) throw new Error("Invalid original event id");
              id = value;
            } else if (line.startsWith("data:")) {
              const value = line.slice(5).trimStart();
              if (value.includes("\n") || /\r/.test(value)) throw new Error("Invalid original event data");
              dataText = value;
            } else if (line.startsWith("event:")) {
              // The recovered adapter emits id/data frames; an explicit
              // event line, when present, is authoritative.
              const event = line.slice(6).trim();
              if (!tokenPattern.test(event)) throw new Error("Invalid original event name");
              dataText ??= JSON.stringify({ event });
            } else if (line) {
              throw new Error("Unrecognized original event frame");
            }
          }
          if (!id || dataText === null) throw new Error("Incomplete original event frame");
          let payload;
          try { payload = JSON.parse(dataText); } catch { throw new Error("Invalid original event payload"); }
          const event = eventOf(payload);
          if (event === null) continue;
          if (typeof event !== "string" || !tokenPattern.test(event)) throw new Error("Invalid mapped event name");
          yield { id, event, data: payload };
        }
      }
    } finally {
      try { await reader.cancel(); } catch { /* stream already closed */ }
      reader.releaseLock();
    }
  })();
}
