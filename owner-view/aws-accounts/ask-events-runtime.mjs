// AWS entry point for the shared Ask PAIGE streaming Conversation events route.
//
// Ask's browser follows an accepted turn over a native EventSource at
// GET /api/ask/v1/events?chat_id=&intent_id=. API Gateway HTTP API Lambda proxy
// integrations buffer the whole response, so this route is served by a Lambda
// function URL with RESPONSE_STREAM invoke mode behind CloudFront. A function
// URL does not provide API Gateway authorizer context, so this runtime performs
// the same Ask owner session verification (Cognito access token, verified owner
// email, Cloud identity mapping and current production registry membership)
// before reading the durable event log.
//
// Delivery is bounded: missing/foreign turns are refused, each connection
// streams from the durable per-turn event log with Last-Event-ID resume, sends
// heartbeats while waiting, and ends at a fixed deadline so the browser can
// reconnect with its cursor. The worker still publishes events through the
// shared store; no inference happens on this route.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  createAskAuthorizerRecords, createAskOwnerIdentity,
} from "./ask-owner-authorizer.mjs";
import {
  askProductionScope, createAskOwnerSessionPorts, askIdentityConfig,
} from "./ask-owner-session.mjs";
import { normalizeRequestCookies } from "./production-conversation-subject.mjs";
import { createAskConversationStore } from "./ask-conversation-store.mjs";
import { createDataApiExecutor } from "./ask-conversation-store-aws.mjs";

export const askEventsOrigin = "https://ask.paigeagent.ai";
export const askEventsPath = "/api/ask/v1/events";
export const askEventsScope = askProductionScope;
export const askTerminalStates = Object.freeze([
  "FINAL", "REFUSED", "WITHHELD", "INTERRUPTED", "LIMIT_REACHED",
]);
const terminalStates = new Set(askTerminalStates);
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const eventName = /^[A-Za-z0-9_-]{1,64}$/;
const sseHeaders = Object.freeze({
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
});

function requestHeader(event, name) {
  const headers = event?.headers;
  if (!headers || typeof headers !== "object") return undefined;
  const lower = name.toLowerCase();
  if (typeof headers[lower] === "string") return headers[lower];
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower && typeof headers[key] === "string") return headers[key];
  }
  return undefined;
}

function secureEdge(event, edgeKey) {
  const supplied = requestHeader(event, "x-paige-cloud-conversation-edge");
  if (typeof supplied !== "string" || supplied.length === 0) return "missing";
  const expected = Buffer.from(edgeKey);
  const actual = Buffer.from(supplied);
  if (actual.length !== expected.length) return "invalid";
  return timingSafeEqual(actual, expected) ? "ok" : "invalid";
}

/** Parse and validate a Function URL GET /api/ask/v1/events request shape. */
export function parseAskEventsRequest(event, { origin = askEventsOrigin, edgeKey } = {}) {
  if (typeof edgeKey !== "string" || Buffer.byteLength(edgeKey) < 32) {
    return { ok: false, status: 503, error: "conversation_service_unavailable", reason: "configuration" };
  }
  if (event?.version !== "2.0" || event?.requestContext?.http?.method !== "GET" ||
      event?.rawPath !== askEventsPath ||
      (event?.body !== undefined && event?.body !== null && event?.body !== "")) {
    return { ok: false, status: 404, error: "not_found", reason: "request_route" };
  }
  if (requestHeader(event, "origin") !== undefined &&
      requestHeader(event, "origin") !== origin) {
    return { ok: false, status: 403, error: "conversation_access_denied", reason: "request_origin" };
  }
  if (requestHeader(event, "x-paige-cloud-hosted-origin") !== origin) {
    return { ok: false, status: 403, error: "conversation_access_denied", reason: "hosted_origin" };
  }
  const edge = secureEdge(event, edgeKey);
  if (edge === "missing") {
    return { ok: false, status: 401, error: "conversation_access_denied", reason: "edge_missing" };
  }
  if (edge !== "ok") {
    return { ok: false, status: 403, error: "conversation_access_denied", reason: "edge_invalid" };
  }
  const query = event.rawQueryString;
  if (typeof query !== "string" || query.length === 0 || query.length > 1_024) {
    return { ok: false, status: 404, error: "not_found", reason: "query" };
  }
  const entries = [...new URLSearchParams(query).entries()];
  if (entries.length !== 2) {
    return { ok: false, status: 404, error: "not_found", reason: "query" };
  }
  const keys = entries.map(([key]) => key).sort();
  if (keys[0] !== "chat_id" || keys[1] !== "intent_id") {
    return { ok: false, status: 404, error: "not_found", reason: "query" };
  }
  const values = Object.fromEntries(entries);
  if (typeof values.chat_id !== "string" || !uuid.test(values.chat_id) ||
      typeof values.intent_id !== "string" || !uuid.test(values.intent_id)) {
    return { ok: false, status: 404, error: "not_found", reason: "query" };
  }
  const lastEventId = requestHeader(event, "last-event-id");
  let cursor = { kind: "start", seq: 0 };
  if (lastEventId !== undefined && lastEventId !== "") {
    if (typeof lastEventId !== "string" || lastEventId.length > 128) {
      return { ok: false, status: 404, error: "not_found", reason: "cursor" };
    }
    if (/^(0|[1-9][0-9]{0,15})$/.test(lastEventId)) {
      const seq = Number(lastEventId);
      if (!Number.isSafeInteger(seq) || seq < 0) {
        return { ok: false, status: 404, error: "not_found", reason: "cursor" };
      }
      cursor = { kind: "seq", seq };
    } else if (uuid.test(lastEventId)) {
      cursor = { kind: "terminal", id: lastEventId };
    } else {
      return { ok: false, status: 404, error: "not_found", reason: "cursor" };
    }
  }
  return { ok: true, chatId: values.chat_id, intentId: values.intent_id, cursor };
}

