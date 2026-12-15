import { Buffer } from "node:buffer";

const contract = "paige.cloud.trust-reviewer-appointment.v1";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const segment = /^[a-z0-9][a-z0-9-]{0,47}$/;
const versionedFunction = /^arn:aws(?:-[a-z0-9-]+)?:lambda:[a-z0-9-]+:[0-9]{12}:function:[A-Za-z0-9_-]{1,64}:([1-9][0-9]*)$/;

export class SourceReviewerAppointmentUnknown extends Error {
  constructor() { super("Trust appointment result unavailable"); }
}

function exactKeys(object, keys) {
  return object !== null && typeof object === "object" && !Array.isArray(object) &&
    Object.keys(object).length === keys.length && keys.every(key => Object.hasOwn(object, key));
}

function validIntent(intent) {
  return exactKeys(intent, ["actor", "scope", "action", "reviewer", "expectedVersion"]) &&
    typeof intent.actor === "string" && uuid.test(intent.actor) &&
    typeof intent.reviewer === "string" && uuid.test(intent.reviewer) && intent.actor !== intent.reviewer &&
    ["appoint", "withdraw"].includes(intent.action) &&
    Number.isSafeInteger(intent.expectedVersion) && intent.expectedVersion >= 0 &&
    intent.expectedVersion < Number.MAX_SAFE_INTEGER &&
    exactKeys(intent.scope, ["organization", "project", "application", "environment"]) &&
    typeof intent.scope.organization === "string" && uuid.test(intent.scope.organization) &&
    [intent.scope.project, intent.scope.application, intent.scope.environment]
      .every(value => typeof value === "string" && segment.test(value));
}

function checkResult(result, expectedVersion) {
  if (result === null) return null;
  if (exactKeys(result, ["error"]) && result.error === "reviewer_appointment_changed") return result;
  if (exactKeys(result, ["version"]) && result.version === expectedVersion + 1) return result;
  throw new Error("Invalid Trust appointment result");
}

export function createSourceReviewerAppointment({ functionArn, invoke }) {
  const pinned = typeof functionArn === "string" && versionedFunction.exec(functionArn);
  if (!pinned || typeof invoke !== "function") throw new Error("A qualified immutable Trust appointment worker is required");
  return async intent => {
    if (!validIntent(intent)) throw new Error("Invalid Trust appointment intent");
    try {
      const evidence = await invoke({ functionArn, event: { contract, intent } });
      if (evidence?.StatusCode !== 200 || evidence.FunctionError || evidence.ExecutedVersion !== pinned[1] ||
          !(evidence.Payload instanceof Uint8Array) || evidence.Payload.byteLength > 2048) {
        throw new Error("Trust appointment result unavailable");
      }
      const response = JSON.parse(Buffer.from(evidence.Payload).toString("utf8"));
      if (!exactKeys(response, ["contract", "result"]) || response.contract !== contract) {
        throw new Error("Trust appointment contract mismatch");
      }
      return checkResult(response.result, intent.expectedVersion);
    } catch {
      // A timeout or bad reply does not tell us whether the database committed.
      throw new SourceReviewerAppointmentUnknown();
    }
  };
}

export function createSourceReviewerAppointmentWorker(executeStatement) {
  return async event => {
    if (!exactKeys(event, ["contract", "intent"]) || event.contract !== contract || !validIntent(event.intent)) {
      throw new Error("Invalid Trust appointment envelope");
    }
    const { actor, scope, action, reviewer, expectedVersion } = event.intent;
    const sql = `SELECT CAST(cloud_accounts.change_source_reviewer_appointment(
      CAST(:actor AS uuid), CAST(:organization AS uuid), :project, :application, :environment,
      CAST(:reviewer AS uuid), :action, CAST(:expected AS bigint)) AS text)`;
    const parameters = Object.entries({ actor, ...scope, reviewer, action, expected: String(expectedVersion) })
      .map(([name, stringValue]) => ({ name, value: { stringValue } }));
    const { records } = await executeStatement({ sql, parameters });
    if (!Array.isArray(records) || records.length !== 1 || !Array.isArray(records[0]) || records[0].length !== 1) {
      throw new Error("Invalid Trust database reply");
    }
    const [field] = records[0];
    const result = field?.isNull === true ? null
      : typeof field?.stringValue === "string" && field.stringValue.length <= 512 ? JSON.parse(field.stringValue)
      : undefined;
    return { contract, result: checkResult(result, expectedVersion) };
  };
}
