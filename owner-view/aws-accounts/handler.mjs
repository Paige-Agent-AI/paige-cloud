import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { developerCapabilities, developerCapabilitiesPath } from "./developer-capabilities.mjs";
import { environmentServiceCatalog } from "./service-catalog.mjs";
import { maxPreviewRequestBytes } from "./private-preview-release.mjs";
import { previewAgentHeader } from "./private-preview-agent.mjs";
import { engineeringAgentHeader, engineeringAgentId } from "./engineering-agent.mjs";
import { isEngineeringAgentPublicKey } from "./engineering-agent-renewal.mjs";

const prefix = "/api/cloud/auth";
const registryPath = /^\/api\/cloud\/v1\/organizations\/([a-fA-F0-9-]{36})\/projects(?:\/([a-z0-9][a-z0-9-]{0,47})\/applications)?$/;
const workloadPath = /^\/api\/cloud\/v1\/organizations\/([a-f0-9-]{36})\/projects\/([a-z0-9][a-z0-9-]{0,47})\/applications\/([a-z0-9][a-z0-9-]{0,47})\/environments\/([a-z0-9][a-z0-9-]{0,47})\/(inspection|configuration|published-releases|repository-binding|source-admission\/prepare|services|engineering-agents)(?:\/revisions\/([1-9][0-9]{0,9})|\/([a-f0-9-]{36}))?$/;
const engineeringAgentConnectionPath = /^\/api\/cloud\/v1\/organizations\/([a-f0-9-]{36})\/projects\/([a-z0-9][a-z0-9-]{0,47})\/applications\/([a-z0-9][a-z0-9-]{0,47})\/environments\/([a-z0-9][a-z0-9-]{0,47})\/engineering-agent-connections(?:\/([a-f0-9-]{36})(\/token)?)?$/;
const deliverySetupPath = /^\/api\/cloud\/v1\/organizations\/([a-f0-9-]{36})\/projects\/([a-z0-9][a-z0-9-]{0,47})\/applications\/([a-z0-9][a-z0-9-]{0,47})\/environments\/preview\/delivery\/setup$/;
const previewReleasePath = /^\/api\/cloud\/v1\/organizations\/([a-f0-9-]{36})\/projects\/([a-z0-9][a-z0-9-]{0,47})\/applications\/([a-z0-9][a-z0-9-]{0,47})\/environments\/(preview)\/private-preview(?:\/(content|check)|\/review\/([a-f0-9-]{36}))?$/;
const maxConfigurationRevision = 2147483647;
const resourceId = /^[a-z0-9][a-z0-9-]{0,47}$/;
const repositoryName = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_.-]{1,100}$/;
const cookieName = "__Host-paige_cloud_session";
const cookieAttributes = "Path=/; Secure; HttpOnly; SameSite=Lax";
const clearSessionCookies = [cookieName + "=; " + cookieAttributes + "; Max-Age=0"];
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const gitCommit = /^[a-f0-9]{40}$/;
const sha256 = /^[a-f0-9]{64}$/;
const jwt = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const noCodeRecipient = new Set(["NotAuthorizedException", "UserNotFoundException", "InvalidParameterException"]);
const providerErrors = new Map([
  ["NotAuthorizedException", [401, "invalid_credentials"]],
  ["UserNotFoundException", [401, "invalid_credentials"]],
  ["UserNotConfirmedException", [403, "verification_required"]],
  ["UsernameExistsException", [409, "email_already_registered"]],
  ["CodeMismatchException", [400, "invalid_code"]],
  ["ExpiredCodeException", [400, "expired_code"]],
  ["InvalidPasswordException", [400, "invalid_password"]],
  ["InvalidParameterException", [400, "invalid_input"]],
  ["LimitExceededException", [429, "try_again_later"]],
  ["TooManyRequestsException", [429, "try_again_later"]],
  ["TooManyFailedAttemptsException", [429, "try_again_later"]]
]);

class RequestError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function reply(statusCode, body, cookies) {
  return {
    statusCode,
    headers: {
      ...(body !== undefined && { "content-type": "application/json; charset=utf-8" }),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    },
    body: body === undefined ? "" : JSON.stringify(body),
    ...(cookies ? { cookies } : {})
  };
}

function readJson(event, keys, limit = 8192) {
  if (event.isBase64Encoded || typeof event.body !== "string" ||
      Buffer.byteLength(event.body) > limit ||
      event.headers?.["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    throw new RequestError(400, "invalid_body");
  }
  let value;
  try {
    value = JSON.parse(event.body);
  } catch {
    throw new RequestError(400, "invalid_body");
  }
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) {
    throw new RequestError(400, "invalid_body");
  }
  return value;
}

function normalizeEmail(input) {
  return typeof input === "string" ? input.trim().toLowerCase() : "";
}

