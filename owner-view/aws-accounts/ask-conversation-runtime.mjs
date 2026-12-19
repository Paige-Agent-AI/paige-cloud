// AWS entry point for the shared Ask PAIGE Conversation API gateway.
//
// The gateway is the Cloud-owned half of the hosted Ask conversation contract.
// It is authorized by the dedicated Ask owner session authorizer and serves
// chat_list, chat_select, ask_status, ask_receipts, ask_send and the finite SSE
// terminal page/reconnect. Durable storage is the identity-scoped `cloud_ask`
// adapter; Ask provider execution is delegated to the separately owned Ask
// inference Lambda when `ASK_INFERENCE_FUNCTION_NAME` is configured.
import { LambdaClient, InvokeCommand } from "@aws-sdk/client-lambda";
import {
  createAskConversationGateway, createAskConversationService, createAskLambdaSendPort,
} from "./ask-gateway.mjs";
import { createAskConversationStore } from "./ask-conversation-store.mjs";
import { createDataApiExecutor } from "./ask-conversation-store-aws.mjs";
import { askIdentityConfig } from "./ask-owner-session.mjs";

export const askConversationRuntimeOrigin = "https://ask.paigeagent.ai";
export const askConversationRuntimeScope = Object.freeze({
  organization: "e5e8967a-215f-4716-8daa-3b6346e08c0d",
  project: "ask-paige",
  application: "ask-paige",
  environment: "production",
});

export function createAskConversationRuntime({ env = process.env, dependencies = {} } = {}) {
  const apiId = env.ASK_CONVERSATION_API_ID;
  const cfg = askIdentityConfig(env);
  const origin = env.ASK_CONVERSATION_ORIGIN || cfg.origin;
  const functionArn = env.ASK_CONVERSATION_FUNCTION_ARN;
  const clusterArn = env.CLOUD_DB_CLUSTER_ARN;
  const secretArn = env.CLOUD_ASK_DB_SECRET_ARN ?? env.CLOUD_DB_RUNTIME_SECRET_ARN;
  const database = env.CLOUD_DB_NAME || "paige_cloud";
  const inferenceFunction = env.ASK_INFERENCE_FUNCTION_NAME;
  if (!apiId || !functionArn || !clusterArn || !secretArn || !database) {
    throw new TypeError("The Ask Conversation runtime configuration is incomplete");
  }
  const makeExecutor = dependencies.createDataApiExecutor ?? createDataApiExecutor;
  const makeStore = dependencies.createAskConversationStore ?? createAskConversationStore;
  const makeService = dependencies.createAskConversationService ?? createAskConversationService;
  const makeGateway = dependencies.createAskConversationGateway ?? createAskConversationGateway;
  const makeSendPort = dependencies.createAskLambdaSendPort ?? createAskLambdaSendPort;

  const execute = makeExecutor({ resourceArn: clusterArn, secretArn, database });
  const store = makeStore({ execute });
  const service = makeService(store);
  let send;
  if (typeof inferenceFunction === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(inferenceFunction)) {
    const client = dependencies.lambdaClient ?? new LambdaClient({ maxAttempts: 1 });
    if (typeof client.send !== "function") throw new TypeError("Expected the Ask inference Lambda client");
    send = makeSendPort({
      functionName: inferenceFunction,
      invoke: async request => {
        if (typeof request.FunctionName !== "string" || request.FunctionName !== inferenceFunction ||
            request.InvocationType !== "RequestResponse" || !request.Payload) {
          throw new Error("Invalid Ask inference invocation");
        }
        const response = await client.send(new InvokeCommand({
          FunctionName: inferenceFunction,
          InvocationType: "RequestResponse",
          Payload: request.Payload,
        }));
        return { FunctionError: response?.FunctionError, Payload: response?.Payload };
      },
    });
  }
  return makeGateway({
    apiId, origin, scope: cfg.scope, functionArn, service,
    ...(send === undefined ? {} : { send }),
  });
}

let configured;
export async function handler(event, context) {
  try {
    configured ??= createAskConversationRuntime();
    return await configured(event, context);
  } catch (error) {
    console.warn(JSON.stringify({
      event: "ask_conversation_runtime_failed",
      error: typeof error?.name === "string" ? error.name : "Error",
    }));
    return {
      statusCode: 503,
      headers: {
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "content-type": "application/json; charset=utf-8",
      },
      body: JSON.stringify({ error: "conversation_service_unavailable" }),
    };
  }
}
