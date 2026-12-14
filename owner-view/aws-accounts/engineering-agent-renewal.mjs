import { createPublicKey, randomUUID, verify } from "node:crypto";
import { engineeringAgentId } from "./engineering-agent.mjs";

const publicKeyFormat = /^[A-Za-z0-9_-]{43}$/;
const compactJwt = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const maxAssertionAge = 60;

export function isEngineeringAgentPublicKey(value) {
  return typeof value === "string" && publicKeyFormat.test(value) &&
    Buffer.from(value, "base64url").toString("base64url") === value;
}

function parseAssertion(assertion, connectionId, issuer, now) {
  if (typeof assertion !== "string" || assertion.length > 2048 || !compactJwt.test(assertion)) return null;
  try {
    const [headerPart, payloadPart, signaturePart] = assertion.split(".");
    const header = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8"));
    const claims = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
    const signature = Buffer.from(signaturePart, "base64url");
    if (header?.alg !== "Ed25519" || (header.typ !== undefined && header.typ !== "client-authentication+jwt") ||
        Object.keys(header).some(key => key !== "alg" && key !== "typ") ||
        signature.length !== 64 || signature.toString("base64url") !== signaturePart ||
        claims?.iss !== connectionId || claims.sub !== connectionId || claims.aud !== issuer ||
        typeof claims.jti !== "string" || !engineeringAgentId.test(claims.jti) ||
        !Number.isSafeInteger(claims.iat) || !Number.isSafeInteger(claims.exp) ||
        claims.iat > now || claims.exp <= now || claims.exp - claims.iat > maxAssertionAge ||
        (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > now))) return null;
    return {
      payload: Buffer.from(headerPart + "." + payloadPart),
      signature,
      id: claims.jti,
      expiresAt: new Date(claims.exp * 1000).toISOString()
    };
  } catch {
    return null;
  }
}

export function createEngineeringAgentRenewal({ records, grantIssuer, issuer, clock = Date.now }) {
  const url = new URL(issuer);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
      issuer !== url.href.replace(/\/$/, "")) throw new Error("A canonical HTTPS issuer is required");

  return async function renew(scope, connectionId, assertion) {
    const proof = parseAssertion(assertion, connectionId, issuer, Math.floor(clock() / 1000));
    if (!proof) return null;
    const publicKey = await records.readEngineeringAgentConnectionKey(scope, connectionId);
    if (!isEngineeringAgentPublicKey(publicKey)) return null;
    try {
      const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: publicKey }, format: "jwk" });
      if (!verify(null, proof.payload, key, proof.signature)) return null;
    } catch {
      return null;
    }

    const grantId = randomUUID();
    const { token, digest } = grantIssuer.issue(grantId);
    const grant = await records.renewEngineeringAgent(scope, {
      connectionId, publicKey, assertionId: proof.id, assertionExpiresAt: proof.expiresAt, grantId, digest
    });
    if (!grant) return null;
    if (grant.id !== grantId || typeof grant.expiresAt !== "string" || Date.parse(grant.expiresAt) <= clock() ||
        !Number.isFinite(Date.parse(grant.expiresAt))) throw new Error("Invalid Engineering Agent renewal record");
    return { id: grantId, expiresAt: grant.expiresAt, token };
  };
}