function requireEmail(input) {
  const email = normalizeEmail(input);
  if (email.length > 254 || !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email)) {
    throw new RequestError(400, "invalid_email");
  }
  return email;
}

function requirePassword(password, enrollment = false) {
  if (typeof password !== "string" || !password.length ||
      (enrollment ? password.length > 256 || [...password].length < 15 || /\s/u.test(password) : Buffer.byteLength(password) > 512)) {
    throw new RequestError(400, "invalid_password");
  }
  return password;
}

function requireCode(code) {
  if (typeof code !== "string" || !/^[0-9]{6}$/.test(code)) throw new RequestError(400, "invalid_code");
  return code;
}

function requireName(value, allowEmpty = false) {
  if (typeof value !== "string" || [...value.trim()].length > 120 || (!allowEmpty && !value.trim())) {
    throw new RequestError(400, "invalid_name");
  }
  return value.trim();
}

function sessionToken(event) {
  if (!Array.isArray(event.cookies)) return null;
  const values = event.cookies.flatMap(line => line.split(";"))
    .map(part => part.trim()).filter(part => part.startsWith(cookieName + "="));
  if (values.length !== 1) return null;
  const value = values[0].slice(cookieName.length + 1);
  return value.length <= 3800 && jwt.test(value) ? value : null;
}

function requireResourceId(value) {
  if (typeof value !== "string" || !resourceId.test(value)) throw new RequestError(400, "invalid_identifier");
  return value;
}

