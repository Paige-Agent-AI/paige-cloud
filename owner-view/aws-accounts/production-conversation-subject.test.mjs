import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createProductionConversationSubject } from "./production-conversation-subject.mjs";

const apiId = "a123456789";
const account = "123456789012";
const apiHost = apiId + ".execute-api.us-east-2.amazonaws.com";
const functionArn = "arn:aws:lambda:us-east-2:" + account + ":function:accounts";
const origin = "https://shop.customer.com";
const edgeKey = "local-only-production-conversation-secret";
const scope = { organization: "12121212-1212-4212-8212-121212121212", project: "project",
  application: "app", environment: "production" };
const actor = "45454545-4545-4545-8545-454545454545";
const token = "fixture.session.token";

function fixture({ session = token, subject = actor, app = scope, secret = edgeKey } = {}) {
  let current = true;
  const calls = [];
  const denials = [];
  const authorizer = createProductionConversationSubject({
    apiId, functionArn, origin, scope: app, edgeKey: secret, sessionToken: () => session,
    reportDenial: reason => denials.push(reason),
    async resolveAccount(event) {
      calls.push(["account", event.cookies]);
      return subject;
    },
    async readApplications(...request) {
      calls.push(["membership", ...request]);
      return [{ id: app.application, environments: current ? ["production"] : ["development"] }];
    }
  });
  const execution = { invokedFunctionArn: functionArn + ":4", functionVersion: "4" };
  function event(method = "POST") {
    const path = method === "POST" ? "/api/ask/v1/commands" : "/api/ask/v1/events";
    const route = method + " " + path;
    return { type: "REQUEST", version: "2.0", routeKey: route, rawPath: path,
      routeArn: "arn:aws:execute-api:us-east-2:" + account + ":" + apiId + "/$default/" + method + path,
      requestContext: { apiId, domainName: apiHost, stage: "$default", routeKey: route, http: { method } },
      headers: { ...(method === "POST" && { origin }), "x-paige-cloud-hosted-origin": origin,
        "x-paige-cloud-conversation-edge": secret }, cookies: ["__Host-paige_cloud_session=" + session] };
  }
  return { authorizer, execution, event, calls, denials, revoke() { current = false; } };
}

test("production authorizer derives the exact account subject without passing its credential", async () => {
  const f = fixture();
  const initial = await f.authorizer(f.event(), f.execution);
  const expected = { isAuthorized: true, context: {
    productionScope: scope.organization + "/project/app/production", productionActor: actor,
    productionSession: createHash("sha256").update(token).digest("hex"),
    productionBrowserScope: initial.context.productionBrowserScope,
  } };
  assert.deepEqual(initial, expected);
  assert.match(initial.context.productionBrowserScope, /^[a-f0-9]{64}$/);
  assert.deepEqual(await f.authorizer(f.event("GET"), f.execution), expected);
  assert.equal(JSON.stringify(expected).includes(token), false);
  f.revoke();
  assert.deepEqual(await f.authorizer(f.event(), f.execution), { isAuthorized: false });
});

test("browser scope survives sign-in refresh and changes with actor, application, or key", async () => {
  const read = async options => {
    const f = fixture(options);
    return (await f.authorizer(f.event(), f.execution)).context;
  };
  const original = await read();
  const refreshed = await read({ session: "another.session.token" });
  assert.notEqual(refreshed.productionSession, original.productionSession);
  assert.equal(refreshed.productionBrowserScope, original.productionBrowserScope);
  for (const options of [
    { subject: "45454545-4545-4545-8545-454545454546" },
    { app: { ...scope, application: "another-app" } },
    { secret: "different-production-conversation-key" },
  ]) {
    assert.notEqual((await read(options)).productionBrowserScope, original.productionBrowserScope);
  }
});

test("wrong host, role, credential, API or route denies before looking up identity", async () => {
  const f = fixture();
  for (const mutate of [
    request => { request.headers.origin = "https://another.customer.com"; },
    request => { request.headers["x-paige-cloud-hosted-origin"] = "https://another.customer.com"; },
    request => { request.headers["x-paige-cloud-conversation-edge"] = "wrong"; },
    request => { request.requestContext.apiId = "b123456789"; },
    request => { request.routeArn += "/extra"; },
    request => { request.rawPath = "/api/ask/v1/events"; },
    request => { request.headers.cookie = "duplicate"; },
  ]) {
    const event = f.event();
    mutate(event);
    assert.deepEqual(await f.authorizer(event, f.execution), { isAuthorized: false });
  }
  assert.deepEqual(await f.authorizer(f.event(), { ...f.execution, invokedFunctionArn: functionArn }), { isAuthorized: false });
  assert.deepEqual(f.calls, []);
});

test("the live API Gateway v2 dual cookie carrier is accepted only when consistent", async () => {
  const f = fixture();
  const dual = f.event();
  dual.headers.cookie = dual.cookies[0];
  const result = await f.authorizer(dual, f.execution);
  assert.equal(result.isAuthorized, true);
  const mismatch = f.event();
  mismatch.headers.cookie = "__Host-ask-owner-session=another.session.token";
  assert.deepEqual(await f.authorizer(mismatch, f.execution), { isAuthorized: false });
  assert.deepEqual(f.denials, ["ambiguous_session_format"]);
});

test("trusted failures expose only fixed diagnostic categories", async () => {
  const f = fixture();
  const foreign = f.event();
  foreign.headers["x-paige-cloud-conversation-edge"] = "untrusted";
  await f.authorizer(foreign, f.execution);
  assert.deepEqual(f.denials, []);

  const duplicate = f.event();
  duplicate.headers.cookie = "__Host-paige_cloud_session=another.session.token";
  await f.authorizer(duplicate, f.execution);
  f.revoke();
  await f.authorizer(f.event(), f.execution);
  assert.deepEqual(f.denials, ["ambiguous_session_format", "application_access_denied"]);
});
