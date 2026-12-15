import assert from "node:assert/strict";
import test from "node:test";
import { createAccountHandler } from "./handler.mjs";

const origin = "https://cloud.example.test";
const edgeKey = "test-only-edge-key-with-thirty-two-characters";
const organization = "10000000-0000-4000-8000-000000000001";
const token = "access.setup.test";
const email = "owner@example.test";
const setupPath = `/api/cloud/v1/organizations/${organization}/projects/ask-paige/applications/ask-paige/environments/preview/delivery/setup`;
const operationId = "30000000-0000-4000-8000-000000000003";

function fixture({ withSetup = true } = {}) {
  const store = new Map([["actor-1", { email, displayName: null }]]);
  const identity = {
    async verify(candidate) {
      return candidate === token ? { issuer: "test-issuer", subject: "1", email } : null;
    },
    async signIn() { return { token, lifetimeSeconds: 900 }; },
    async signOut() {},
  };
  const records = {
    async reserveAccountEmail() { return true; },
    async recordIdentity() { return "actor-1"; },
    async findIdentity(user) { return user.subject === "1" && store.has("actor-1") ? "actor-1" : null; },
    async registryApplications(actor, org, project) {
      return actor === "actor-1" && org === organization && project === "ask-paige"
        ? [{ id: "ask-paige", environments: ["preview"] }] : [];
    },
  };
  const calls = [];
  const deliverySetup = withSetup ? {
    async execute(request) {
      calls.push(request);
      const { phase, intent } = { phase: "connected", intent: request.intent };
      return {
        status: 200,
        setup: {
          contract: "paige.cloud.delivery.setup.v1",
          scope: request.scope,
          phase: intent?.action === "authorize" ? "authorization_required" : phase,
          eligibleRefs: ["refs/heads/main"],
          repository: { id: "9001", name: "customer/app", secret: "must-not-project" },
          actions: { authorize: true, connect: true, rollback: false, destroy: true },
          workflow: { yaml: "name: paige-hosted\n", reviewUrl: "https://example.test/workflow" },
          serving: { url: "https://app.example.test", commit: "a".repeat(40), operationId },
          rollback: { commit: "b".repeat(40), operationId: "40000000-0000-4000-8000-000000000004", digest: "must-not-project" },
          authorizationUrl: "https://example.test/authorize",
          internal: "must-not-project",
        },
      };
    },
  } : undefined;
  const handle = createAccountHandler({
    origin, evaluatorEmails: [email], identity, records, edgeKey, deliverySetup,
  });
  const request = (method, path, { body, signed = true } = {}) => handle({
    rawPath: path,
    requestContext: { http: { method } },
    headers: {
      origin, "content-type": "application/json", "x-paige-cloud-edge": edgeKey,
      "x-paige-viewer-ip": "192.0.2.8",
    },
    cookies: signed ? [`__Host-paige_cloud_session=${token}`] : [],
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  return { request, calls };
}

test("guided delivery setup reads and projects only the public setup fields", async () => {
  const { request, calls } = fixture();
  const response = await request("GET", setupPath);
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.contract, "paige.cloud.delivery.setup.v1");
  assert.deepEqual(body.scope, {
    organization, project: "ask-paige", application: "ask-paige", environment: "preview",
  });
  assert.deepEqual(body.repository, { id: "9001", name: "customer/app" });
  assert.deepEqual(body.actions, { authorize: true, connect: true, rollback: false });
  assert.equal(body.serving.operationId, operationId);
  assert.equal(body.rollback.commit, "b".repeat(40));
  assert.equal(body.authorizationUrl, undefined);
  assert.equal(body.internal, undefined);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].actor, "actor-1");
});

test("guided delivery setup authorizes and connects through validated intents only", async () => {
  const { request, calls } = fixture();
  const authorized = await request("POST", setupPath, { body: { action: "authorize" } });
  assert.equal(authorized.statusCode, 200);
  assert.equal(JSON.parse(authorized.body).authorizationUrl, "https://example.test/authorize");

  const connected = await request("POST", setupPath, {
    body: { action: "connect", operationId, repositoryId: "9001", ref: "refs/heads/main" },
  });
  assert.equal(connected.statusCode, 200);
  assert.deepEqual(calls.at(-1).intent, {
    action: "connect", operationId, repositoryId: "9001", ref: "refs/heads/main",
  });

  const invalid = await request("POST", setupPath, {
    body: { action: "connect", operationId, repositoryId: "9001", ref: "refs/heads/main", admin: true },
  });
  assert.equal(invalid.statusCode, 400);
});

test("guided delivery setup is fail-closed without a port, a session, or a registration", async () => {
  const unconfigured = fixture({ withSetup: false });
  assert.equal((await unconfigured.request("GET", setupPath)).statusCode, 404);

  const { request } = fixture();
  assert.equal((await request("GET", setupPath, { signed: false })).statusCode, 401);
  const foreignPath = setupPath.replace("ask-paige/applications/ask-paige", "ask-paige/applications/other-app");
  assert.equal((await request("GET", foreignPath)).statusCode, 404);
});