// Function URL identity verifier: same Ask owner session proof as the API
// Gateway REQUEST authorizer, applied to the function URL event shape.
export function createAskEventsIdentity({ env = process.env, dependencies = {} } = {}) {
  const cfg = askIdentityConfig(env);
  const origin = cfg.origin;
  const edgeKey = dependencies.edgeKey ??
    (env.ASK_CONVERSATION_EDGE_KEY ?? env.ASK_OWNER_EDGE_KEY);
  const sessionFingerprintKey = env.ASK_OWNER_SESSION_FINGERPRINT_KEY;
  const ownerEmail = typeof env.ASK_OWNER_EMAIL === "string" ? env.ASK_OWNER_EMAIL.trim().toLowerCase() : "";
  if (typeof edgeKey !== "string" || Buffer.byteLength(edgeKey) < 32 ||
      typeof sessionFingerprintKey !== "string" || Buffer.byteLength(sessionFingerprintKey) < 32 ||
      !ownerEmail) {
    throw new TypeError("The Ask events identity configuration is incomplete");
  }
  const records = dependencies.records ?? createAskAuthorizerRecords({
    resourceArn: env.CLOUD_DB_CLUSTER_ARN,
    secretArn: env.CLOUD_DB_RUNTIME_SECRET_ARN,
    database: env.CLOUD_DB_NAME || "paige_cloud",
    ...(dependencies.recordsDependencies ?? {}),
  });
  if (!records || typeof records.findIdentity !== "function" ||
      typeof records.readApplications !== "function") {
    throw new TypeError("Expected Ask events identity and membership records");
  }
  const identity = dependencies.identity ?? createAskOwnerIdentity({
    poolId: cfg.poolId, clientId: cfg.clientId,
    ...(dependencies.identityDependencies ?? {}),
  });
  if (!identity || typeof identity.verify !== "function") {
    throw new TypeError("Expected the Ask events Cognito identity verifier");
  }
  const ports = createAskOwnerSessionPorts({
    verify: identity.verify, findIdentity: records.findIdentity,
    isEligible: email => email === ownerEmail, sessionFingerprintKey,
  });
  const reportDenial = dependencies.reportDenial ?? (reason => {
    console.warn(JSON.stringify({ event: "ask_events_identity_denied", reason }));
  });
  const edge = Buffer.from(edgeKey);
  const { organization, project, application, environment } = cfg.scope;
  const projection = [organization, project, application, environment].join("/");

  return Object.freeze({
    origin,
    async authorize(event) {
      const parsed = parseAskEventsRequest(event, { origin, edgeKey });
      if (!parsed.ok) {
        reportDenial(parsed.reason);
        return { ok: false, status: parsed.status, error: parsed.error };
      }
      const parsedCookies = normalizeRequestCookies(event);
      if (parsedCookies.error === "ambiguous") {
        reportDenial("ambiguous_session_format");
        return { ok: false, status: 403, error: "conversation_access_denied" };
      }
      if (parsedCookies.error === "invalid") {
        reportDenial("invalid_session_format");
        return { ok: false, status: 403, error: "conversation_access_denied" };
      }
      const token = ports.sessionToken(event);
      if (!token) {
        reportDenial("session_missing");
        return { ok: false, status: 401, error: "conversation_access_denied" };
      }
      let actor;
      try {
        actor = await ports.resolveAccount(event);
      } catch {
        actor = null;
      }
      if (typeof actor !== "string" || !uuid.test(actor)) {
        reportDenial("account_unavailable");
        return { ok: false, status: 403, error: "conversation_access_denied" };
      }
      let applications;
      try {
        applications = await records.readApplications(actor, organization, project);
      } catch {
        reportDenial("application_lookup");
        return { ok: false, status: 503, error: "conversation_service_unavailable" };
      }
      if (!Array.isArray(applications) ||
          !applications.some(app => app?.id === application &&
            Array.isArray(app.environments) && app.environments.includes(environment))) {
        reportDenial("application_access_denied");
        return { ok: false, status: 403, error: "conversation_access_denied" };
      }
      const productionBrowserScope = createHmac("sha256", edge)
        .update(JSON.stringify(["paige-cloud.conversation.browser-scope.v1", origin, projection, actor]))
        .digest("hex");
      return {
        ok: true,
        authority: Object.freeze({
          productionScope: projection,
          productionActor: actor,
          productionBrowserScope,
          productionSession: createHash("sha256").update(token).digest("hex"),
        }),
        chatId: parsed.chatId,
        intentId: parsed.intentId,
        cursor: parsed.cursor,
      };
    },
  });
}