export function createAccountHandler({ origin, evaluatorEmails, identity, records, edgeKey, consoleHtml, workloadObservation,
  privatePreviewRelease, privatePreviewAgent, deliverySetup, engineeringAgentAccess, engineeringAgentConnectionsEnabled = false, engineeringAgentRenewal,
  sourceAdmissionPreparation, enrollmentMode = "evaluator-only" }) {
  const site = new URL(origin);
  if (site.protocol !== "https:" || site.origin !== origin) throw new Error("An HTTPS site origin is required");
  if (typeof edgeKey !== "string" || Buffer.byteLength(edgeKey) < 32) throw new Error("A private edge key is required");
  const expectedKey = Buffer.from(edgeKey);
  if (!["evaluator-only", "members", "public"].includes(enrollmentMode)) throw new Error("Invalid account enrollment mode");
  const publicAccounts = enrollmentMode !== "evaluator-only";
  const eligible = new Set(publicAccounts ? [] : evaluatorEmails.map(requireEmail));
  if (!publicAccounts && !eligible.size) throw new Error("An evaluator allowlist is required for the private pilot");
  if (typeof records.reserveAccountEmail !== "function") throw new Error("Account email admission is required");
  const allowsAccount = email => publicAccounts || eligible.has(email);

  async function reserveEmail(event, lane, email) {
    const address = event.headers?.["x-paige-viewer-ip"];
    if (typeof address !== "string" || !isIP(address)) throw new RequestError(403, "edge_required");
    const fingerprint = (kind, value) => createHmac("sha256", expectedKey).update(kind + "\0" + value).digest("hex");
    const reserved = await records.reserveAccountEmail(lane, fingerprint("account-email-network", address),
      fingerprint("account-email-recipient", email));
    if (reserved !== true) throw new RequestError(429, "try_again_later");
  }

  async function requireIdentity(token) {
    if (!token) throw new RequestError(401, "sign_in_required");
    const user = await identity.verify(token);
    const email = normalizeEmail(user?.email);
    if (!email || !allowsAccount(email)) {
      throw new RequestError(401, "sign_in_required");
    }
    return user;
  }

  async function requireAccount(event) {
    const user = await requireIdentity(sessionToken(event));
    const account = await records.findIdentity(user);
    if (!account) throw new RequestError(401, "sign_in_required");
    return account;
  }

  async function openVerifiedSession(email, password, code) {
    const attempts = code ? 1 : 2;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const result = await identity.signIn(email, password, code);
      if (!code && result?.challenge === "authenticator_code") return result;
      const token = result?.token;
      if (typeof token !== "string" || token.length > 3800 || !jwt.test(token) ||
          !Number.isSafeInteger(result.lifetimeSeconds) || result.lifetimeSeconds <= 0) break;

      const user = await identity.verify(token);
      if (user) {
        if (normalizeEmail(user.email) !== email) break;
        return { token, user, lifetime: Math.min(result.lifetimeSeconds, 3600) };
      }

      // Cognito can reject a token minted immediately after global sign-out.
      // Mint a fresh token once after the provider's timestamp has advanced.
      if (attempt + 1 < attempts) await delay(1250);
    }
    throw new RequestError(503, "account_service_unavailable");
  }

  async function handleRegistry(event, method, organization, project) {
    if (!uuid.test(organization) || !["GET", "POST"].includes(method)) throw new RequestError(404, "not_found");
    if (method === "POST" && event.headers?.origin !== origin) throw new RequestError(403, "origin_denied");
    const actor = await requireAccount(event);
    let result;
    if (method === "GET") {
      result = project ? await records.registryApplications(actor, organization, project)
        : await records.registryProjects(actor, organization);
    } else if (project) {
      const body = readJson(event, ["id", "name", "kind", "sourceRepository", "environment", "blueprint"]);
      if (!["application", "service"].includes(body.kind)) throw new RequestError(400, "invalid_kind");
      const repository = body.sourceRepository ?? "";
      if (typeof repository !== "string" || (repository !== "" && !repositoryName.test(repository))) {
        throw new RequestError(400, "invalid_repository");
      }
      const application = {
        id: requireResourceId(body.id), name: requireName(body.name), kind: body.kind, repository,
        environment: requireResourceId(body.environment)
      };
      if (Object.hasOwn(body, "blueprint")) {
        if (body.blueprint !== "hosted-private-preview-v1" || application.kind !== "application" ||
            application.environment !== "preview" || repository !== "") {
          throw new RequestError(400, "invalid_preview_blueprint");
        }
        result = await records.registryRegisterPrivatePreview(actor, organization, project, application);
      } else {
        result = await records.registryRegisterApplication(actor, organization, project, application);
      }
    } else {
      const body = readJson(event, ["id", "name"]);
      result = await records.registryCreateProject(actor, organization, requireResourceId(body.id), requireName(body.name));
    }
    if (result === null || result === undefined) throw new RequestError(404, "not_found");
    if (["registration_conflict", "registry_limit"].includes(result.error)) throw new RequestError(409, result.error);
    if (method === "GET" && project && workloadObservation) {
      result = result.map(record => {
        const environment = workloadObservation.targetFor(organization, project, record);
        return environment ? {
          ...record, inspectionEnvironment: environment,
          ...(workloadObservation.releasesAvailable && { releaseInventoryEnvironment: environment })
        } : record;
      });
    }
    if (method === "GET" && project && privatePreviewRelease) {
      result = result.map(record => {
        const scope = { organization, project, application: record.id, environment: "preview" };
        const actions = privatePreviewRelease.actionsFor(actor, scope, record);
        return actions.length ? { ...record, privatePreviewActions: actions } : record;
      });
    }
    return reply(200, result);
  }

  async function handleConfiguration(event, method, [, organization, project, application, environment, , revision]) {
    if (!uuid.test(organization) || !["GET", "PUT"].includes(method) ||
        (revision && (method !== "GET" || Number(revision) > maxConfigurationRevision))) {
      throw new RequestError(404, "not_found");
    }
    if (method === "PUT" && event.headers?.origin !== origin) throw new RequestError(403, "origin_denied");
    const actor = await requireAccount(event);
    const scope = { organization, project, application, environment };
    let result;
    if (method === "GET") {
      result = await records.readWorkloadConfiguration(actor, scope, revision);
    } else {
      const { expectedRevision, logLevel, requestTimeoutMs } = readJson(event, ["expectedRevision", "logLevel", "requestTimeoutMs"]);
      if (!Number.isInteger(expectedRevision) || expectedRevision < 0 || expectedRevision > maxConfigurationRevision ||
          !["error", "warn", "info"].includes(logLevel) ||
          !Number.isInteger(requestTimeoutMs) || requestTimeoutMs < 100 || requestTimeoutMs > 30000) {
        throw new RequestError(400, "invalid_configuration");
      }
      result = await records.saveWorkloadConfiguration(actor, scope, { expectedRevision, logLevel, requestTimeoutMs });
    }
    if (result == null) throw new RequestError(404, "not_found");
    if (result.error === "invalid_configuration") throw new RequestError(400, result.error);
    if (["configuration_changed", "configuration_limit"].includes(result.error)) throw new RequestError(409, result.error);
    if (result.error === "configuration_rate_limited") throw new RequestError(429, result.error);
    return reply(200, result);
  }

  async function requireObservedScope(event, actor, scope) {
    if (await requireAccount(event) !== actor) throw new RequestError(401, "sign_in_required");
    const current = await records.registryApplications(actor, scope.organization, scope.project);
    if (!workloadObservation.matches(scope, current)) throw new RequestError(404, "not_found");
  }

  async function handleObservation(event, method, [, organization, project, application, environment]) {
    if (!workloadObservation || method !== "POST" || !uuid.test(organization)) throw new RequestError(404, "not_found");
    if (event.headers?.origin !== origin) throw new RequestError(403, "origin_denied");
    const actor = await requireAccount(event);
    const registered = await records.registryApplications(actor, organization, project);
    const scope = { organization, project, application, environment };
    const result = await workloadObservation.inspect(actor, scope, registered);
    if (result.status === 200) {
      await requireObservedScope(event, actor, scope);
      return reply(200, result.observation);
    }
    if (result.status === 404) throw new RequestError(404, "not_found");
    if (result.status === 403) throw new RequestError(403, "inspection_denied");
    if (result.status === 429) throw new RequestError(429, "inspection_limited");
    throw new RequestError(503, "inspection_unavailable");
  }

  async function handleReleaseInventory(event, method, [, organization, project, application, environment]) {
    if (!workloadObservation?.releasesAvailable || method !== "POST" || !uuid.test(organization)) {
      throw new RequestError(404, "not_found");
    }
    if (event.headers?.origin !== origin) throw new RequestError(403, "origin_denied");
    const actor = await requireAccount(event);
    const scope = { organization, project, application, environment };
    const registered = await records.registryApplications(actor, organization, project);
    const result = await workloadObservation.listReleases(actor, scope, registered);
    if (result.status === 404) throw new RequestError(404, "not_found");
    if (result.status === 403) throw new RequestError(403, "inspection_denied");
    if (result.status === 429) throw new RequestError(429, "inspection_limited");
    if (result.status !== 200) throw new RequestError(503, "release_inventory_unavailable");

    await requireObservedScope(event, actor, scope);
    return reply(200, result.inventory);
  }

  async function handleServiceCatalog(event, method, [, organization, project, application, environment]) {
    if (method !== "GET" || !uuid.test(organization)) throw new RequestError(404, "not_found");
    const scope = Object.freeze({ organization, project, application, environment });
    if (event.headers?.[engineeringAgentHeader] !== undefined) {
      if (!engineeringAgentAccess || sessionToken(event) || event.headers?.origin !== undefined ||
          event.headers?.[previewAgentHeader] !== undefined) throw new RequestError(401, "sign_in_required");
      const result = await engineeringAgentAccess.readCatalog(event.headers[engineeringAgentHeader], scope);
      if (result.status === 401) throw new RequestError(401, "agent_credential_required");
      if (result.status === 403) throw new RequestError(403, "agent_access_denied");
      if (result.status !== 200 || !result.catalog) throw new Error("Invalid Agent catalog result");
      return reply(200, result.catalog);
    }
    const actor = await requireAccount(event);
    const configuration = await records.readWorkloadConfiguration(actor, scope);
    if (configuration === null) throw new RequestError(404, "not_found");
    if (await requireAccount(event) !== actor) throw new RequestError(401, "sign_in_required");
    // The existing binding read rechecks the current grant and complete target before returning any evidence.
    const repository = await records.readRepositoryBinding(actor, scope);
    if (repository === null) throw new RequestError(404, "not_found");
    return reply(200, environmentServiceCatalog(scope, configuration, repository));
  }

  async function handleEngineeringAgentConnection(event, method, [, organization, project, application, environment, id, tokenPath]) {
    const list = method === "GET" && !id;
    const expectedMethod = id && !tokenPath ? "DELETE" : "POST";
    const requiresRenewal = Boolean(tokenPath) || (!id && method === "POST");
    if (!engineeringAgentAccess || !engineeringAgentConnectionsEnabled || (requiresRenewal && !engineeringAgentRenewal) ||
        (!list && method !== expectedMethod) || !uuid.test(organization) ||
        (id && !engineeringAgentId.test(id))) throw new RequestError(404, "not_found");
    if (event.headers?.[engineeringAgentHeader] !== undefined || event.headers?.[previewAgentHeader] !== undefined) {
      throw new RequestError(401, "sign_in_required");
    }
    const scope = Object.freeze({ organization, project, application, environment });
    if (tokenPath) {
      if (event.cookies?.length || event.headers?.origin !== undefined) throw new RequestError(401, "agent_credential_required");
      const { assertion } = readJson(event, ["assertion"], 3072);
      const grant = await engineeringAgentRenewal(scope, id, assertion);
      if (!grant) throw new RequestError(401, "agent_credential_required");
      return reply(200, grant);
    }

    if (!list && event.headers?.origin !== origin) throw new RequestError(403, "origin_denied");
    const actor = await requireAccount(event);
    if (list) {
      const after = event.queryStringParameters?.after;
      if (after !== undefined && (typeof after !== "string" || !engineeringAgentId.test(after))) {
        throw new RequestError(400, "invalid_cursor");
      }
      const page = await records.listEngineeringAgentConnections(actor, scope, after);
      if (page === null) throw new RequestError(404, "not_found");
      return reply(200, { ...page, approvalsAvailable: Boolean(engineeringAgentRenewal) });
    }
    if (id) {
      if (!await records.revokeEngineeringAgentConnection(actor, scope, id)) throw new RequestError(404, "not_found");
      return reply(204);
    }
    const { connectionId, publicKey } = readJson(event, ["connectionId", "publicKey"], 512);
    if (typeof connectionId !== "string" || !engineeringAgentId.test(connectionId) || connectionId === actor ||
        !isEngineeringAgentPublicKey(publicKey)) throw new RequestError(400, "invalid_grant");
    if (!await records.acceptEngineeringAgentConnection(actor, scope, connectionId, publicKey)) {
      throw new RequestError(404, "not_found");
    }
    return reply(201, { id: connectionId });
  }

  async function handleEngineeringAgents(event, method, [, organization, project, application, environment, , , grantId]) {
    if (!engineeringAgentAccess || !uuid.test(organization) ||
        !(grantId ? method === "DELETE" && engineeringAgentId.test(grantId) : method === "GET" || method === "POST")) {
      throw new RequestError(404, "not_found");
    }
    if (method !== "GET" && event.headers?.origin !== origin) throw new RequestError(403, "origin_denied");
    if (event.headers?.[engineeringAgentHeader] !== undefined || event.headers?.[previewAgentHeader] !== undefined) {
      throw new RequestError(401, "sign_in_required");
    }
    const actor = await requireAccount(event);
    const scope = { organization, project, application, environment };
    if (method === "GET") {
      const agents = await records.listEngineeringAgents(actor, scope);
      if (agents === null) throw new RequestError(404, "not_found");
      return reply(200, { agents, canIssue: !publicAccounts });
    }
    if (method === "DELETE") {
      if (!await records.revokeEngineeringAgent(actor, scope, grantId)) throw new RequestError(404, "not_found");
      return reply(204);
    }
    if (publicAccounts) throw new RequestError(403, "agent_admission_required");
    const { id } = readJson(event, ["id"], 256);
    if (typeof id !== "string" || !engineeringAgentId.test(id) || id === actor) throw new RequestError(400, "invalid_grant");
    const { token, digest } = engineeringAgentAccess.issue(id);
    const result = await records.issueEngineeringAgent(actor, scope, id, digest);
    if (result === null) throw new RequestError(404, "not_found");
    if (result.error === "agent_grant_conflict") throw new RequestError(409, result.error);
    if (result.error === "agent_issuance_limited") throw new RequestError(429, result.error);
    if (result.id !== id || !Number.isFinite(Date.parse(result.issuedAt)) ||
        !Number.isFinite(Date.parse(result.expiresAt))) throw new Error("Invalid issued Agent grant");
    return reply(201, { id, issuedAt: result.issuedAt, expiresAt: result.expiresAt, token });
  }

  async function handleRepositoryBinding(event, method, [, organization, project, application, environment]) {
    if (method !== "GET" || !uuid.test(organization)) throw new RequestError(404, "not_found");
    const actor = await requireAccount(event);
    const result = await records.readRepositoryBinding(actor, { organization, project, application, environment });
    if (result == null) throw new RequestError(404, "not_found");
    return reply(200, result);
  }

  async function handleSourceAdmissionPreparation(event, method, [, organization, project, application, environment]) {
    if (!sourceAdmissionPreparation || method !== "POST" || !uuid.test(organization)) throw new RequestError(404, "not_found");
    if (event.headers?.origin !== origin) throw new RequestError(403, "origin_denied");
    if (event.headers?.[engineeringAgentHeader] !== undefined || event.headers?.[previewAgentHeader] !== undefined) {
      throw new RequestError(401, "sign_in_required");
    }
    const actor = await requireAccount(event);
    const { operationId, sourceCommit } = readJson(event, ["operationId", "sourceCommit"], 512);
    if (typeof operationId !== "string" || !uuid.test(operationId) ||
        typeof sourceCommit !== "string" || !gitCommit.test(sourceCommit)) {
      throw new RequestError(400, "invalid_source_intent");
    }
    const result = await sourceAdmissionPreparation.prepare({
      actor, scope: Object.freeze({ organization, project, application, environment }),
      operationId: operationId.toLowerCase(), sourceCommit
    });
    if (await requireAccount(event) !== actor) throw new RequestError(401, "sign_in_required");
    if (result?.status === 404) throw new RequestError(404, "not_found");
    if (result?.status === 409) throw new RequestError(409, "source_evidence_conflict");
    const prepared = result?.result;
    if (result?.status !== 200 || prepared?.state !== "source_intent_prepared" ||
        prepared.operationId !== operationId.toLowerCase() || prepared.sourceCommit !== sourceCommit ||
        typeof prepared.artifactSha256 !== "string" || !sha256.test(prepared.artifactSha256) ||
        typeof prepared.intentSha256 !== "string" || !sha256.test(prepared.intentSha256)) {
      throw new RequestError(503, "source_evidence_unavailable");
    }
    return reply(200, {
      state: prepared.state, operationId: prepared.operationId, sourceCommit: prepared.sourceCommit,
      artifactSha256: prepared.artifactSha256, intentSha256: prepared.intentSha256
    });
  }

  async function handleDeliverySetup(event, method, [, organization, project, application]) {
    if (!deliverySetup || !uuid.test(organization) || !["GET", "POST"].includes(method)) {
      throw new RequestError(404, "not_found");
    }
    if (method === "POST" && event.headers?.origin !== origin) throw new RequestError(403, "origin_denied");
    const actor = await requireAccount(event);
    const scope = Object.freeze({ organization, project, application, environment: "preview" });
    const registered = async () => {
      const apps = await records.registryApplications(actor, organization, project);
      return Boolean(apps?.some(app => app.id === application && app.environments?.includes(scope.environment)));
    };
    if (!await registered()) throw new RequestError(404, "not_found");
    let intent;
    if (method === "POST") {
      intent = readJson(event, ["action", "operationId", "repositoryId", "ref", "expectedOperation", "targetOperationId"]);
      if (intent.action === "authorize" && Object.keys(intent).length === 1) {
        intent = { action: "authorize" };
      } else if (intent.action === "connect" && Object.keys(intent).length === 4 &&
          typeof intent.operationId === "string" && uuid.test(intent.operationId) &&
          typeof intent.repositoryId === "string" && /^[1-9][0-9]{0,19}$/.test(intent.repositoryId) &&
          typeof intent.ref === "string" && /^refs\/heads\/[A-Za-z0-9][A-Za-z0-9_/-]{0,119}$/.test(intent.ref) &&
          !/\/\/|\/$/.test(intent.ref)) {
        intent = { action: "connect", operationId: intent.operationId, repositoryId: intent.repositoryId, ref: intent.ref };
      } else if (intent.action === "rollback" && Object.keys(intent).length === 4 &&
          [intent.operationId, intent.expectedOperation, intent.targetOperationId].every(value => typeof value === "string" && uuid.test(value))) {
        intent = { action: "rollback", operationId: intent.operationId,
          expectedOperation: intent.expectedOperation, targetOperationId: intent.targetOperationId };
      } else {
        throw new RequestError(400, "invalid_delivery_setup_operation");
      }
    }

    const revalidate = async () => await requireAccount(event) === actor && await registered();
    // The protected port owns project administrator authority and checks it at
    // the original repository/Work effect. This route never elevates a member.
    const result = await deliverySetup.execute({ actor, scope, intent, revalidate });
    if (result?.status === 404 || !await revalidate()) throw new RequestError(404, "not_found");
    if (result?.status === 409) throw new RequestError(409, "delivery_setup_changed");
    const setup = result?.setup;
    if (result?.status !== 200 || setup?.contract !== "paige.cloud.delivery.setup.v1" ||
        !Object.entries(scope).every(([key, value]) => setup.scope?.[key] === value)) {
      throw new RequestError(503, "delivery_setup_unavailable");
    }
    const { phase, repository, eligibleRefs, actions, workflow, serving, rollback, authorizationUrl } = setup;
    return reply(200, {
      contract: setup.contract, scope, phase, eligibleRefs,
      repository: repository && { id: repository.id, name: repository.name },
      actions: actions && { authorize: actions.authorize === true, connect: actions.connect === true, rollback: actions.rollback === true },
      workflow: workflow && { yaml: workflow.yaml, reviewUrl: workflow.reviewUrl },
      serving: serving && { url: serving.url, commit: serving.commit, operationId: serving.operationId },
      rollback: rollback && { commit: rollback.commit, operationId: rollback.operationId },
      ...(intent?.action === "authorize" && { authorizationUrl }),
    });
  }

  async function handlePrivatePreview(event, method, [, organization, project, application, environment, content, submissionId]) {
    if (!privatePreviewRelease || !uuid.test(organization) ||
        (submissionId && !uuid.test(submissionId)) ||
        (method !== "GET" && (method !== "POST" || content || submissionId))) throw new RequestError(404, "not_found");
    const agentRequest = event.headers?.[previewAgentHeader] !== undefined;
    if (method === "POST" && !agentRequest && event.headers?.origin !== origin) throw new RequestError(403, "origin_denied");
    if (agentRequest && (content || submissionId || event.cookies?.length || event.headers?.origin !== undefined)) {
      throw new RequestError(401, "preview_agent_denied");
    }
    if (typeof event.body === "string" && Buffer.byteLength(event.body) > maxPreviewRequestBytes) {
      throw new RequestError(400, "invalid_body");
    }
    const actor = agentRequest ? privatePreviewAgent?.authenticate(event, method) : await requireAccount(event);
    if (!actor) throw new RequestError(401, "preview_agent_denied");
    const intent = method === "POST"
      ? readJson(event, ["action", "operationId", "expectedOperation", "digest", "html", "submissionId", "decision"], maxPreviewRequestBytes)
      : undefined;
    if (method === "POST" && !["publish", "rollback", "submit", "review"].includes(intent.action)) {
      throw new RequestError(400, "invalid_preview_operation");
    }
    const result = await privatePreviewRelease.execute({
      actor,
      scope: { organization, project, application, environment },
      kind: agentRequest ? "agent" : "account",
      action: intent?.action ?? (submissionId ? "review-content" : content === "check" ? "observe" : content ? "content" : "metadata"),
      intent, submissionId,
      async registeredApplications() {
        const currentActor = agentRequest ? privatePreviewAgent.authenticate(event, method) : await requireAccount(event);
        if (currentActor !== actor) return null;
        // The sponsor keeps the target under active project custody. Only the agent is attributed to the operation.
        return records.registryApplications(agentRequest ? privatePreviewAgent.sponsor : actor, organization, project);
      }
    });
    if (result.status !== 200) throw new RequestError(result.status, result.error);
    return result.document ?? reply(200, result.result);
  }

  async function handle(event) {
    const method = event.requestContext?.http?.method;
    const path = event.rawPath;
    const provided = Buffer.from(event.headers?.["x-paige-cloud-edge"] ?? "");
    if (provided.length !== expectedKey.length || !timingSafeEqual(provided, expectedKey)) {
      throw new RequestError(403, "edge_required");
    }
    if (path === developerCapabilitiesPath) {
      if (method !== "GET") throw new RequestError(404, "not_found");
      await requireAccount(event);
      return reply(200, developerCapabilities(workloadObservation, Boolean(privatePreviewRelease),
        Boolean(engineeringAgentAccess), Boolean(engineeringAgentAccess) && !publicAccounts,
        engineeringAgentConnectionsEnabled && Boolean(engineeringAgentAccess), Boolean(engineeringAgentRenewal),
        Boolean(sourceAdmissionPreparation)));
    }
    if (method === "GET" && path === "/mission-control" && consoleHtml) {
      try {
        await requireAccount(event);
      } catch (error) {
        if (!(error instanceof RequestError) || error.status !== 401) throw error;
        return { statusCode: 303, headers: { location: "/sign-in", "cache-control": "no-store" }, body: "" };
      }
      return {
        statusCode: 200,
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
        body: consoleHtml
      };
    }
    const agentConnection = typeof path === "string" && path.match(engineeringAgentConnectionPath);
    if (agentConnection) return handleEngineeringAgentConnection(event, method, agentConnection);
    const workload = typeof path === "string" && path.match(workloadPath);
    if (workload?.[7] && workload[5] !== "engineering-agents") throw new RequestError(404, "not_found");
    if (workload?.[5] === "engineering-agents" && !workload[6]) return handleEngineeringAgents(event, method, workload);
    if (workload?.[5] === "configuration") return handleConfiguration(event, method, workload);
    if (workload?.[5] === "inspection" && !workload[6]) return handleObservation(event, method, workload);
    if (workload?.[5] === "published-releases" && !workload[6]) return handleReleaseInventory(event, method, workload);
    if (workload?.[5] === "repository-binding" && !workload[6]) return handleRepositoryBinding(event, method, workload);
    if (workload?.[5] === "source-admission/prepare" && !workload[6]) return handleSourceAdmissionPreparation(event, method, workload);
    if (workload?.[5] === "services" && !workload[6]) return handleServiceCatalog(event, method, workload);
    const setup = typeof path === "string" && path.match(deliverySetupPath);
    if (setup) return handleDeliverySetup(event, method, setup);
    const preview = typeof path === "string" && path.match(previewReleasePath);
    if (preview) return handlePrivatePreview(event, method, preview);
    const registry = typeof path === "string" && path.match(registryPath);
    if (registry) return handleRegistry(event, method, registry[1], registry[2]);
    const route = typeof path === "string" && path.startsWith(prefix + "/") ? path.slice(prefix.length) : "";
    if (!route) throw new RequestError(404, "not_found");
    if (method !== "GET" && event.headers?.origin !== origin) throw new RequestError(403, "origin_denied");

    switch (method + " " + route) {
      case "POST /sign-up": {
        const body = readJson(event, ["email", "password"]);
        const email = requireEmail(body.email);
        if (enrollmentMode === "members" || !allowsAccount(email)) throw new RequestError(403, "registration_unavailable");
        await reserveEmail(event, "enrollment", email);
        try {
          await identity.signUp(email);
        } catch (error) {
          if (!publicAccounts || error.name !== "UsernameExistsException") throw error;
        }
        return reply(202, { next: "verify_email" });
      }
      case "POST /verify-email": {
        const body = readJson(event, ["email", "code", "password"]);
        const email = requireEmail(body.email);
        if (!allowsAccount(email)) throw new RequestError(403, "registration_unavailable");
        const code = requireCode(body.code);
        const password = requirePassword(body.password, true);
        try {
          await identity.confirmSignUp(email, code, password);
        } catch (error) {
          if (error.name === "EnrollmentPasswordUnconfirmed") throw new RequestError(503, "enrollment_password_unverified");
          if (publicAccounts && noCodeRecipient.has(error.name)) throw new RequestError(400, "invalid_code");
          throw error;
        }
        return reply(204);
      }
      case "POST /resend-code": {
        const body = readJson(event, ["email"]);
        const email = requireEmail(body.email);
        if (allowsAccount(email)) {
          await reserveEmail(event, "enrollment", email);
          try {
            await identity.resendCode(email);
          } catch (error) {
            if (!publicAccounts || !noCodeRecipient.has(error.name)) throw error;
          }
        }
        return reply(202);
      }
      case "POST /sign-in": {
        const body = readJson(event, ["email", "password", "code"]);
        const email = requireEmail(body.email);
        const password = requirePassword(body.password);
        const code = body.code === undefined ? undefined : requireCode(body.code);
        if (!allowsAccount(email)) throw new RequestError(401, "invalid_credentials");
        const session = await openVerifiedSession(email, password, code);
        if (session.challenge) return reply(409, { error: "authenticator_required" });
        const { token, user, lifetime } = session;
        const account = await records.recordIdentity(user);
        if (!account) throw new RequestError(503, "account_service_unavailable");
        return reply(204, undefined, [cookieName + "=" + token + "; " + cookieAttributes + "; Max-Age=" + lifetime]);
      }
      case "POST /sign-out": {
        const token = sessionToken(event);
        if (token) {
          try {
            await identity.signOut(token);
          } catch (error) {
            if (error.name !== "NotAuthorizedException" && error.name !== "UserNotFoundException") throw error;
          }
        }
        return reply(204, undefined, clearSessionCookies);
      }
      case "POST /recover": {
        const body = readJson(event, ["email"]);
        const email = requireEmail(body.email);
        if (allowsAccount(email)) {
          await reserveEmail(event, "recovery", email);
          try {
            await identity.startRecovery(email);
          } catch (error) {
            if (!noCodeRecipient.has(error.name)) throw error;
          }
        }
        return reply(202);
      }
      case "POST /reset-password": {
        const body = readJson(event, ["email", "code", "password"]);
        const email = requireEmail(body.email);
        if (!allowsAccount(email)) throw new RequestError(400, "invalid_code");
        const code = requireCode(body.code);
        const password = requirePassword(body.password, true);
        try {
          await identity.finishRecovery(email, code, password);
        } catch (error) {
          if (error.name === "RecoveryRevocationUnconfirmed") {
            return reply(503, { error: "recovery_sessions_unverified" }, clearSessionCookies);
          }
          if (publicAccounts && noCodeRecipient.has(error.name)) throw new RequestError(400, "invalid_code");
          throw error;
        }
        return reply(204, undefined, clearSessionCookies);
      }
      case "GET /account": {
        const account = await records.accountDetails(await requireAccount(event));
        if (!account) throw new RequestError(401, "sign_in_required");
        return reply(200, account);
      }
      case "PATCH /account": {
        const actor = await requireAccount(event);
        const body = readJson(event, ["displayName"]);
        const account = await records.updateDisplayName(actor, requireName(body.displayName, true));
        if (!account) throw new RequestError(401, "sign_in_required");
        return reply(200, account);
      }
      case "POST /organizations": {
        const actor = await requireAccount(event);
        const body = readJson(event, ["name"]);
        const organization = await records.onboardOrganization(actor, requireName(body.name));
        if (!organization) throw new RequestError(404, "not_found");
        if (organization.error === "organization_exists") throw new RequestError(409, "organization_exists");
        return reply(200, organization);
      }
    }

    const organization = route.startsWith("/organizations/") && route.slice("/organizations/".length);
    if (method === "GET" && organization && uuid.test(organization)) {
      const result = await records.organizationDetails(await requireAccount(event), organization);
      if (result) return reply(200, result);
    }
    if (method === "PATCH" && organization && uuid.test(organization)) {
      const actor = await requireAccount(event);
      const body = readJson(event, ["expectedName", "name"]);
      const result = await records.renameOrganization(actor, organization, requireName(body.expectedName), requireName(body.name));
      if (result?.error === "organization_changed") throw new RequestError(409, "organization_changed");
      if (result) return reply(200, result);
    }
    throw new RequestError(404, "not_found");
  }

  return async event => {
    try {
      return await handle(event);
    } catch (error) {
      const [status, code] = error instanceof RequestError ? [error.status, error.code]
        : providerErrors.get(error?.name) ?? [503, "account_service_unavailable"];
      return reply(status, { error: code });
    }
  };
}
