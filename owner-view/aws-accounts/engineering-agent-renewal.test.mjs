import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { test } from "node:test";
import { createEngineeringAgentRenewal } from "./engineering-agent-renewal.mjs";
import { createEngineeringAgentAccess } from "./engineering-agent.mjs";
import { createAccountHandler } from "./handler.mjs";

const origin = "https://cloud.example.test";
const edgeKey = "synthetic-edge-key-for-renewal-test";
const owner = "00000000-0000-4000-8000-000000000001";
const organization = "00000000-0000-4000-8000-000000000002";
const connectionId = "00000000-0000-4000-8000-000000000003";
const ownerCookie = "__Host-paige_cloud_session=synthetic.owner.cookies";
const scope = { organization, project: "workspace", application: "app", environment: "development" };
const environment = `/api/cloud/v1/organizations/${organization}/projects/workspace/applications/app/environments/development`;
const connectionPath = environment + "/engineering-agent-connections";
const tokenPath = connectionPath + "/" + connectionId + "/token";
const signing = generateKeyPairSync("ed25519");
const clientKey = signing.publicKey.export({ format: "jwk" }).x;
const foreignSigning = generateKeyPairSync("ed25519");

function assertion(now, overrides = {}, privateKey = signing.privateKey,
  header = { alg: "Ed25519", typ: "client-authentication+jwt" }) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = { iss: connectionId, sub: connectionId, aud: origin, jti: randomUUID(),
    iat: now, exp: now + 45, ...overrides };
  const input = encode(header) + "." + encode(claims);
  return input + "." + sign(null, Buffer.from(input), privateKey).toString("base64url");
}

function qualification({ enabled = true, initial = Date.now() } = {}) {
  let milliseconds = initial;
  let ownerAccepted = false;
  let admitted = false;
  let revoked = false;
  let renewalAttempts = 0;
  let renewing = enabled;
  let duringCatalogRead;
  const observed = new Map();
  const assertions = new Set();
  const correctScope = request => Object.keys(scope).every(key => request[key] === scope[key]);
  const records = {
    reserveAccountEmail: async () => true,
    findIdentity: async () => owner,
    async listEngineeringAgentConnections(actor, target, after) {
      if (actor !== owner || !correctScope(target)) return null;
      return { connections: ownerAccepted && !after ? [{
        id: connectionId, acceptedAt: new Date(milliseconds).toISOString(),
        revokedAt: revoked ? new Date(milliseconds).toISOString() : null,
        state: revoked ? "revoked" : admitted ? "eligible" : "pending_admission"
      }] : [], nextCursor: null };
    },
    async acceptEngineeringAgentConnection(actor, target, id, key) {
      return ownerAccepted = actor === owner && correctScope(target) && id === connectionId && key === clientKey;
    },
    async revokeEngineeringAgentConnection(actor, target, id) {
      return revoked = actor === owner && correctScope(target) && id === connectionId;
    },
    async readEngineeringAgentConnectionKey(target, id) {
      return ownerAccepted && correctScope(target) && id === connectionId ? clientKey : null;
    },
    async renewEngineeringAgent(target, proof) {
      renewalAttempts++;
      if (!correctScope(target) || !ownerAccepted || !admitted || revoked || proof.publicKey !== clientKey ||
          proof.connectionId !== connectionId || assertions.has(proof.assertionId)) return null;
      assertions.add(proof.assertionId);
      const row = { id: proof.grantId, digest: proof.digest, sponsor: owner, renewable: true,
        expiresAt: new Date(milliseconds + 300_000).toISOString() };
      observed.set(row.id, row);
      return row;
    },
    async readEngineeringAgentAuthority(target, grant, digest) {
      const row = observed.get(grant);
      return correctScope(target) && admitted && !revoked && row?.digest === digest ? row : null;
    },
    async readRepositoryBinding() {
      duringCatalogRead?.();
      return { binding: null };
    },
    readWorkloadConfiguration: async () => ({ revision: 0, configuration: null }),
  };
  const clock = () => milliseconds;
  const endpoint = () => {
    const grantIssuer = createEngineeringAgentAccess({
      records, signingSecret: edgeKey, clock, renewableEnabled: renewing, decide: ({ requestArgs }) => ({ kind: "execute", args: requestArgs })
    });
    return createAccountHandler({
      origin, evaluatorEmails: ["owner@example.test"], records, edgeKey, engineeringAgentAccess: grantIssuer,
      engineeringAgentConnectionsEnabled: enabled,
      engineeringAgentRenewal: renewing ? createEngineeringAgentRenewal({ records, grantIssuer, issuer: origin, clock }) : undefined,
      identity: { verify: async () => ({ subject: "fixture-owner", email: "owner@example.test" }) }
    });
  };
  let account = endpoint();
  const request = (method, rawPath, options = {}) => account({
    rawPath, requestContext: { http: { method } },
    headers: {
      "x-paige-cloud-edge": edgeKey,
      ...(options.cookie ? { origin } : {}),
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...options.headers
    },
    cookies: options.cookie ? [ownerCookie] : [], queryStringParameters: options.query, body: options.body && JSON.stringify(options.body)
  });
  return {
    request,
    accept: () => request("POST", connectionPath, { cookie: true, body: { connectionId, publicKey: clientKey } }),
    renew: proof => request("POST", tokenPath, { body: { assertion: proof } }),
    catalog: token => request("GET", environment + "/services", { headers: { "x-paige-engineering-agent": token } }),
    get now() { return Math.floor(milliseconds / 1000); },
    get renewalAttempts() { return renewalAttempts; },
    admit() { admitted = true; },
    pauseRenewal() { renewing = false; account = endpoint(); },
    expireCredentialAndRestart() { milliseconds += 301_000; account = endpoint(); },
    revokeDuringCatalogRead() { duringCatalogRead = () => { revoked = true; }; }
  };
}

