// Bounded, idempotent Aurora resume handling for shared-service storage.
//
// A Serverless v2 cluster auto-pausing at 0 ACU rejects the first statement
// with DatabaseResumingException. The statement was never executed in that
// case, so retrying it is safe; every retry target is idempotent by operation
// id or by an identity-scoped reservation. Retries are bounded and only that
// exact error name is retried.
import { ExecuteStatementCommand, RDSDataClient } from "@aws-sdk/client-rds-data";

const defaultAttempts = 5;
const defaultBaseDelayMs = 150;
const defaultMaxDelayMs = 2_000;

export function isDatabaseResuming(error) {
  return error?.name === "DatabaseResumingException";
}

export function createDataApiExecutor({
  resourceArn, secretArn, database, client = new RDSDataClient({}),
  attempts = defaultAttempts, baseDelayMs = defaultBaseDelayMs, maxDelayMs = defaultMaxDelayMs,
  wait = ms => new Promise(resolve => setTimeout(resolve, ms)),
}) {
  if (typeof resourceArn !== "string" || !resourceArn || typeof secretArn !== "string" || !secretArn ||
      typeof database !== "string" || !database) {
    throw new TypeError("Expected the managed accounts database connection");
  }
  if (!Number.isInteger(attempts) || attempts < 1 || attempts > 8) {
    throw new TypeError("Bounded resume retry attempts are required");
  }

  function parameterValue(value) {
    if (value === null || value === undefined) return { isNull: true };
    if (typeof value === "boolean") return { booleanValue: value };
    if (typeof value === "number" && Number.isSafeInteger(value)) return { longValue: value };
    if (typeof value === "object") return { stringValue: JSON.stringify(value) };
    return { stringValue: String(value) };
  }

  return async function execute(sql, params = {}) {
    const parameters = Object.entries(params).map(([name, value]) => ({ name, value: parameterValue(value) }));
    for (let attempt = 0; ; attempt += 1) {
      try {
        const response = await client.send(new ExecuteStatementCommand({
          resourceArn, secretArn, database, sql, parameters,
        }));
        const field = response.records?.[0]?.[0];
        if (!field) return undefined;
        if (field.isNull === true) return null;
        if (field.stringValue !== undefined) return field.stringValue;
        if (field.booleanValue !== undefined) return field.booleanValue;
        if (field.longValue !== undefined) return Number(field.longValue);
        return field;
      } catch (error) {
        if (!isDatabaseResuming(error) || attempt + 1 >= attempts) throw error;
        await wait(Math.min(maxDelayMs, baseDelayMs * 2 ** attempt));
      }
    }
  };
}

export function askConversationStoreFromEnv(env = process.env, dependencies = {}) {
  const resourceArn = env.CLOUD_DB_CLUSTER_ARN;
  const secretArn = env.CLOUD_ASK_DB_SECRET_ARN ?? env.CLOUD_DB_RUNTIME_SECRET_ARN;
  const database = env.CLOUD_DB_NAME ?? "paige_cloud";
  const execute = createDataApiExecutor({ resourceArn, secretArn, database, ...dependencies });
  return { execute };
}
