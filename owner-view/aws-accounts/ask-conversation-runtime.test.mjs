import assert from "node:assert/strict";
import test from "node:test";
import {
  askConversationRuntimeOrigin, askConversationRuntimeScope, createAskConversationRuntime,
} from "./ask-conversation-runtime.mjs";
import { askProductionScope } from "./ask-owner-session.mjs";

const env = {
  ASK_CONVERSATION_API_ID: "wplibf7fj2",
  ASK_CONVERSATION_FUNCTION_ARN: "arn:aws:lambda:us-east-2:915087794461:function:paige-cloud-ask-conversation",
  CLOUD_DB_CLUSTER_ARN: "arn:aws:rds:us-east-2:915087794461:cluster:paige-cloud-customer-zero-accounts-accountdatabase-95f41wwjgbne",
  CLOUD_DB_RUNTIME_SECRET_ARN: "arn:aws:secretsmanager:us-east-2:915087794461:secret:runtime",
  CLOUD_DB_NAME: "paige_cloud",
};

test("the Ask runtime pins the owner production scope and origin", () => {
  assert.deepEqual(askConversationRuntimeScope, askProductionScope);
  assert.equal(askConversationRuntimeOrigin, "https://ask.paigeagent.ai");
});

test("the Ask runtime wires the identity store, gateway and optional inference port", async () => {
  const calls = [];
  let gatewayOptions;
  const handler = createAskConversationRuntime({
    env: { ...env, ASK_INFERENCE_FUNCTION_NAME: "paige-ask-inference" },
    dependencies: {
      createDataApiExecutor: input => {
        calls.push(["executor", input]);
        return async (sql, params) => {
          calls.push(["execute", sql, params]);
          return null;
        };
      },
      createAskConversationStore: input => {
        calls.push(["store", input]);
        return { listConversations: async () => [], readAskConversation: async () => null };
      },
      createAskConversationService: store => {
        calls.push(["service", store]);
        return { listConversations: store.listConversations, readConversation: async () => null,
          findAssistantTurn: async () => null };
      },
      createAskConversationGateway: options => {
        gatewayOptions = options;
        return async () => ({ statusCode: 200, body: "[]" });
      },
      createAskLambdaSendPort: input => {
        calls.push(["sendPort", input.functionName]);
        return async ({ event, idempotencyKey, signal }) => {
          assert.ok(signal instanceof AbortSignal || signal === undefined || typeof signal.aborted === "boolean");
          return { statusCode: 202, payload: { chat_id: "11111111-1111-4111-8111-111111111111",
            turn_id: "22222222-2222-4222-8222-222222222222" } };
        };
      },
      lambdaClient: { send: async command => {
        calls.push(["lambda", command.constructor.name]);
        return { Payload: Buffer.from("{}") };
      } },
    },
  });
  assert.equal(typeof handler, "function");
  assert.deepEqual(calls.map(([kind]) => kind), ["executor", "store", "service", "sendPort"]);
  assert.equal(gatewayOptions.apiId, "wplibf7fj2");
  assert.equal(gatewayOptions.origin, askConversationRuntimeOrigin);
  assert.equal(gatewayOptions.functionArn, env.ASK_CONVERSATION_FUNCTION_ARN);
  assert.deepEqual(gatewayOptions.scope, askConversationRuntimeScope);
  assert.equal(typeof gatewayOptions.send, "function");
  const result = await gatewayOptions.send({
    event: { body: "{}" }, actor: "a",
    idempotencyKey: "key", chatId: null, message: "Hi",
  });
  assert.equal(result.statusCode, 202);
});

test("the Ask runtime fails closed without inference when no function is configured and on incomplete env", async () => {
  let gatewayOptions;
  createAskConversationRuntime({
    env,
    dependencies: {
      createDataApiExecutor: () => async () => null,
      createAskConversationStore: () => ({ listConversations: async () => [], readAskConversation: async () => null }),
      createAskConversationService: store => ({ ...store, findAssistantTurn: async () => null }),
      createAskConversationGateway: options => {
        gatewayOptions = options;
        return async () => ({ statusCode: 200, body: "[]" });
      },
    },
  });
  assert.equal(gatewayOptions.send, undefined);
  assert.throws(() => createAskConversationRuntime({ env: { ...env, ASK_CONVERSATION_API_ID: "" } }),
    /configuration is incomplete/);
  void askConversationRuntimeOrigin;
});
