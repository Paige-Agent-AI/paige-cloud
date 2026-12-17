import { createHmac } from "node:crypto";
import { hostedAppScopeMatches, parseHostedAppScope } from "./hosted-app-config.mjs";

// Binding from the original Accounts service to the hosted-application
// ports. The host supplies the same identity/records interfaces the
// Accounts handler already uses (verify a session token, find the bound
// account, list registry applications) plus its account eligibility
// policy. Nothing about a specific application, account or scope is
// embedded here: admission is decided from the signed-in account's
// current registry grants for the configured scope on every request.

export const accountsSessionCookieName = "__Host-paige_cloud_session";
const jwtShape = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export function sessionTokenFromRequest(request, cookieName = accountsSessionCookieName) {
  const header = typeof request?.headers?.get === "function" ? request.headers.get("cookie") : null;
  if (typeof header !== "string" || !header) return null;
  const values = header.split(";").map(part => part.trim())
    .filter(part => part.startsWith(cookieName + "="))
    .map(part => part.slice(cookieName.length + 1));
  if (values.length !== 1) return null;
  const [value] = values;
  return value.length <= 3800 && jwtShape.test(value) ? value : null;
}

export function createAccountsSessionResolver({
  verify, findIdentity, isEligible, listApplications, sessionFingerprintKey, cookieName,
}) {
  if (![verify, findIdentity].every(port => typeof port === "function") ||
      (isEligible !== undefined && typeof isEligible !== "function") ||
      (listApplications !== undefined && typeof listApplications !== "function") ||
      typeof sessionFingerprintKey !== "string" || Buffer.byteLength(sessionFingerprintKey) < 32) {
    throw new TypeError("Expected Accounts identity ports and a session fingerprint key");
  }
  const fingerprint = token => createHmac("sha256", sessionFingerprintKey)
    .update("hosted-session\0" + token).digest("hex");

  return async function resolveSession(request, scopeInput) {
    const scope = parseHostedAppScope(scopeInput);
    const token = sessionTokenFromRequest(request, cookieName);
    if (!token) return null;
    const user = await verify(token);
    const email = typeof user?.email === "string" ? user.email.trim().toLowerCase() : "";
    if (!email || (isEligible && !isEligible(email))) return null;
    const actorId = await findIdentity(user);
    if (typeof actorId !== "string" || !actorId) return null;
    if (listApplications) {
      const apps = await listApplications(actorId, scope.organization, scope.project);
      const admitted = Array.isArray(apps) && apps.some(app => app?.id === scope.application &&
        Array.isArray(app.environments) && app.environments.includes(scope.environment));
      if (!admitted) return null;
    }
    const signal = request?.signal instanceof AbortSignal
      ? request.signal
      : AbortSignal.timeout(30_000);
    if (signal.aborted) return null;
    return Object.freeze({ scope, actorId, sessionId: fingerprint(token), signal });
  };
}

// Serving resolution composes the Accounts session with the current
// release pin from the protected release store. Withdrawing the pin or
// the registry grant withholds the application and its API together.
export function createAccountsServingResolver({ resolveSession, readServingPin }) {
  if (typeof resolveSession !== "function" || typeof readServingPin !== "function") {
    throw new TypeError("Expected an Accounts session resolver and a serving pin reader");
  }
  return async function resolveServing(request, scopeInput) {
    const scope = parseHostedAppScope(scopeInput);
    const session = await resolveSession(request, scope);
    if (!session || !hostedAppScopeMatches(session.scope, scope)) return null;
    const pin = await readServingPin(scope);
    const artifactOperationId = pin?.artifactOperationId ?? pin?.operationId;
    if (!pin || !hostedAppScopeMatches(pin.scope, scope) ||
        typeof pin.operationId !== "string" || !pin.operationId ||
        typeof artifactOperationId !== "string" || !artifactOperationId ||
        typeof pin.repositoryId !== "string" || !pin.repositoryId ||
        typeof pin.revision !== "string" || !pin.revision ||
        typeof pin.manifestDigest !== "string" || !pin.manifestDigest) return null;
    return Object.freeze({
      scope, sessionId: session.sessionId, operationId: pin.operationId, artifactOperationId,
      repositoryId: pin.repositoryId, revision: pin.revision, manifestDigest: pin.manifestDigest,
    });
  };
}