test("accept once, renew without a human session, continue after expiry and restart, revoke", async () => {
  const qa = qualification();
  assert.equal((await qa.accept()).statusCode, 201);
  assert.equal((await qa.renew(assertion(qa.now))).statusCode, 401);
  qa.admit();
  const proof = assertion(qa.now);
  const response = await qa.renew(proof);
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(response.cookies, undefined);
  const first = JSON.parse(response.body).token;
  assert.equal((await qa.catalog(first)).statusCode, 200);
  assert.equal((await qa.renew(proof)).statusCode, 401);

  qa.expireCredentialAndRestart();
  assert.equal((await qa.catalog(first)).statusCode, 401);
  const second = JSON.parse((await qa.renew(assertion(qa.now))).body).token;
  assert.notEqual(second, first);
  assert.equal((await qa.catalog(second)).statusCode, 200);
  assert.equal((await qa.request("DELETE", connectionPath + "/" + connectionId, { cookie: true })).statusCode, 204);
  assert.equal((await qa.catalog(second)).statusCode, 401);
  assert.equal((await qa.renew(assertion(qa.now))).statusCode, 401);
});

test("signed proof rejects wrong issuer, subject, signature, remote keys, lifetimes and mixed credentials", async () => {
  const qa = qualification();
  await qa.accept();
  qa.admit();
  const now = qa.now;
  const bad = [
    assertion(now, { aud: origin + "/token" }),
    assertion(now, { aud: [origin, "https://foreign.example"] }),
    assertion(now, { iss: randomUUID() }),
    assertion(now, { sub: randomUUID() }),
    assertion(now, { exp: now }),
    assertion(now, { exp: now + 61 }),
    assertion(now, { nbf: now + 5 }),
    assertion(now, { jti: "missing-replay-identity" }),
    assertion(now, {}, foreignSigning.privateKey),
    assertion(now, {}, signing.privateKey, { alg: "EdDSA" }),
    assertion(now, {}, signing.privateKey, { alg: "Ed25519", jku: "https://foreign.example/jwks" })
  ];
  for (const proof of bad) assert.equal((await qa.renew(proof)).statusCode, 401);
  const body = { assertion: assertion(now) };
  assert.equal((await qa.request("POST", tokenPath, { cookie: true, body })).statusCode, 401);
  assert.equal((await qa.request("POST", tokenPath.replace("/development/", "/foreign/"), { body })).statusCode, 401);
  assert.equal(qa.renewalAttempts, 0);
});

test("revocation completed during a catalog read denies the pending response", async () => {
  const qa = qualification();
  await qa.accept();
  qa.admit();
  const response = await qa.renew(assertion(qa.now));
  assert.equal(response.statusCode, 200);
  qa.revokeDuringCatalogRead();
  assert.equal((await qa.catalog(JSON.parse(response.body).token)).statusCode, 401);
  assert.equal((await qa.renew(assertion(qa.now))).statusCode, 401);
});

test("default-off endpoints cannot establish or renew connection authority", async () => {
  const qa = qualification({ enabled: false });
  assert.equal((await qa.accept()).statusCode, 404);
  assert.equal((await qa.renew(assertion(qa.now))).statusCode, 404);
});

test("owners can read durable connection states and only in the exact registered environment", async () => {
  const qa = qualification();
  const ownerRequest = { cookie: true };
  const read = async options => {
    const response = await qa.request("GET", connectionPath, { ...ownerRequest, ...options });
    assert.equal(response.statusCode, 200);
    return JSON.parse(response.body);
  };
  assert.equal((await qa.request("GET", connectionPath)).statusCode, 401);
  assert.equal((await qa.request("GET", connectionPath, { cookie: true, query: { after: "bad" } })).statusCode, 400);
  assert.equal((await qa.request("GET", connectionPath.replace("/development", "/foreign"), ownerRequest)).statusCode, 404);
  assert.deepEqual(await read({ headers: { origin: undefined } }), { connections: [], nextCursor: null, approvalsAvailable: true });
  assert.equal((await qa.accept()).statusCode, 201);
  let page = await read();
  assert.equal(page.connections[0].state, "pending_admission");
  assert.ok(!Object.hasOwn(page.connections[0], "publicKey"));
  qa.admit();
  qa.expireCredentialAndRestart();
  page = await read();
  assert.equal(page.connections[0].state, "eligible");
  assert.deepEqual(await read({ query: { after: connectionId } }), { connections: [], nextCursor: null, approvalsAvailable: true });
  assert.equal((await qa.request("DELETE", connectionPath + "/" + connectionId, ownerRequest)).statusCode, 204);
  assert.equal((await read()).connections[0].state, "revoked");
});

test("pausing renewal immediately fences existing renewable credentials and keeps owner revocation available", async () => {
  const qa = qualification();
  assert.equal((await qa.accept()).statusCode, 201);
  qa.admit();
  const issued = await qa.renew(assertion(qa.now));
  assert.equal(issued.statusCode, 200);
  const credential = JSON.parse(issued.body).token;
  assert.equal((await qa.catalog(credential)).statusCode, 200);
  qa.pauseRenewal();
  assert.equal((await qa.catalog(credential)).statusCode, 401);
  assert.equal((await qa.renew(assertion(qa.now))).statusCode, 404);
  assert.equal((await qa.accept()).statusCode, 404);
  const page = await qa.request("GET", connectionPath, { cookie: true });
  assert.equal(page.statusCode, 200);
  assert.equal(JSON.parse(page.body).approvalsAvailable, false);
  assert.equal((await qa.request("DELETE", connectionPath + "/" + connectionId, { cookie: true })).statusCode, 204);
});
