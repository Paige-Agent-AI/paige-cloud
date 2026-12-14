const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const digest = /^[a-f0-9]{64}$/;
const reference = /^[A-Za-z0-9][a-zA-Z0-9_.:/@-]{0,127}$/;
const query = "SELECT private.run_verified_production_conversation_send_v1(CAST(:actor AS uuid)," +
  "CAST(:organization AS uuid),:project,:application,:environment,:session," +
  "CAST(:expires AS timestamptz),CAST(:input AS jsonb))::text AS result;";

export function createProductionConversationWriteAccess({ resourceArn, secretArn, selection, readServing, executeStatement, clock = Date.now }) {
  const cluster = /^arn:aws:rds:us-east-2:([0-9]{12}):cluster:[a-z0-9-]+$/.exec(resourceArn ?? "");
  const credential = /^arn:aws:secretsmanager:us-east-2:([0-9]{12}):secret:paige-cloud\/production-conversation-send-[A-Za-z0-9]{6}$/.exec(secretArn ?? "");
  if (!cluster || !credential || cluster[1] !== credential[1] || !reference.test(selection?.model ?? "") ||
      !reference.test(selection.servingRelease ?? "") || !reference.test(selection.contractRevision ?? "") ||
      !digest.test(selection.artifactDigest ?? "") || typeof readServing !== "function" || typeof executeStatement !== "function") {
    throw new TypeError("Expected the dedicated production send credential and qualified Model Fabric selection");
  }
  const selected = Object.freeze({ ...selection });

  async function current({ scope, actorId, sessionId, expiresAt }, signal) {
    if (signal.aborted || scope?.environment !== "production" || !uuid.test(actorId ?? "") ||
        !digest.test(sessionId ?? "") || !Number.isSafeInteger(expiresAt) || expiresAt <= clock()) return null;
    const live = await readServing({ scope, actorId, sessionId }, signal);
    if (signal.aborted || expiresAt <= clock() || live?.provider !== "paige_cloud" || live.fallback !== false ||
        live.eligible !== true || live.conversationMounted !== true || live.actorId !== actorId ||
        live.sessionId !== sessionId || live.tenantId !== scope.organization ||
        live.scope?.organization !== scope.organization || live.scope.project !== scope.project ||
        live.scope.application !== scope.application || live.scope.environment !== scope.environment ||
        live.model !== selected.model || live.artifactDigest !== selected.artifactDigest ||
        live.servingRelease !== selected.servingRelease || live.contractRevision !== selected.contractRevision ||
        !Number.isSafeInteger(live.expiresAt) || live.expiresAt <= clock() ||
        !Number.isSafeInteger(live.contextBytes) || live.contextBytes < 1 ||
        !Number.isSafeInteger(live.codingTier) || live.codingTier < 0 || typeof live.tools !== "boolean") return null;
    return live;
  }

  return Object.freeze({
    async status(context, signal) {
      const live = await current(context, signal);
      if (!live) return null;
      return { gateways: [{ gateway: "paige_cloud", label: "PAIGE Cloud", reachable: true, authenticated: true,
        catalog_count: 1, detail: "Ready", rank: 1 }],
      catalog: [{ id: live.model, gateway: "paige_cloud", coding_tier: live.codingTier,
        tools: live.tools, context_bytes: live.contextBytes }], selection: "auto", manual_pin: null,
      openrouter_connected: false };
    },
    async send(context, input, signal) {
      const live = await current(context, signal);
      if (!live || Buffer.byteLength(input.message) > live.contextBytes) return null;
      const { scope, actorId, sessionId, expiresAt } = context;
      const until = Math.min(live.expiresAt, expiresAt);
      if (until <= clock() || signal.aborted) return null;
      const parameters = { actor: actorId, organization: scope.organization, project: scope.project,
        application: scope.application, environment: scope.environment, session: sessionId,
        expires: new Date(until).toISOString(), input: JSON.stringify(input) };
      const response = await executeStatement({ resourceArn, secretArn, database: "paige_cloud", sql: query,
        formatRecordsAs: "JSON", parameters: Object.entries(parameters).map(([name,stringValue]) => ({ name, value: { stringValue } })),
      }, signal);
      signal.throwIfAborted();
      const rows = JSON.parse(response.formattedRecords);
      if (!Array.isArray(rows) || rows.length !== 1 || Object.keys(rows[0] ?? {}).length !== 1) {
        throw new Error("Unexpected production Conversation intake response");
      }
      const value = rows[0]?.result;
      if (value === null) return null;
      const accepted = typeof value === "string" ? JSON.parse(value) : null;
      if (![accepted?.chat_id, accepted?.turn_id, accepted?.work?.workId].every(id => typeof id === "string" && uuid.test(id)) ||
          accepted.work.requestId !== accepted.turn_id ||
          typeof accepted.replayed !== "boolean") throw new Error("Unverified original Conversation Work receipt");
      return accepted;
    },
  });
}
