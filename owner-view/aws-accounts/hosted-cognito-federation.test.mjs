import assert from "node:assert/strict";
import { generateKeyPairSync, sign as signData } from "node:crypto";
import { test } from "node:test";
import { createCognitoFederation } from "./hosted-cognito-federation.mjs";

const userPoolId = "us-east-2_ExamplePool";
const region = "us-east-2";
const clientId = "example-client-id";
const issuer = `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`;
const scope = { organization: "org-1", project: "ask-paige", application: "ask-paige", environment: "preview" };
const actorId = "11111111-1111-4111-8111-111111111111";
const sessionId = "session-1";
const userId = "22222222-2222-4222-8222-222222222222";
const tenantId = "33333333-3333-4333-8333-333333333333";
const sub = "44444444-4444-4444-8444-444444444444";
const NOW = 1_700_000_000;

function makeKey(kid = "key-1") {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid, use: "sig", alg: "RS256" };
  return { publicKey, privateKey, jwk };
}

function makeToken(key, overrides = {}) {
  const claims = {
    iss: issuer, aud: clientId, token_use: "id", sub,
    iat: NOW, exp: NOW + 120, email_verified: true,
    email: "customer@example.test", ...overrides,
  };
  const header = { alg: "RS256", kid: key.jwk.kid, typ: "JWT" };
  const b64 = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${b64(header)}.${b64(claims)}`;
  return `${body}.${signData("RSA-SHA256", Buffer.from(body), key.privateKey).toString("base64url")}`;
}

function setup(overrides = {}) {
  const key = makeKey();
  let jwksFetches = 0;
  const fetchImpl = async url => {
    jwksFetches++;
    assert.equal(url, `${issuer}/.well-known/jwks.json`);
    return { ok: true, json: async () => ({ keys: [key.jwk] }) };
  };
  const bindings = [];
  const resolveBinding = async input => {
    bindings.push(input);
    return overrides.binding === undefined
      ? { userId, tenantId, application: scope.application }
      : overrides.binding;
  };
  const exchanges = [];
  const exchange = async input => {
    exchanges.push(input);
    return { token: "short-lived-delegated-token", expiresAt: NOW + 600 };
  };
  const federation = createCognitoFederation({
    userPoolId, region, clientId, fetchImpl, resolveBinding, exchange,
    clock: () => new Date(NOW * 1000),
  });
  return { key, federation, bindings, exchanges, jwks: () => jwksFetches };
}

test("constructor fails closed on incomplete pool configuration or ports", () => {
  const base = { userPoolId, region, clientId, fetchImpl: async () => {}, resolveBinding: async () => null, exchange: async () => null };
  assert.throws(() => createCognitoFederation({ ...base, region: "" }), TypeError);
  assert.throws(() => createCognitoFederation({ ...base, resolveBinding: null }), TypeError);
  assert.throws(() => createCognitoFederation({ ...base, maxTokenAgeSeconds: 3600 }), TypeError);
});

test("a verified Cognito ID token delegates to the bound original principal", async () => {
  const { key, federation, bindings, exchanges } = setup();
  const result = await federation.delegate({
    idToken: makeToken(key), actorId, sessionId, scope,
  });
  assert.deepEqual(result, {
    token: "short-lived-delegated-token", expiresAt: NOW + 600, userId, tenantId,
  });
  // Binding is keyed by verified issuer+subject and Cloud actor, NEVER email.
  assert.deepEqual(bindings[0], { issuer, subject: sub, actorId, scope });
  assert.equal(Object.hasOwn(bindings[0], "email"), false);
  assert.deepEqual(exchanges[0].claims, { sub, issuer, audience: clientId, expiresAt: NOW + 120 });
  assert.deepEqual(exchanges[0].principal, { userId, tenantId, application: scope.application });
});

test(" JWKS is cached across delegations", async () => {
  const { key, federation, jwks } = setup();
  await federation.delegate({ idToken: makeToken(key), actorId, sessionId, scope });
  await federation.delegate({ idToken: makeToken(key), actorId, sessionId, scope });
  assert.equal(jwks(), 1);
});

test("forged, wrong-pool, wrong-client, stale and non-ID tokens never bind", async () => {
  const { key, federation, bindings, exchanges } = setup();
  const other = makeKey("other-key");
  const badTokens = [
    makeToken(other),                                        // unknown key / forged signature
    makeToken(key, { iss: "https://evil.example.test" }),    // wrong issuer
    makeToken(key, { aud: "other-client" }),                 // wrong audience
    makeToken(key, { token_use: "access" }),                 // not the ID token
    makeToken(key, { exp: NOW - 1 }),                        // expired
    makeToken(key, { exp: NOW + 3600 }),                     // too far in the future
    makeToken(key, { iat: NOW - 3600 }),                     // too old
    makeToken(key, { nbf: NOW + 10 }),                       // not yet valid
    makeToken(key, { email_verified: false }),               // unverified email
    makeToken(key, { sub: "not-a-uuid" }),                   // malformed subject
    "not-a-jwt",
  ];
  for (const idToken of badTokens) {
    assert.equal(await federation.delegate({ idToken, actorId, sessionId, scope }), null);
  }
  assert.equal(bindings.length, 0);
  assert.equal(exchanges.length, 0);
});

test("missing or mismatched original binding never delegates", async () => {
  for (const binding of [
    null,
    { userId: "not-a-uuid", tenantId, application: scope.application },
    { userId, tenantId, application: "other-application" },
  ]) {
    const { key, federation, exchanges } = setup({ binding });
    assert.equal(await federation.delegate({ idToken: makeToken(key), actorId, sessionId, scope }), null);
    assert.equal(exchanges.length, 0);
  }
});

test("delegated credentials must be short-lived and explicitly scoped", async () => {
  // Overlong delegation is refused even when the exchange port returns it.
  const key2 = makeKey();
  const overlong = createCognitoFederation({
    userPoolId, region, clientId,
    fetchImpl: async () => ({ ok: true, json: async () => ({ keys: [key2.jwk] }) }),
    resolveBinding: async () => ({ userId, tenantId, application: scope.application }),
    exchange: async () => ({ token: "overlong", expiresAt: NOW + 3600 }),
    clock: () => new Date(NOW * 1000),
  });
  assert.equal(await overlong.delegate({ idToken: makeToken(key2), actorId, sessionId, scope }), null);
});

test("untrusted context or missing tokens fail before any binding", async () => {
  const { key, federation, bindings } = setup();
  assert.equal(await federation.delegate({ idToken: makeToken(key), actorId: "actor with spaces", sessionId, scope }), null);
  assert.equal(await federation.delegate({ idToken: makeToken(key), actorId, sessionId, scope: { ...scope, organization: "" } }), null);
  assert.equal(await federation.delegate({ actorId, sessionId, scope }), null);
  assert.equal(bindings.length, 0);
});
