import { createPublicKey, KeyObject, randomUUID, sign } from "node:crypto";
import {
  checkedEnvironment, cloudOrigin, createPaigeCloudClient, engineeringAgentCredentialId, PaigeCloudError
} from "./client.mjs";

const connectionIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");

function signAssertion(privateKey, connectionId, now) {
  const issuedAt = Math.floor(now / 1000);
  const header = encode({ alg: "Ed25519", typ: "client-authentication+jwt" });
  const claims = encode({
    iss: connectionId, sub: connectionId, aud: cloudOrigin, jti: randomUUID(),
    iat: issuedAt, exp: issuedAt + 45
  });
  const input = header + "." + claims;
  return input + "." + sign(null, Buffer.from(input), privateKey).toString("base64url");
}

export function createRenewablePaigeCloudClient({ environment, connectionId, privateKey,
  fetch: transport = globalThis.fetch, clock = Date.now } = {}) {
  const scope = checkedEnvironment(environment);
  if (typeof connectionId !== "string" || !connectionIdPattern.test(connectionId) || connectionId.length !== 36 ||
      !(privateKey instanceof KeyObject) || privateKey.type !== "private" || privateKey.asymmetricKeyType !== "ed25519") {
    throw new TypeError("Provide the approved connection ID and its private Ed25519 key.");
  }
  if (typeof transport !== "function" || typeof clock !== "function") {
    throw new TypeError("A Fetch-compatible transport and a clock are required.");
  }
  const approval = Object.freeze({ connectionId, publicKey: createPublicKey(privateKey).export({ format: "jwk" }).x });
  const url = cloudOrigin + "/api/cloud/v1/organizations/" + scope.organization + "/projects/" + scope.project +
    "/applications/" + scope.application + "/environments/" + scope.environment +
    "/engineering-agent-connections/" + connectionId + "/token";

  let current;
  let pending;

  async function renew() {
    const assertion = signAssertion(privateKey, connectionId, clock());
    let response;
    try {
      response = await transport(url, {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ assertion }),
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(10_000)
      });
    } catch {
      throw new PaigeCloudError("renewal_unavailable");
    }
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new PaigeCloudError("connection_not_admitted", response.status);
      }
      if (response.status === 404) throw new PaigeCloudError("not_found", response.status);
      if (response.status === 429) throw new PaigeCloudError("rate_limited", response.status);
      throw new PaigeCloudError("renewal_unavailable", response.status);
    }
    const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    const grant = type === "application/json" ? await response.json().catch(() => null) : null;
    const expiresAt = typeof grant?.expiresAt === "string" ? Date.parse(grant.expiresAt) : NaN;
    const id = engineeringAgentCredentialId(grant?.token);
    if (!id || grant.id !== id || !Number.isFinite(expiresAt) || expiresAt <= clock()) {
      throw new PaigeCloudError("invalid_renewal_response");
    }
    return { expiresAt, client: createPaigeCloudClient({ engineeringAgentCredential: grant.token, fetch: transport }) };
  }

  async function credential() {
    if (current?.expiresAt > clock()) return current;
    pending ??= renew().then(next => {
      current = next;
      return next;
    }).finally(() => { pending = undefined; });
    return pending;
  }

  return Object.freeze({
    approval,
    async readServiceCatalog() {
      const selected = await credential();
      try {
        return await selected.client.readServiceCatalog(scope);
      } catch (error) {
        if (current === selected && error.code === "credential_required") current = undefined;
        throw error;
      }
    }
  });
}