/** Format one durable log entry as the hosted browser SSE frame. */
export function formatAskSseFrame(entry) {
  if (!entry || typeof entry !== "object" || typeof entry.name !== "string" ||
      !eventName.test(entry.name)) return null;
  const data = JSON.stringify(entry.data ?? {});
  if (terminalStates.has(entry.name)) {
    const rowId = typeof entry.data?.turn_id === "string" ? entry.data.turn_id : "";
    if (!uuid.test(rowId)) return null;
    return `id: ${rowId}\nevent: ${entry.name}\ndata: ${data}\n\n`;
  }
  if (!Number.isSafeInteger(entry.seq) || entry.seq < 0) return null;
  return `id: ${entry.seq}\nevent: ${entry.name}\ndata: ${data}\n\n`;
}

function prepareStream(responseStream, statusCode, headers) {
  const from = globalThis.awslambda?.HttpResponseStream?.from;
  if (typeof from === "function") {
    return from(responseStream, { statusCode, headers });
  }
  if (typeof responseStream?.setStatusCode === "function") responseStream.setStatusCode(statusCode);
  else if (responseStream && typeof responseStream === "object") {
    try { responseStream.statusCode = statusCode; } catch { /* stream is fixed */ }
  }
  if (typeof responseStream?.setHeaders === "function") {
    try { responseStream.setHeaders(headers); } catch { /* headers method ignored */ }
  } else if (responseStream && typeof responseStream === "object") {
    try { responseStream.headers = { ...(responseStream.headers ?? {}), ...headers }; } catch { /* fixed */ }
  }
  if (typeof responseStream?.setContentType === "function") {
    try { responseStream.setContentType(headers["content-type"]); } catch { /* fixed */ }
  }
  return responseStream;
}

function writeChunk(stream, text) {
  if (!stream || typeof stream.write !== "function" ||
      stream.destroyed === true || stream.writableEnded === true) return false;
  try {
    stream.write(text);
    return true;
  } catch {
    return false;
  }
}

function endStream(stream) {
  try {
    if (typeof stream?.end === "function" && stream.writableEnded !== true) stream.end();
  } catch { /* closed */ }
}

