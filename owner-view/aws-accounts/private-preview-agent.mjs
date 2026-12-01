import { createHash, createPublicKey, sign, verify } from "node:crypto";

export const previewAgentHeader = "x-paige-preview-assertion";
const assertionType = Buffer.from(JSON.stringify({ alg: "EdDSA", typ: "paige-preview-request+jwt" })).toString("base64url");
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const resource = /^[a-z0-9][a-z0-9-]{0,47}$/;
const base64url = /^[A-Za-z0-9_-]+$/;
const assertionSeconds = 45;
const fingerprint = body => createHash("sha256").update(body).digest("hex");

export function previewAgentPath(target) {
  const [organization, project, application, environment, extra] = target.split("/");
  if (extra !== undefined || !uuid.test(organization) || !resource.test(project) ||
      !resource.test(application) || environment !== "preview") throw new Error("Invalid Preview agent target");
  return `/api/cloud/v1/organizations/${organization}/projects/${project}/applications/${application}/environments/preview/private-preview`;
}

export function signPreviewAgentRequest(key, { agent, origin, method, path, body = "", seconds = Math.floor(Date.now() / 1000) }) {
  const claims = { sub: agent, aud: origin, iat: seconds, exp: seconds + assertionSeconds,
    method, path, sha256: fingerprint(body) };
  const signed = `${assertionType}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}`;
  return `${signed}.${sign(null, Buffer.from(signed), key).toString("base64url")}`;
}

export function createPreviewAgentAuthentication({ origin, target, configuration, clock = () => Date.now() }) {
  const { id, sponsor, publicKey, expiresAt } = JSON.parse(configuration);
  const grantExpiry = Date.parse(expiresAt);
  const path = previewAgentPath(target);
  if (typeof id !== "string" || typeof sponsor !== "string" || !uuid.test(id) || !uuid.test(sponsor) ||
      id === sponsor || typeof expiresAt !== "string" || typeof publicKey !== "string" ||
      publicKey.length !== 43 || !base64url.test(publicKey) ||
      Buffer.from(publicKey, "base64url").toString("base64url") !== publicKey || !Number.isFinite(grantExpiry)) {
    throw new Error("Invalid Preview agent grant");
  }
  const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: publicKey }, format: "jwk" });
  return {
    id,
    sponsor,
    authenticate(event, method) {
      const assertion = event.headers?.[previewAgentHeader];
      const now = clock();
      if (typeof assertion !== "string" || assertion.length > 2048 || now >= grantExpiry ||
          event.rawPath !== path || event.isBase64Encoded || (method !== "GET" && method !== "POST")) return null;
      const [type, encoded, signature, extra] = assertion.split(".");
      if (extra !== undefined || type !== assertionType || !base64url.test(encoded ?? "") ||
          !base64url.test(signature ?? "")) return null;
      const body = event.body ?? "";
      if (typeof body !== "string" || (method === "GET" && body)) return null;
      const bytes = Buffer.from(signature, "base64url");
      if (bytes.length !== 64 || bytes.toString("base64url") !== signature ||
          !verify(null, Buffer.from(`${type}.${encoded}`), key, bytes)) return null;
      let claim;
      try { claim = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")); }
      catch { return null; }
      const seconds = Math.floor(now / 1000);
      if (claim?.sub !== id || claim.aud !== origin || claim.method !== method || claim.path !== path ||
          !Number.isInteger(claim.iat) || !Number.isInteger(claim.exp) || claim.iat > seconds + 5 ||
          claim.exp <= seconds || claim.exp - claim.iat !== assertionSeconds || claim.sha256 !== fingerprint(body)) return null;
      return id;
    },
    expiresAt
  };
}
