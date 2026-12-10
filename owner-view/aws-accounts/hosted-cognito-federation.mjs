import { createPublicKey, verify as verifySignature } from "node:crypto";

// Governed identity federation for hosted PAIGE Cloud customers (ANT-183,
// ANT-176/178/186/168). PAIGE Cloud Accounts remains the authoritative
// customer-facing identity entry point; the original Trust/Accounts/Work
// architecture remains authoritative for execution. This module is the
// minimum bounded bridge:
//
//   1. verify a Cognito ID token actually issued by OUR configured user
//      pool (RS256 JWKS, issuer, audience, token_use, exp/iat/nbf),
//   2. resolve the verified (issuer, subject) to an already-authorized
//      original principal through an injected binding store — NEVER by
//      email equality and NEVER by inventing a user, tenant or thread,
//   3. obtain a short-lived, explicitly scoped delegated credential via
//      an injected exchange port (separate production authority).
//
// Supabase supports Cognito as a third-party auth provider by accepting a
// Cognito JWT directly, but its `auth.uid()` is the Cognito `sub`, while the
// original RLS records compare `auth.uid()` to original Supabase user IDs.
// The binding/exchange seam is therefore the necessary, source-qualified
// mechanism. This module derives no authority itself: every decision is
// made by the injected original ports, and any absence or fault fails
// closed. No Cognito token, delegated token or secret is persisted or
// logged here.
//
// Port contracts (all injected; no external state in this module):
//   fetchImpl(url, init)             -> JWKS/openid discovery
//   resolveBinding({issuer, subject, actorId, scope}) ->
//        {userId, tenantId, application} | null
//      (must come from verified identity records + ordinary memberships)
//   exchange({claims, principal, scope, actorId, sessionId}) ->
//        {token, expiresAt} | null   (short-lived, scoped)
//   clock() -> Date

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const referencePattern = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/;
const maxDelegationSeconds = 900;

function base64UrlJson(text) {
  return JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
}

function validScope(scope) {
  return !!scope && typeof scope === "object" &&
    [scope.organization, scope.project, scope.application, scope.environment]
      .every(value => typeof value === "string" && referencePattern.test(value));
}

export function createCognitoFederation({
  userPoolId,
  region,
  clientId,
  fetchImpl = fetch,
  resolveBinding,
  exchange,
  clock = () => new Date(),
  maxTokenAgeSeconds = 300,
} = {}) {
  if (typeof userPoolId !== "string" || !/^[A-Za-z0-9_-]+$/.test(userPoolId) ||
      typeof region !== "string" || !/^[a-z]{2}(-[a-z]+)+-\d+$/.test(region) ||
      typeof clientId !== "string" || !clientId) {
    throw new TypeError("Expected an exact Cognito pool id, region and client id");
  }
  if (![fetchImpl, resolveBinding, exchange, clock].every(fn => typeof fn === "function")) {
    throw new TypeError("Expected the JWKS, binding, exchange and clock ports");
  }
  if (!Number.isInteger(maxTokenAgeSeconds) || maxTokenAgeSeconds < 1 || maxTokenAgeSeconds > 300) {
    throw new TypeError("Expected a bounded token age");
  }
  const issuer = `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`;
  const jwksUrl = `${issuer}/.well-known/jwks.json`;
  let keys = null;
  let keysFetchedAt = 0;

  async function jwks(signal) {
    const now = Math.floor(clock().getTime() / 1000);
    if (keys && now - keysFetchedAt < 300) return keys;
    const response = await fetchImpl(jwksUrl, { signal });
    if (!response || !response.ok) throw new Error("Cognito JWKS unavailable");
    const document = await response.json();
    if (!document || !Array.isArray(document.keys) || !document.keys.length) {
      throw new Error("Cognito JWKS invalid");
    }
    keys = document.keys;
    keysFetchedAt = now;
    return keys;
  }

  function nowSeconds() {
    const value = clock().getTime();
    if (!Number.isFinite(value)) throw new Error("Clock fault");
    return Math.floor(value / 1000);
  }

  async function verifyIdToken(token, signal) {
    if (typeof token !== "string" || token.split(".").length !== 3) return null;
    const [headerText, payloadText, signatureText] = token.split(".");
    let header, claims;
    try {
      header = base64UrlJson(headerText);
      claims = base64UrlJson(payloadText);
    } catch { return null; }
    if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) return null;
    const now = nowSeconds();
    if (!Number.isInteger(claims.exp) || claims.exp <= now || claims.exp - now > maxTokenAgeSeconds) return null;
    if (!Number.isInteger(claims.iat) || claims.iat > now + 60 || now - claims.iat > maxTokenAgeSeconds) return null;
    if (Number.isInteger(claims.nbf) && claims.nbf > now) return null;
    if (claims.iss !== issuer || claims.aud !== clientId || claims.token_use !== "id") return null;
    if (typeof claims.sub !== "string" || !uuidPattern.test(claims.sub)) return null;
    if (claims.email_verified !== true) return null;

    const keySet = await jwks(signal);
    const jwk = keySet.find(candidate => candidate.kid === header.kid && candidate.kty === "RSA" &&
      candidate.alg === "RS256" && candidate.use === "sig");
    if (!jwk) return null;
    let publicKey;
    try {
      publicKey = createPublicKey({ key: jwk, format: "jwk" });
    } catch { return null; }
    let valid = false;
    try {
      valid = verifySignature("RSA-SHA256", Buffer.from(`${headerText}.${payloadText}`), publicKey,
        Buffer.from(signatureText, "base64url"));
    } catch { valid = false; }
    if (!valid) return null;
    return Object.freeze({
      sub: claims.sub,
      issuer: claims.iss,
      audience: claims.aud,
      expiresAt: claims.exp,
    });
  }

  return Object.freeze({
    async delegate({ idToken, actorId, sessionId, scope, signal }) {
      if (!validScope(scope) || typeof actorId !== "string" || !referencePattern.test(actorId) ||
          typeof sessionId !== "string" || !referencePattern.test(sessionId)) return null;
      // Verification MUST complete before any binding or exchange is consulted.
      const claims = await verifyIdToken(idToken, signal);
      if (!claims) return null;
      const binding = await resolveBinding({
        issuer: claims.issuer, subject: claims.sub, actorId, scope: Object.freeze({ ...scope }),
      });
      if (!binding || typeof binding.userId !== "string" || !uuidPattern.test(binding.userId) ||
          typeof binding.tenantId !== "string" || !uuidPattern.test(binding.tenantId) ||
          typeof binding.application !== "string" || binding.application !== scope.application) return null;
      const delegated = await exchange({
        claims,
        principal: Object.freeze({ ...binding }),
        actorId, sessionId, scope: Object.freeze({ ...scope }),
      });
      if (!delegated || typeof delegated.token !== "string" || !delegated.token ||
          !Number.isInteger(delegated.expiresAt) ||
          delegated.expiresAt - nowSeconds() < 1 ||
          delegated.expiresAt - nowSeconds() > maxDelegationSeconds) return null;
      return Object.freeze({
        token: delegated.token,
        expiresAt: delegated.expiresAt,
        userId: binding.userId,
        tenantId: binding.tenantId,
      });
    },
  });
}
