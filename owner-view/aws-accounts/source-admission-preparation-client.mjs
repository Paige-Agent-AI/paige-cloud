import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";

const contract = "paige.cloud.source-admission-preparation.v1";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const segment = /^[a-z0-9][a-z0-9-]{0,47}$/;
const commit = /^[a-f0-9]{40}$/;
const digest = /^[a-f0-9]{64}$/;
const versionedFunction = /^arn:aws(?:-[a-z0-9-]+)?:lambda:[a-z0-9-]+:[0-9]{12}:function:[A-Za-z0-9_-]{1,64}:([1-9][0-9]*)$/;

function exactKeys(value, keys) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function matches(value, pattern) {
  return typeof value === "string" && pattern.test(value);
}

function requestDigest(request) {
  if (!exactKeys(request, ["actor", "scope", "operationId", "sourceCommit"]) ||
      !exactKeys(request.scope, ["organization", "project", "application", "environment"])) {
    throw new Error("Invalid source preparation request");
  }
  const { actor, operationId, sourceCommit, scope } = request;
  const { organization, project, application, environment } = scope;
  if (![actor, organization, operationId].every(id => matches(id, uuid)) ||
      ![project, application, environment].every(id => matches(id, segment)) ||
      !matches(sourceCommit, commit)) {
    throw new Error("Invalid source preparation request");
  }
  return createHash("sha256").update(JSON.stringify([
    contract, actor, organization, project, application, environment, operationId, sourceCommit
  ])).digest("hex");
}

function checkedResult(value, request) {
  if (exactKeys(value, ["status"]) && [404, 409, 503].includes(value.status)) return value;
  if (!exactKeys(value, ["status", "result"]) || value.status !== 200 ||
      !exactKeys(value.result, ["state", "operationId", "sourceCommit", "artifactSha256", "intentSha256"])) {
    throw new Error("Invalid source preparation response");
  }
  const result = value.result;
  if (result.state !== "source_intent_prepared" || result.operationId !== request.operationId ||
      result.sourceCommit !== request.sourceCommit || !matches(result.artifactSha256, digest) ||
      !matches(result.intentSha256, digest)) {
    throw new Error("Invalid source preparation response");
  }
  return value;
}

export function createSourceAdmissionPreparationClient({ functionArn, invoke }) {
  const version = typeof functionArn === "string" && versionedFunction.exec(functionArn)?.[1];
  if (!version || typeof invoke !== "function") throw new Error("An immutable source preparation worker is required");
  return {
    async prepare(request) {
      const expected = requestDigest(request);
      try {
        const response = await invoke({ functionArn, event: { contract, request } });
        if (response?.StatusCode !== 200 || response.FunctionError || response.ExecutedVersion !== version ||
            !(response.Payload instanceof Uint8Array) || response.Payload.byteLength > 1024) {
          return { status: 503 };
        }
        const envelope = JSON.parse(Buffer.from(response.Payload).toString("utf8"));
        if (!exactKeys(envelope, ["contract", "requestSha256", "result"]) || envelope.contract !== contract ||
            envelope.requestSha256 !== expected) {
          return { status: 503 };
        }
        return checkedResult(envelope.result, request);
      } catch {
        return { status: 503 };
      }
    }
  };
}

export function createSourceAdmissionPreparationWorker(preparation) {
  if (typeof preparation?.prepare !== "function") throw new Error("The protected source preparation service is required");
  return async event => {
    if (!exactKeys(event, ["contract", "request"]) || event.contract !== contract) {
      throw new Error("Invalid source preparation envelope");
    }
    const { request } = event;
    const requestSha256 = requestDigest(request);
    const result = checkedResult(await preparation.prepare(request), request);
    return { contract, requestSha256, result };
  };
}