function writeJson(responseStream, statusCode, data) {
  const body = JSON.stringify(data);
  const stream = prepareStream(responseStream, statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
  });
  writeChunk(stream, body);
  endStream(stream);
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function createAskEventsRuntime({
  env = process.env, dependencies = {},
  streamTimeoutMs = Number(env.ASK_EVENTS_STREAM_TIMEOUT_MS) || 45_000,
  heartbeatMs = 5_000, pollMs = 100,
} = {}) {
  if (!Number.isSafeInteger(streamTimeoutMs) || streamTimeoutMs < 1 || streamTimeoutMs > 55_000 ||
      !Number.isSafeInteger(heartbeatMs) || heartbeatMs < 1 ||
      !Number.isSafeInteger(pollMs) || pollMs < 1) {
    throw new TypeError("Expected bounded Ask events stream intervals");
  }
  let authorize = dependencies.authorize;
  if (typeof authorize !== "function") {
    const identity = dependencies.identityRuntime ?? createAskEventsIdentity({
      env, dependencies: dependencies.identityDependencies ?? {},
    });
    if (typeof identity?.authorize !== "function") throw new TypeError("Expected the Ask events authorizer");
    authorize = event => identity.authorize(event);
  }
  let store = dependencies.store;
  if (!store) {
    const clusterArn = env.CLOUD_DB_CLUSTER_ARN;
    const secretArn = env.CLOUD_ASK_DB_SECRET_ARN ?? env.CLOUD_DB_RUNTIME_SECRET_ARN;
    const database = env.CLOUD_DB_NAME || "paige_cloud";
    if (!clusterArn || !secretArn) {
      throw new TypeError("The Ask events storage configuration is incomplete");
    }
    const makeExecutor = dependencies.createDataApiExecutor ?? createDataApiExecutor;
    const makeStore = dependencies.createAskConversationStore ?? createAskConversationStore;
    store = makeStore({ execute: makeExecutor({ resourceArn: clusterArn, secretArn, database }) });
  }
  if (!store || typeof store.readEvents !== "function") {
    throw new TypeError("Expected the identity-scoped Ask conversation store");
  }

  return async function handle(event, responseStream) {
    let decision;
    try {
      decision = await authorize(event);
    } catch {
      decision = { ok: false, status: 503, error: "conversation_service_unavailable" };
    }
    if (!decision?.ok || !decision.authority) {
      writeJson(responseStream, decision?.status ?? 403,
        { error: decision?.error ?? "conversation_access_denied" });
      return;
    }
    const { authority, chatId, intentId, cursor } = decision;
    const actor = authority.productionActor;
    let initial;
    try {
      initial = await store.readEvents({ actor, chatId, turnId: intentId, after: 0 });
    } catch {
      initial = undefined;
    }
    if (initial === null) {
      writeJson(responseStream, 404, { error: "not_found" });
      return;
    }
    if (initial === undefined || !Array.isArray(initial)) {
      writeJson(responseStream, 503, { error: "conversation_service_unavailable" });
      return;
    }

    let after = 0;
    if (cursor?.kind === "terminal") {
      const terminal = initial.find(entry => terminalStates.has(entry?.name) &&
        entry?.data?.turn_id === cursor.id);
      if (!terminal) {
        writeJson(responseStream, 404, { error: "not_found" });
        return;
      }
      const ready = prepareStream(responseStream, 200, sseHeaders);
      writeChunk(ready, "event: ready\ndata: {}\n\n");
      endStream(ready);
      return;
    }
    if (cursor?.kind === "seq") {
      after = cursor.seq;
      const terminal = initial.find(entry => terminalStates.has(entry?.name));
      if (terminal && Number.isSafeInteger(terminal.seq) && terminal.seq <= after) {
        const ready = prepareStream(responseStream, 200, sseHeaders);
        writeChunk(ready, "event: ready\ndata: {}\n\n");
        endStream(ready);
        return;
      }
    }

    const stream = prepareStream(responseStream, 200, sseHeaders);
    let closed = false;
    const stop = () => { closed = true; };
    if (typeof stream?.on === "function") {
      stream.on("close", stop);
      stream.on("error", stop);
    }
    if (!writeChunk(stream, cursor?.kind === "start" ? "retry: 100\n\n"
      : "retry: 100\n\nevent: ready\ndata: {}\n\n")) {
      endStream(stream);
      return;
    }

    const deadline = Date.now() + streamTimeoutMs;
    let lastWrite = Date.now();
    let terminalSent = false;
    while (!closed && !terminalSent && Date.now() < deadline) {
      let entries;
      try {
        entries = await store.readEvents({ actor, chatId, turnId: intentId, after });
      } catch {
        entries = null;
      }
      if (!Array.isArray(entries)) break;
      for (const entry of entries) {
        if (!entry || !Number.isSafeInteger(entry.seq) || entry.seq <= after) continue;
        const frame = formatAskSseFrame(entry);
        if (!frame) continue;
        if (!writeChunk(stream, frame)) {
          closed = true;
          break;
        }
        after = entry.seq;
        lastWrite = Date.now();
        if (terminalStates.has(entry.name)) {
          terminalSent = true;
          break;
        }
      }
      if (closed || terminalSent) break;
      if (Date.now() - lastWrite >= heartbeatMs) {
        if (!writeChunk(stream, ": keep-alive\n\n")) break;
        lastWrite = Date.now();
      }
      await sleep(pollMs);
    }
    endStream(stream);
  };
}

let configured;
async function runtimeHandler(event, responseStream) {
  try {
    configured ??= createAskEventsRuntime();
    return await configured(event, responseStream);
  } catch (error) {
    console.warn(JSON.stringify({
      event: "ask_events_runtime_failed",
      error: typeof error?.name === "string" ? error.name : "Error",
    }));
    writeJson(responseStream, 503, { error: "conversation_service_unavailable" });
  }
}

export const handler = typeof globalThis.awslambda?.streamifyResponse === "function"
  ? globalThis.awslambda.streamifyResponse(runtimeHandler)
  : runtimeHandler;
