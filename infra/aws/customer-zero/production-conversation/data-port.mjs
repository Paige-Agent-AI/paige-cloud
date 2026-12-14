const query = "SELECT private.run_verified_production_conversation_reads_v1(:operation,CAST(:actor AS uuid)," +
  "CAST(:organization AS uuid),:project,:application,:environment,:session," +
  "CAST(:expires AS timestamptz),CAST(:input AS jsonb))::text AS result;";
const operations = new Set(["verify_subject", "chat_list", "chat_select", "read_work", "read_page"]);

export function createProductionConversationDataPort({ resourceArn, secretArn, executeStatement }) {
  const cluster = /^arn:aws:rds:us-east-2:([0-9]{12}):cluster:[a-z0-9-]+$/.exec(resourceArn ?? "");
  const credential = /^arn:aws:secretsmanager:us-east-2:([0-9]{12}):secret:paige-cloud\/production-conversation-read-[A-Za-z0-9]{6}$/.exec(secretArn ?? "");
  if (!cluster || !credential || cluster[1] !== credential[1] || typeof executeStatement !== "function") {
    throw new TypeError("Expected the authorized primary and dedicated production Conversation credential");
  }
  return async function nativeRead({ scope, actorId, sessionId, expiresAt }, operation, input, signal) {
    if (scope?.environment !== "production" || !operations.has(operation) ||
        !Number.isSafeInteger(expiresAt) || signal.aborted) return null;
    const bindings = { operation, actor: actorId, organization: scope.organization, project: scope.project,
      application: scope.application, environment: scope.environment, session: sessionId,
      expires: new Date(expiresAt).toISOString(), input: JSON.stringify(input) };
    const result = await executeStatement({
      resourceArn, secretArn, database: "paige_cloud", sql: query, formatRecordsAs: "JSON",
      parameters: Object.entries(bindings).map(([name, stringValue]) => ({ name, value: { stringValue } })),
    }, signal);
    signal.throwIfAborted();
    if (typeof result?.formattedRecords !== "string") throw new Error("Missing production Conversation result");
    const rows = JSON.parse(result.formattedRecords);
    if (!Array.isArray(rows) || rows.length !== 1 || Object.keys(rows[0] ?? {}).length !== 1) {
      throw new Error("Unexpected production Conversation record");
    }
    const value = rows[0]?.result;
    if (value === null) return null;
    if (typeof value !== "string") throw new Error("Unexpected production Conversation result type");
    return JSON.parse(value);
  };
}
