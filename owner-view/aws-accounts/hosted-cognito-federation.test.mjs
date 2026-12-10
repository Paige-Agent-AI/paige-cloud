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
const fakeJwt = exp => `header.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.signature`;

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
    return { token: fakeJwt(NOW + 600), expiresAt: NOW + 600 };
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
    token: fakeJwt(NOW + 600), expiresAt: NOW + 600, userId, tenantId,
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
    exchange: async () => ({ token: fakeJwt(NOW + 3600), expiresAt: NOW + 3600 }),
    clock: () => new Date(NOW * 1000),
  });
  assert.equal(await overlong.delegate({ idToken: makeToken(key2), actorId, sessionId, scope }), null);
});

test("the signed JWT's real exp, not the declared expiresAt, bounds delegation", async () => {
  const key = makeKey();
  const cases = [
    { token: fakeJwt(NOW + 3600), expiresAt: NOW + 300, verdict: null },   // declared short, real long
    { token: fakeJwt(NOW + 300), expiresAt: NOW + 3600, verdict: null },   // real short, declared long
    { token: "not-a-jwt", expiresAt: NOW + 300, verdict: null },           // unreadable token
    { token: fakeJwt(NOW - 1), expiresAt: NOW + 300, verdict: null },      // already expired
  ];
  for (const item of cases) {
    const federation = createCognitoFederation({
      userPoolId, region, clientId,
      fetchImpl: async () => ({ ok: true, json: async () => ({ keys: [key.jwk] }) }),
      resolveBinding: async () => ({ userId, tenantId, application: scope.application }),
      exchange: async () => ({ token: item.token, expiresAt: item.expiresAt, refreshToken: "must-not-escape" }),
      clock: () => new Date(NOW * 1000),
    });
    const result = await federation.delegate({ idToken: makeToken(key), actorId, sessionId, scope });
    assert.equal(result, item.verdict);
    if (result) assert.equal(Object.hasOwn(result, "refreshToken"), false);
  }
  // A genuinely short JWT with a mismatched but still-bounded declaration
  // returns the earlier of the two expiries.
  const bounded = createCognitoFederation({
    userPoolId, region, clientId,
    fetchImpl: async () => ({ ok: true, json: async () => ({ keys: [key.jwk] }) }),
    resolveBinding: async () => ({ userId, tenantId, application: scope.application }),
    exchange: async () => ({ token: fakeJwt(NOW + 600), expiresAt: NOW + 300 }),
    clock: () => new Date(NOW * 1000),
  });
  assert.equal((await bounded.delegate({ idToken: makeToken(key), actorId, sessionId, scope })).expiresAt, NOW + 300);
});

test("non-signing or mismatched JWKS keys and JWKS faults fail closed", async () => {
  const key = makeKey();
  const badKeys = [
    { ...key.jwk, kty: "EC" },
    { ...key.jwk, alg: "RS512" },
    { ...key.jwk, use: "enc" },
    { ...key.jwk, kid: "other-key" },
  ];
  for (const jwk of badKeys) {
    const federation = createCognitoFederation({
      userPoolId, region, clientId,
      fetchImpl: async () => ({ ok: true, json: async () => ({ keys: [jwk] }) }),
      resolveBinding: async () => { throw new Error("must not be consulted"); },
      exchange: async () => { throw new Error("must not be consulted"); },
      clock: () => new Date(NOW * 1000),
    });
    assert.equal(await federation.delegate({ idToken: makeToken(key), actorId, sessionId, scope }), null);
  }
  const faulted = createCognitoFederation({
    userPoolId, region, clientId,
    fetchImpl: async () => { throw new Error("JWKS unavailable"); },
    resolveBinding: async () => { throw new Error("must not be consulted"); },
    exchange: async () => { throw new Error("must not be consulted"); },
    clock: () => new Date(NOW * 1000),
  });
  assert.equal(await faulted.delegate({ idToken: makeToken(key), actorId, sessionId, scope }), null);
});

test("revocation ends current authority and aborts active leases and streams", async () => {
  const key = makeKey();
  const sessions = new Map([[sessionId, {
    issuer, subject: sub, actorId,
  }]]);
  const seen = [];
  const federation = createCognitoFederation({
    userPoolId, region, clientId,
    fetchImpl: async () => ({ ok: true, json: async () => ({ keys: [key.jwk] }) }),
    resolveBinding: async input => {
      seen.push(input);
      return { userId, tenantId, application: scope.application };
    },
    exchange: async () => ({ token: fakeJwt(NOW + 600), expiresAt: NOW + 600 }),
    clock: () => new Date(NOW * 1000),
  });
  const monitor = federation.createHostedAuthorityMonitor({
    resolveVerifiedSession: async id => sessions.get(id) ?? null,
  });
  const context = { scope, actorId, sessionId };
  const signal = monitor.signalFor(context);
  assert.equal(signal.aborted, false);
  assert.equal(await monitor.isCurrent(context), true);
  assert.ok(seen.length >= 1);

  // Revocation immediately aborts an active lease/event signal and no
  // further authority check can pass, even though an old JWT remains valid.
  assert.equal(monitor.revoke(sessionId), true);
  assert.equal(signal.aborted, true);
  assert.equal(await monitor.isCurrent(context), false);
  assert.equal(seen.length, 1); // re-resolved each check, never cached as authority
  assert.equal(monitor.revoke(sessionId), false); // idempotent
  assert.equal(await monitor.isCurrent({ ...context, actorId: "actor-2" }), false);
});

test("early revocation is durable and stops a later mint", async () => {
  const key = makeKey();
  let binds = 0;
  let exchanges = 0;
  const federation = createCognitoFederation({
    userPoolId, region, clientId,
    fetchImpl: async () => ({ ok: true, json: async () => ({ keys: [key.jwk] }) }),
    resolveBinding: async () => { binds++; return { userId, tenantId, application: scope.application }; },
    exchange: async () => { exchanges++; return { token: fakeJwt(NOW + 600), expiresAt: NOW + 600 }; },
    clock: () => new Date(NOW * 1000),
  });
  const monitor = federation.createHostedAuthorityMonitor({
    resolveVerifiedSession: async id => ({ issuer, subject: sub, actorId }),
  });
  // Revoke BEFORE any signal/authority check for this session.
  assert.equal(monitor.revoke("session-early"), true);
  assert.equal(monitor.signalFor({ sessionId: "session-early" }).aborted, true);
  assert.equal(await monitor.isCurrent({ scope, actorId, sessionId: "session-early" }), false);
  // A signal-only revocation also blocks a fresh delegation.
  assert.equal(await federation.delegate({
    idToken: makeToken(key), actorId, sessionId: "session-early", scope,
  }), null);
  assert.equal(binds, 0);
  assert.equal(exchanges, 0);
});

test("untrusted context or missing tokens fail before any binding", async () => {
  const { key, federation, bindings } = setup();
  assert.equal(await federation.delegate({ idToken: makeToken(key), actorId: "actor with spaces", sessionId, scope }), null);
  assert.equal(await federation.delegate({ idToken: makeToken(key), actorId, sessionId, scope: { ...scope, organization: "" } }), null);
  assert.equal(await federation.delegate({ actorId, sessionId, scope }), null);
  assert.equal(bindings.length, 0);
});
