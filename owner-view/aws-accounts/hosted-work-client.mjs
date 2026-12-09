import { createHmac } from "node:crypto";

// HTTP binding to a deployment's original Work host.
//
// The hosted runtime stays free of any specific Work implementation: a
// deployment binds its qualified Work host by endpoint and shared secret
// (protected deployment configuration), and this client speaks one small
// signed protocol to it:
//
//   POST <endpoint>/commands   {context, action, nonce}        (body)
//   GET  <endpoint>/events     {context, cursor}               (signed payload header)
//
// Every request carries an HMAC assertion over the method, path, payload
// (scoped context, action/cursor, nonce) and timestamp under the
// deployment secret, so a captured assertion cannot be replayed across
// routes. The Work host must verify the assertion, enforce a short
// timestamp window and single-use nonces, and re-derive authority from
// its own protected records; it remains the only component allowed to
// dispatch work, persist conversations, or open inference. Absence of a
// binding fails closed: commands answer 503 and no stream is fabricated.
//
// GET /events has no body, so the exact signed payload text travels in
// the x-paige-work-payload header (base64url). The host verifies the
// HMAC over that exact text, then parses context and cursor from it —
// without this, an initial subscribe (cursor null) is unauthenticatable
// and the host cannot re-derive authority before opening the feed. The
// cursor also arrives as the standard last-event-id header when present;
// the host requires the two to agree.

function unavailable() {
  return { status: 503, body: { error: "work_unavailable" } };
}

export function createHttpWorkPorts({ endpoint, secret, fetchImpl = fetch, clock = () => new Date() }) {
  if (typeof secret !== "string" || Buffer.byteLength(secret) < 32) {
    throw new TypeError("Expected a Work binding secret of at least 32 bytes");
  }
  let base;
  try {
    base = new URL(endpoint);
  } catch {
    throw new TypeError("Expected an exact HTTPS Work endpoint");
  }
  if (base.protocol !== "https:" || base.origin !== endpoint || base.username || base.password) {
    throw new TypeError("Expected an exact HTTPS Work endpoint");
  }
  const key = Buffer.from(secret);
  const sign = payload => createHmac("sha256", key)
    .update(payload).digest("hex");

  function headersFor(signedMaterial, extra = {}) {
    const timestamp = String(Math.floor(clock().getTime() / 1000));
    const signature = sign(signedMaterial + "\0" + timestamp);
    return {
      "x-paige-work-timestamp": timestamp,
      "x-paige-work-signature": signature,
      ...extra,
    };
  }

  async function invokeOriginal(context, action, nonce, signal) {
    const payload = JSON.stringify({ context, action, nonce });
    let response;
    try {
      response = await fetchImpl(base.origin + "/commands", {
        method: "POST",
        headers: { "content-type": "application/json", ...headersFor(`POST /commands\0${payload}`) },
        body: payload,
        signal,
      });
    } catch {
      return unavailable();
    }
    const text = await response.text().catch(() => null);
    if (text === null) return unavailable();
    if (response.status === 204 || response.status === 205) return { status: response.status };
    try {
      return { status: response.status, body: JSON.parse(text) };
    } catch {
      return unavailable();
    }
  }

  async function openOriginalEvents(context, cursor, signal) {
    const payload = JSON.stringify({ context, cursor });
    let response;
    try {
      response = await fetchImpl(base.origin + "/events", {
        headers: headersFor(`GET /events\0${payload}`, {
          "x-paige-work-payload": Buffer.from(payload, "utf8").toString("base64url"),
          ...(cursor ? { "last-event-id": cursor } : {}),
        }),
        signal,
      });
    } catch {
      return null;
    }
    if (!response.ok || !(response.body instanceof ReadableStream)) return null;
    return response.body;
  }

  return Object.freeze({ invokeOriginal, openOriginalEvents });
}
