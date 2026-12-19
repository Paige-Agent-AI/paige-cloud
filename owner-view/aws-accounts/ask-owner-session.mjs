// Ask PAIGE production Conversation authorizer session binding.
//
// The shared Conversation API is authorized by the dedicated Ask owner
// session cookie `__Host-ask-owner-session`, verified against the Ask
// Cognito pool/client, and mapped to the signed-in owner's Cloud account
// actor. Cloud's own `__Host-paige_cloud_session` cookie is never accepted
// here, and the verified actor must still hold the current registry
// membership for the configured production scope on every request.
import { createHmac } from "node:crypto";
import { createProductionConversationSubject, normalizeRequestCookies } from "./production-conversation-subject.mjs";

export const askOwnerSessionCookieName = "__Host-ask-owner-session";
export const askOwnerCognito = Object.freeze({
  userPoolId: "us-east-2_7GELbwTCI",
  clientId: "nckqtkqnsqs6p8dq4p344990p",
});
export const askProductionScope = Object.freeze({
  organization: "e5e8967a-215f-4716-8daa-3b6346e08c0d",
  project: "ask-paige",
  application: "ask-paige",
  environment: "production",
});
export const askProductionOrigin = "https://ask.paigeagent.ai";

// Identity configuration. Every value defaults to today's production constants so
// that omitting the environment is byte-identical to the accepted behaviour; the
// overrides exist only so an isolated staging deployment can target the staging
// Cognito pool + verified staging origin + the staging registry organization while
// production stays untouched. Each scope field independently falls back to the
// production constant, so a partially-specified staging scope still resolves safely.
export function askIdentityConfig(env = process.env) {
  const scope = Object.freeze({
    organization: env.ASK_OWNER_SCOPE_ORGANIZATION || askProductionScope.organization,
    project: env.ASK_OWNER_SCOPE_PROJECT || askProductionScope.project,
    application: env.ASK_OWNER_SCOPE_APPLICATION || askProductionScope.application,
    environment: env.ASK_OWNER_SCOPE_ENVIRONMENT || askProductionScope.environment,
  });
  return Object.freeze({
    poolId: env.ASK_OWNER_POOL_ID || askOwnerCognito.userPoolId,
    clientId: env.ASK_OWNER_CLIENT_ID || askOwnerCognito.clientId,
    origin: env.ASK_CONVERSATION_ORIGIN || askProductionOrigin,
    scope,
  });
}

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const jwtShape = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export function cookiesFromRequestEvent(event) {
  const parsed = normalizeRequestCookies(event);
  return parsed.error ? null : parsed.cookies;
}

export function createAskOwnerSessionPorts({
  verify, findIdentity, isEligible, sessionFingerprintKey,
  cookieName = askOwnerSessionCookieName,
}) {
  if (cookieName !== askOwnerSessionCookieName) {
    throw new TypeError("The Ask owner session cookie name is fixed");
  }
  if (typeof verify !== "function" || typeof findIdentity !== "function" ||
      (isEligible !== undefined && typeof isEligible !== "function") ||
      typeof sessionFingerprintKey !== "string" || Buffer.byteLength(sessionFingerprintKey) < 32) {
    throw new TypeError("Expected Ask identity ports and a session fingerprint key");
  }
  const fingerprint = token => createHmac("sha256", sessionFingerprintKey)
    .update("ask-owner-session\0" + token).digest("hex");

  function sessionToken(event) {
    const cookies = cookiesFromRequestEvent(event);
    if (!cookies) return null;
    const values = cookies.flatMap(line => line.split(";")).map(part => part.trim())
      .filter(part => part.startsWith(cookieName + "="));
    if (values.length !== 1) return null;
    const value = values[0].slice(cookieName.length + 1);
    return value.length <= 3800 && jwtShape.test(value) ? value : null;
  }

  async function resolveAccount(event) {
    const token = sessionToken(event);
    if (!token) return null;
    const user = await verify(token);
    if (!user || typeof user.email !== "string" || typeof user.subject !== "string") return null;
    const email = user.email.trim().toLowerCase();
    if (!email || (isEligible && !isEligible(email))) return null;
    const actor = await findIdentity({ issuer: user.issuer, subject: user.subject });
    return typeof actor === "string" && uuid.test(actor) ? actor : null;
  }

  return Object.freeze({
    sessionToken,
    resolveAccount,
    sessionId: token => (typeof token === "string" ? fingerprint(token) : null),
  });
}

// Compose the Ask owner session ports with the exact production Conversation
// subject authorizer. The resulting function is the REQUEST authorizer for
// the Conversation API routes (`POST /api/ask/v1/commands`, `GET /api/ask/v1/events`).
export function createAskProductionConversationAuthorizer({
  conversation, identity, isEligible, sessionFingerprintKey, readApplications, reportDenial,
}) {
  const ports = createAskOwnerSessionPorts({
    verify: identity?.verify, findIdentity: identity?.findIdentity, isEligible,
    sessionFingerprintKey,
  });
  return createProductionConversationSubject({
    ...conversation,
    resolveAccount: ports.resolveAccount,
    sessionToken: ports.sessionToken,
    readApplications,
    reportDenial,
  });
}
