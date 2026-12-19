import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  askOwnerSessionCookieName, askProductionScope, createAskOwnerSessionPorts,
  createAskProductionConversationAuthorizer, cookiesFromRequestEvent,
} from "./ask-owner-session.mjs";

const apiId = "wplibf7fj2";
const functionArn = "arn:aws:lambda:us-east-2:915087794461:function:paige-cloud-ask-conversation";
const origin = "https://ask.paigeagent.ai";
const edgeKey = "local-only-ask-conversation-edge-secret";
const actor = "45454545-4545-4545-8545-454545454545";
const token = "fixtureask.session.token";
const key = "local-only-ask-session-fingerprint-key";
const ownerEmail = "owner@example.test";

function authorizerFixture({ user = { issuer: "https://cognito-idp.us-east-2.amazonaws.com/us-east-2_7GELbwTCI", subject: "ask-sub", email: ownerEmail }, account = actor, memberships = [{ id: askProductionScope.application, environments: ["production"] }] } = {}) {
  const denials = [];
  const verifications = [];
  const membershipCalls = [];
  const authorizer = createAskProductionConversationAuthorizer({
    conversation: { apiId, functionArn, origin, scope: askProductionScope, edgeKey },
    identity: {
      verify: async value => { verifications.push(value); return user; },
      findIdentity: async identity => { assert.equal(identity.subject, user?.subject ?? "ask-sub"); return account; },
    },
    isEligible: email => email === ownerEmail,
    sessionFingerprintKey: key,
    readApplications: async (...request) => { membershipCalls.push(request); return memberships; },
    reportDenial: reason => denials.push(reason),
  });
  const execution = { invokedFunctionArn: functionArn + ":7", functionVersion: "7" };
  function event(cookies = [askOwnerSessionCookieName + "=" + token], method = "POST") {
    const path = method === "POST" ? "/api/ask/v1/commands" : "/api/ask/v1/events";
    const route = method + " " + path;
    return { type: "REQUEST", version: "2.0", routeKey: route, rawPath: path,
      routeArn: "arn:aws:execute-api:us-east-2:915087794461:" + apiId + "/$default/" + method + path,
      requestContext: { apiId, domainName: apiId + ".execute-api.us-east-2.amazonaws.com", stage: "$default", routeKey: route, http: { method } },
      headers: { ...(method === "POST" && { origin }), "x-paige-cloud-hosted-origin": origin,
        "x-paige-cloud-conversation-edge": edgeKey }, cookies };
  }
  return { authorizer, execution, event, denials, verifications, membershipCalls };
}

test("Ask owner session authorizes production scope with dedicated cookie and hashed session", async () => {
  const f = authorizerFixture();
  const result = await f.authorizer(f.event(), f.execution);
  assert.equal(result.isAuthorized, true);
  assert.equal(result.context.productionScope, "e5e8967a-215f-4716-8daa-3b6346e08c0d/ask-paige/ask-paige/production");
  assert.equal(result.context.productionActor, actor);
  assert.equal(result.context.productionSession, createHash("sha256").update(token).digest("hex"));
  assert.match(result.context.productionBrowserScope, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(result).includes(token), false);
  assert.deepEqual(f.verifications, [token]);
  assert.deepEqual(f.membershipCalls[0], [actor, askProductionScope.organization, askProductionScope.project]);
  // GET events route shares the verified authority.
  assert.equal((await f.authorizer(f.event(undefined, "GET"), f.execution)).isAuthorized, true);
});

test("anonymous requests and Cloud cookies are refused before any handler", async () => {
  const anonymous = authorizerFixture();
  assert.deepEqual(await anonymous.authorizer(anonymous.event([]), anonymous.execution), { isAuthorized: false });
  assert.equal(anonymous.verifications.length, 0);
  const cloud = authorizerFixture();
  assert.deepEqual(await cloud.authorizer(cloud.event(["__Host-paige_cloud_session=" + token]), cloud.execution),
    { isAuthorized: false });
  assert.equal(cloud.verifications.length, 0);
  const duplicate = authorizerFixture();
  assert.deepEqual(await duplicate.authorizer(duplicate.event([
    askOwnerSessionCookieName + "=" + token, askOwnerSessionCookieName + "=" + token]), duplicate.execution),
  { isAuthorized: false });
  assert.equal(duplicate.verifications.length, 0);
});

test("Ask session requires an eligible verified identity and current production membership", async () => {
  const ineligible = authorizerFixture({ user: { issuer: "https://cognito-idp.us-east-2.amazonaws.com/us-east-2_7GELbwTCI", subject: "ask-sub", email: "other@example.test" } });
  assert.deepEqual(await ineligible.authorizer(ineligible.event(), ineligible.execution), { isAuthorized: false });
  const rejected = authorizerFixture({ user: null });
  assert.deepEqual(await rejected.authorizer(rejected.event(), rejected.execution), { isAuthorized: false });
  const revoked = authorizerFixture({ memberships: [{ id: askProductionScope.application, environments: ["development"] }] });
  assert.deepEqual(await revoked.authorizer(revoked.event(), revoked.execution), { isAuthorized: false });
  const unknownAccount = authorizerFixture({ account: "not-a-uuid" });
  assert.deepEqual(await unknownAccount.authorizer(unknownAccount.event(), unknownAccount.execution), { isAuthorized: false });
});

test("Ask cookie parsing accepts consistent API Gateway carriers and refuses conflicting ones", () => {
  assert.deepEqual(cookiesFromRequestEvent({ cookies: ["a=b"], headers: { cookie: "a=b" } }), ["a=b"]);
  assert.deepEqual(cookiesFromRequestEvent({ cookies: ["a=b", "c=d"], headers: { cookie: "a=b; c=d" } }), ["a=b", "c=d"]);
  assert.deepEqual(cookiesFromRequestEvent({ cookies: ["a=b", "c=d"], headers: { cookie: "a=b, c=d" } }), ["a=b", "c=d"]);
  assert.equal(cookiesFromRequestEvent({ cookies: ["a=b"], headers: { cookie: "a=c" } }), null);
  assert.equal(cookiesFromRequestEvent({ cookies: ["a=b", "c=d"], headers: { cookie: "a=b" } }), null);
  assert.equal(cookiesFromRequestEvent({ cookies: new Array(13).fill("a=b") }), null);
  assert.equal(cookiesFromRequestEvent({ cookies: ["a=" + "x".repeat(8193)] }), null);
  assert.deepEqual(cookiesFromRequestEvent({ headers: { cookie: "a=b" } }), ["a=b"]);
  const ports = createAskOwnerSessionPorts({
    verify: async () => null, findIdentity: async () => null, sessionFingerprintKey: key,
  });
  assert.equal(ports.sessionToken({ cookies: ["__Host-paige_cloud_session=" + token] }), null);
  assert.equal(ports.sessionToken({ cookies: [askOwnerSessionCookieName + "=short"] }), null);
  assert.equal(ports.sessionToken({ cookies: [askOwnerSessionCookieName + "=" + token] }), token);
  assert.throws(() => createAskOwnerSessionPorts({
    verify: async () => null, findIdentity: async () => null, sessionFingerprintKey: key, cookieName: "__Host-paige_cloud_session",
  }), TypeError);
});
