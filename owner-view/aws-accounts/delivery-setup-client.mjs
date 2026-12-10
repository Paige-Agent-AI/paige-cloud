import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";

// Protected delivery-setup port client, following the established
// source-admission client pattern: the Accounts Lambda delegates the
// guided deployment setup decision to an immutable protected worker
// (project-administrator authority, repository binding, Work receipt
// publication) and admits only exact, scope-bound responses. Without a
// configured worker the route stays unmounted and fails closed.

const contract = "paige.cloud.delivery-setup.invoke.v1";
const setupContract = "paige.cloud.delivery.setup.v1";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const segment = /^[a-z0-9][a-z0-9-]{0,47}$/;
const versionedFunction = /^arn:aws(?:-[a-z0-9-]+)?:lambda:[a-z0-9-]+:[0-9]{12}:function:[A-Za-z0-9_-]{1,64}:([1-9][0-9]*)$/;

function exactKeys(value, keys) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

const intentKeysByAction = {
  authorize: ["action"],
  connect: ["action", "operationId", "repositoryId", "ref"],
  rollback: ["action", "operationId", "expectedOperation", "targetOperationId"],
};

function validIntent(intent) {
  // null is the valid read (GET) case: no intent is sent.
  if (intent === null) return true;
  if (!intent || typeof intent !== "object" || Array.isArray(intent)) return false;
  const keys = intentKeysByAction[intent.action];
  return Boolean(keys) && exactKeys(intent, keys);
}

function requestDigest(request) {
  if (!exactKeys(request, ["actor", "scope", "intent"]) ||
      !exactKeys(request.scope, ["organization", "project", "application", "environment"]) ||
      typeof request.actor !== "string" || !request.actor ||
      !validIntent(request.intent)) {
    throw new Error("Invalid delivery setup request");
  }
  const { actor, scope, intent } = request;
  if (!uuid.test(scope.organization) ||
      ![scope.project, scope.application, scope.environment].every(value => segment.test(value))) {
    throw new Error("Invalid delivery setup scope");
  }
  return createHash("sha256").update(JSON.stringify([contract, actor, scope, intent])).digest("hex");
}

function checkedResult(value, request) {
  if (!value || typeof value !== "object" || !Number.isInteger(value.status)) return { status: 503 };
  if ([404, 409, 503].includes(value.status)) return value;
  if (value.status !== 200 || !exactKeys(value, ["status", "setup"]) ||
      value.setup?.contract !== setupContract ||
      !Object.entries(request.scope).every(([key, scopeValue]) => value.setup.scope?.[key] === scopeValue)) {
    return { status: 503 };
  }
  return value;
}

export function createDeliverySetupClient({ functionArn, invoke }) {
  const version = typeof functionArn === "string" && versionedFunction.exec(functionArn)?.[1];
  if (!version || typeof invoke !== "function") throw new Error("An immutable delivery setup worker is required");
  return {
    async execute({ actor, scope, intent, revalidate }) {
      const request = { actor, scope, intent: intent ?? null };
      const expected = requestDigest(request);
      if (revalidate && !await revalidate()) return { status: 404 };
      try {
        const response = await invoke({ functionArn, event: { contract, request } });
        if (response?.StatusCode !== 200 || response.FunctionError || response.ExecutedVersion !== version ||
            !(response.Payload instanceof Uint8Array) || response.Payload.byteLength > 64 * 1024) {
          return { status: 503 };
        }
        const envelope = JSON.parse(Buffer.from(response.Payload).toString("utf8"));
        if (!exactKeys(envelope, ["contract", "requestSha256", "result"]) || envelope.contract !== contract ||
            envelope.requestSha256 !== expected) {
          return { status: 503 };
        }
        if (revalidate && !await revalidate()) return { status: 404 };
        return checkedResult(envelope.result, request);
      } catch {
        return { status: 503 };
      }
    },
  };
}

// The worker wraps a protected service that owns project-administrator
// authority. The deployment MUST inject revalidateEffect: a function that
// re-derives that authority from protected records at effect time (called
// by the service through the revalidate callback before any mutation).
// There is deliberately no always-true fallback: a client/handler
// re-check around the invoke can only gate the response, it cannot undo
// an effect committed inside the worker, so effect-time re-derivation
// inside the worker is a construction requirement, not an option.
export function createDeliverySetupWorker(service, { revalidateEffect } = {}) {
  if (typeof service?.execute !== "function") throw new Error("The protected delivery setup service is required");
  if (typeof revalidateEffect !== "function") {
    throw new Error("The protected delivery setup worker requires effect-time revalidation");
  }
  return async event => {
    if (!exactKeys(event, ["contract", "request"]) || event.contract !== contract) {
      throw new Error("Invalid delivery setup envelope");
    }
    const { request } = event;
    const requestSha256 = requestDigest(request);
    const revalidate = async () => {
      try {
        return await revalidateEffect(request) === true;
      } catch {
        return false;
      }
    };
    // The wrapper itself enforces effect-time authority before delegating:
    // a service that ignores the revalidate callback still cannot mutate
    // on a non-null (mutating) intent when re-derivation denies.
    if (request.intent !== null && !await revalidate()) {
      return { contract, requestSha256, result: { status: 404 } };
    }
    const result = checkedResult(await service.execute({ ...request, revalidate }), request);
    return { contract, requestSha256, result };
  };
}
