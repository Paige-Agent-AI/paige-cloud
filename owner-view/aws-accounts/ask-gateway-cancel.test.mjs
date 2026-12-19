import assert from "node:assert/strict";
import test from "node:test";
import { createAskConversationGateway, createAskConversationService } from "./ask-gateway.mjs";

const apiId = "hpo5v1gbtf";
const origin = "https://dexample.cloudfront.net";
const scope = { organization: "02f4a05a-6a93-4c6c-a7f2-a78ec4c0bdc7", project: "ask-paige", application: "ask-paige", environment: "production" };
const functionArn = "arn:aws:lambda:us-east-2:915087794461:function:ask-staging-gateway";
const actor = "578f5428-66fa-4ada-969e-77e4fde98a69";
const turnId = "12121212-3434-4545-8686-787878787878";
const projection = Object.values(scope).join("/");

function fixture(cancelResult = true) {
  const calls = [];
  const store = {
    listConversations: async () => [],
    readAskConversation: async () => null,
    requestCancel: async (args) => { calls.push(args); return cancelResult; },
  };
  const service = createAskConversationService(store);
  const gateway = createAskConversationGateway({ apiId, origin, scope, functionArn, service, send: async () => ({}) });
  const event = (body) => ({
    version: "2.0",
    routeKey: "POST /api/ask/v1/commands",
    rawPath: "/api/ask/v1/commands",
    headers: { "content-type": "application/json", "x-paige-cloud-hosted-origin": origin, origin },
    requestContext: {
      apiId, domainName: `${apiId}.execute-api.us-east-2.amazonaws.com`, stage: "$default",
      routeKey: "POST /api/ask/v1/commands",
      http: { method: "POST" },
      authorizer: { lambda: { productionScope: projection, productionActor: actor, productionSession: "a".repeat(64) } },
    },
    body: JSON.stringify(body),
  });
  const execution = { functionVersion: "1", invokedFunctionArn: `${functionArn}:1` };
  return { calls, gateway, event, execution };
}

test("ask_cancel reaches the shared store requestCancel with the verified actor", async () => {
  const { calls, gateway, event, execution } = fixture(true);
  const res = await gateway(event({ command: "ask_cancel", args: { turnId } }), execution);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), { cancelled: true });
  assert.deepEqual(calls, [{ turnId, actor }]);
});

test("completion-first cancellation reports cancelled false honestly", async () => {
  const { gateway, event, execution } = fixture(false);
  const res = await gateway(event({ command: "ask_cancel", args: { turnId } }), execution);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), { cancelled: false });
});

test("malformed cancel commands are rejected before reaching the store", async () => {
  const { calls, gateway, event, execution } = fixture(true);
  for (const body of [
    { command: "ask_cancel", args: {} },
    { command: "ask_cancel", args: { turnId: "not-a-uuid" } },
    { command: "ask_cancel", args: { turnId, extra: 1 } },
  ]) {
    const res = await gateway(event(body), execution);
    assert.equal(res.statusCode, 400);
  }
  assert.deepEqual(calls, []);
});


