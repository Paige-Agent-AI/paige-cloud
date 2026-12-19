import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  createAskAuthorizerRecords, createAskOwnerAuthorizer, createAskOwnerIdentity,
} from "./ask-owner-authorizer.mjs";
import { askOwnerSessionCookieName, askProductionScope } from "./ask-owner-session.mjs";

const apiId = "wplibf7fj2";
const functionArn = "arn:aws:lambda:us-east-2:915087794461:function:paige-cloud-ask-conversation";
const origin = "https://ask.paigeagent.ai";
const edgeKey = "local-only-ask-edge-key-0123456789abcdef";
const fingerprint = "local-only-ask-session-fingerprint-key-0123456789";
const token = "header.payload.signature";
const actor = "45454545-4545-4545-8545-454545454545";
const subject = "81eb55c0-5091-70c1-1444-fe9554718075";
const issuer = "https://cognito-idp.us-east-2.amazonaws.com/us-east-2_7GELbwTCI";
const ownerEmail = "paigeagentai@gmail.com";

function fixture(overrides = {}) {
  const denials = [];
  const membershipCalls = [];
  const verifications = [];
  const env = {
    ASK_OWNER_API_ID: apiId, ASK_OWNER_FUNCTION_ARN: functionArn, ASK_OWNER_ORIGIN: origin,
    ASK_OWNER_EDGE_KEY: edgeKey, ASK_OWNER_SESSION_FINGERPRINT_KEY: fingerprint,
    ASK_OWNER_EMAIL: ownerEmail, CLOUD_DB_CLUSTER_ARN: "arn:aws:rds:us-east-2:915087794461:cluster:x",
    CLOUD_DB_RUNTIME_SECRET_ARN: "arn:aws:secretsmanager:us-east-2:915087794461:secret:x",
    CLOUD_DB_NAME: "paige_cloud", ...(overrides.env ?? {}),
  };
  const authorizer = createAskOwnerAuthorizer({
    env,
    dependencies: {
      identity: overrides.identity ?? {
        verify: async value => {
          verifications.push(value);
          return value === token ? { issuer, subject, email: ownerEmail } : null;
        },
      },
      records: overrides.records ?? {
        findIdentity: async ({ issuer: iss, subject: sub }) => {
          assert.equal(iss, issuer);
          assert.equal(sub, subject);
          return actor;
        },
        readApplications: async (...request) => {
          membershipCalls.push(request);
          return [{ id: "ask-paige", environments: ["preview", "production"] }];
        },
      },
      reportDenial: reason => denials.push(reason),
    },
  });
  const execution = { functionVersion: "7", invokedFunctionArn: functionArn + ":7" };
  function event(cookies = [askOwnerSessionCookieName + "=" + token], method = "POST") {
    const path = method === "POST" ? "/api/ask/v1/commands" : "/api/ask/v1/events";
    const route = method + " " + path;
    return {
      type: "REQUEST", version: "2.0", routeKey: route, rawPath: path,
      routeArn: "arn:aws:execute-api:us-east-2:915087794461:" + apiId + "/$default/" + method + path,
      requestContext: {
        apiId, domainName: apiId + ".execute-api.us-east-2.amazonaws.com",
        stage: "$default", routeKey: route, http: { method },
      },
      headers: {
        ...(method === "POST" && { origin }),
        "x-paige-cloud-hosted-origin": origin,
        "x-paige-cloud-conversation-edge": edgeKey,
      },
      cookies,
    };
  }
  return { authorizer, execution, event, denials, membershipCalls, verifications };
}

test("the concrete Ask authorizer maps the verified owner to the production Conversation context", async () => {
  const f = fixture();
  const result = await f.authorizer(f.event(), f.execution);
  assert.equal(result.isAuthorized, true);
  assert.equal(result.context.productionScope, "e5e8967a-215f-4716-8daa-3b6346e08c0d/ask-paige/ask-paige/production");
  assert.equal(result.context.productionScope, Object.values(askProductionScope).join("/"));
  assert.equal(result.context.productionActor, actor);
  assert.equal(result.context.productionSession, createHash("sha256").update(token).digest("hex"));
  assert.match(result.context.productionBrowserScope, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(result).includes(token), false);
  assert.deepEqual(f.verifications, [token]);
  assert.deepEqual(f.membershipCalls[0], [actor, askProductionScope.organization, "ask-paige"]);
  assert.equal((await f.authorizer(f.event(undefined, "GET"), f.execution)).isAuthorized, true);
});

test("the concrete Ask authorizer fails closed for anonymous, Cloud, ineligible and revoked callers", async () => {
  const anonymous = fixture();
  assert.deepEqual(await anonymous.authorizer(anonymous.event([]), anonymous.execution), { isAuthorized: false });
  const cloud = fixture();
  assert.deepEqual(await cloud.authorizer(cloud.event(["__Host-paige_cloud_session=" + token]), cloud.execution), { isAuthorized: false });
  const ineligible = fixture({
    identity: { verify: async () => ({ issuer, subject, email: "other@example.test" }) },
  });
  assert.deepEqual(await ineligible.authorizer(ineligible.event(), ineligible.execution), { isAuthorized: false });
  assert.ok(ineligible.denials.includes("account_unavailable"));
  const revoked = fixture({
    records: {
      findIdentity: async () => actor,
      readApplications: async () => [{ id: "ask-paige", environments: ["preview"] }],
    },
  });
  assert.deepEqual(await revoked.authorizer(revoked.event(), revoked.execution), { isAuthorized: false });
  assert.ok(revoked.denials.includes("application_access_denied"));
  const wrongEdge = fixture();
  const wrongEdgeEvent = wrongEdge.event();
  wrongEdgeEvent.headers["x-paige-cloud-conversation-edge"] = "x".repeat(edgeKey.length);
  assert.deepEqual(await wrongEdge.authorizer(wrongEdgeEvent, wrongEdge.execution), { isAuthorized: false });
});

