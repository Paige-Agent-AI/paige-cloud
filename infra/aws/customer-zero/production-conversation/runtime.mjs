import { ExecuteStatementCommand, RDSDataClient } from "@aws-sdk/client-rds-data";
import { createProductionConversationDataPort } from "./data-port.mjs";
import { createProductionConversationGateway } from "./gateway.mjs";

const region = "us-east-2";
const data = new RDSDataClient({ region, endpoint: "https://rds-data." + region + ".amazonaws.com", maxAttempts: 1 });
let invoke;

function configure() {
  const env = process.env;
  const nativeRead = createProductionConversationDataPort({
    resourceArn: env.CONVERSATION_CLUSTER_ARN, secretArn: env.CONVERSATION_READ_SECRET_ARN,
    async executeStatement(request, signal) {
      const response = await data.send(new ExecuteStatementCommand(request), { abortSignal: signal });
      if (response.$metadata?.attempts !== 1) throw new Error("Unverified production Conversation read attempt");
      return response;
    },
  });
  return createProductionConversationGateway({
    apiId: env.CONVERSATION_API_ID, origin: env.CONVERSATION_APP_ORIGIN, functionArn: env.CONVERSATION_FUNCTION_ARN,
    scope: { organization: env.CONVERSATION_ORGANIZATION, project: env.CONVERSATION_PROJECT,
      application: env.CONVERSATION_APPLICATION, environment: "production" },
    nativeRead,
  });
}

export async function handler(event, context) {
  try {
    invoke ??= configure();
    return await invoke(event, context);
  } catch {
    return { statusCode: 503, headers: { "cache-control": "private, no-store",
      "content-type": "application/json; charset=utf-8" }, body: '{"error":"conversation_service_unavailable"}' };
  }
}