test("the Ask authorizer configuration fails closed when required ports or env are absent", () => {
  assert.throws(() => createAskOwnerAuthorizer({
    env: { ASK_OWNER_API_ID: apiId, ASK_OWNER_FUNCTION_ARN: functionArn, ASK_OWNER_EDGE_KEY: edgeKey },
    dependencies: {},
  }), /configuration is incomplete/);
  const f = fixture();
  assert.equal(typeof f.authorizer, "function");
});

test("the authorizer database records retry only DatabaseResumingException", async () => {
  let attempts = 0;
  const commands = [];
  const waits = [];
  const client = {
    send: async command => {
      commands.push(command.input);
      attempts += 1;
      if (attempts === 1) {
        const error = new Error("resuming");
        error.name = "DatabaseResumingException";
        throw error;
      }
      return { records: [[{ stringValue: actor }]] };
    },
  };
  const records = createAskAuthorizerRecords({
    resourceArn: "arn:aws:rds:us-east-2:915087794461:cluster:paige-cloud-staging-accounts",
    secretArn: "arn:aws:secretsmanager:us-east-2:915087794461:secret:runtime",
    database: "paige_cloud", client, waitImpl: async ms => { waits.push(ms); },
  });
  assert.equal(await records.findIdentity({ issuer, subject }), actor);
  assert.equal(attempts, 2);
  assert.deepEqual(waits, [150]);
  assert.deepEqual(commands[1].parameters, [
    { name: "issuer", value: { stringValue: issuer } },
    { name: "subject", value: { stringValue: subject } },
  ]);

  const apps = [{
    stringValue: JSON.stringify({ id: "ask-paige", environments: ["preview", "production"] }),
  }];
  const appRecords = createAskAuthorizerRecords({
    resourceArn: "arn:aws:rds:us-east-2:915087794461:cluster:paige-cloud-staging-accounts",
    secretArn: "arn:aws:secretsmanager:us-east-2:915087794461:secret:runtime",
    database: "paige_cloud",
    client: { send: async () => ({ records: [apps] }) },
  });
  assert.deepEqual(await appRecords.readApplications(actor, askProductionScope.organization, "ask-paige"),
    [{ id: "ask-paige", environments: ["preview", "production"] }]);
  const emptyRecords = createAskAuthorizerRecords({
    resourceArn: "arn:aws:rds:us-east-2:915087794461:cluster:paige-cloud-staging-accounts",
    secretArn: "arn:aws:secretsmanager:us-east-2:915087794461:secret:runtime",
    database: "paige_cloud",
    client: { send: async () => ({ records: [[{ isNull: true }]] }) },
  });
  assert.equal(await emptyRecords.findIdentity({ issuer, subject }), null);
  assert.equal(await emptyRecords.readApplications(actor, askProductionScope.organization, "ask-paige"), null);
});

test("the Ask identity verifier checks Cognito user status and verified email", async () => {
  const { JwtInvalidSignatureError, JwksValidationError } = await import("aws-jwt-verify/error");
  const claims = { iss: issuer, sub: subject, client_id: "nckqtkqnsqs6p8dq4p344990p", token_use: "access" };
  const user = {
    UserAttributes: [
      { Name: "sub", Value: subject },
      { Name: "email", Value: "  PAIGEagentAI@gmail.com " },
      { Name: "email_verified", Value: "true" },
    ],
  };
  const calls = [];
  const identity = createAskOwnerIdentity({
    jwt: { verify: async token => {
      calls.push(["verify", token]);
      if (token === "expired") throw new JwtInvalidSignatureError("invalid");
      if (token === "fetch") throw new JwksValidationError("unavailable");
      return claims;
    } },
    cognito: { send: async command => {
      calls.push(["getUser", command.input?.AccessToken]);
      if (command.input?.AccessToken === "disabled") {
        const error = new Error("disabled");
        error.name = "NotAuthorizedException";
        throw error;
      }
      return user;
    } },
  });
  assert.deepEqual(await identity.verify("token"), { issuer, subject, email: "paigeagentai@gmail.com" });
  assert.equal(await identity.verify("expired"), null);
  assert.equal(await identity.verify("disabled"), null);
  await assert.rejects(identity.verify("fetch"), JwksValidationError);
  assert.deepEqual(calls, [
    ["verify", "token"], ["getUser", "token"],
    ["verify", "expired"],
    ["verify", "disabled"], ["getUser", "disabled"],
    ["verify", "fetch"],
  ]);

  const unverified = createAskOwnerIdentity({
    jwt: { verify: async () => claims },
    cognito: { send: async () => ({ UserAttributes: [
      { Name: "sub", Value: subject }, { Name: "email", Value: "a@b.test" },
      { Name: "email_verified", Value: "false" },
    ] }) },
  });
  assert.equal(await unverified.verify("token"), null);
  const wrongSubject = createAskOwnerIdentity({
    jwt: { verify: async () => ({ ...claims, iss: "https://cognito-idp.us-east-2.amazonaws.com/other" }) },
    cognito: { send: async () => user },
  });
  assert.equal(await wrongSubject.verify("token"), null);
});
