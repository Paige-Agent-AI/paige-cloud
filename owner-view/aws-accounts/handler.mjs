import { Buffer } from "node:buffer";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { developerCapabilities, developerCapabilitiesPath } from "./developer-capabilities.mjs";
import { environmentServiceCatalog } from "./service-catalog.mjs";
import { maxPreviewRequestBytes } from "./private-preview-release.mjs";
import { previewAgentHeader } from "./private-preview-agent.mjs";
import { engineeringAgentHeader, engineeringAgentId } from "./engineering-agent.mjs";
import { isEngineeringAgentPublicKey } from "./engineering-agent-renewal.mjs";
import { catalogProposalRequestRef } from "./catalog-proposal-preparation.mjs";
import { createAccountsSessionResolver } from "./original-accounts/hosted-app-accounts.mjs";
import { githubDeliverySetupPath, githubDeliveryCallbackPath, githubDeliveryReturnEnvironment } from "./github-delivery-authorization.mjs";
import { githubDeploymentWebhookPath } from "./github-deployment-events.mjs";
import { projectProductionDeliveries, projectProductionLifecycle, projectProductionReviews, validProductionCommit } from "./production-deployments.mjs";
import { normalizeDomainHostname } from "./domain-dns-provider.mjs";
import { createProductionConversationSubject } from "./production-conversation-subject.mjs";

const prefix = "/api/cloud/auth";
const registryPath = /^\/api\/cloud\/v1\/organizations\/([a-fA-F0-9-]{36})\/projects(?:\/([a-z0-9][a-z0-9-]{0,47})\/applications)?$/;
const workloadPath = /^\/api\/cloud\/v1\/organizations\/([a-f0-9-]{36})\/projects\/([a-z0-9][a-z0-9-]{0,47})\/applications\/([a-z0-9][a-z0-9-]{0,47})\/environments\/([a-z0-9][a-z0-9-]{0,47})\/(inspection|configuration|published-releases|repository-binding|source-admission\/prepare|services|engineering-agents|dns-records|dns-provider|https-status)(?:\/revisions\/([1-9][0-9]{0,9})|\/([a-f0-9-]{36}))?$/;
const engineeringAgentConnectionPath = /^\/api\/cloud\/v1\/organizations\/([a-f0-9-]{36})\/projects\/([a-z0-9][a-z0-9-]{0,47})\/applications\/([a-z0-9][a-z0-9-]{0,47})\/environments\/([a-z0-9][a-z0-9-]{0,47})\/engineering-agent-connections(?:\/([a-f0-9-]{36})(\/token)?)?$/;
const catalogProposalPath = /^\/api\/cloud\/v1\/organizations\/([a-f0-9-]{36})\/projects\/([a-z0-9][a-z0-9-]{0,47})\/applications\/([a-z0-9][a-z0-9-]{0,47})\/environments\/([a-z0-9][a-z0-9-]{0,47})\/engineering-agent-connections\/([a-f0-9-]{36})\/catalog-proposal(?:\/(presentation|choice))?$/;
const previewReleasePath = /^\/api\/cloud\/v1\/organizations\/([a-f0-9-]{36})\/projects\/([a-z0-9][a-z0-9-]{0,47})\/applications\/([a-z0-9][a-z0-9-]{0,47})\/environments\/(preview)\/private-preview(?:\/(content|check)|\/review\/([a-f0-9-]{36}))?$/;
const previewUnitPath = /^\/api\/cloud\/v1\/organizations\/([a-f0-9-]{36})\/projects\/([a-z0-9][a-z0-9-]{0,47})\/applications\/([a-z0-9][a-z0-9-]{0,47})\/environments\/(preview)\/private-preview-units(?:\/([a-f0-9-]{36}))?(?:\/(content|check))?$/;
const registrySourcePath = /^\/api\/cloud\/v1\/organizations\/([a-fA-F0-9-]{36})\/projects\/([a-z0-9][a-z0-9-]{0,47})\/applications\/([a-z0-9][a-z0-9-]{0,47})\/source-repository$/;
const deliverySetupPath = /^\/api\/cloud\/v1\/organizations\/([a-f0-9-]{36})\/projects\/([a-z0-9][a-z0-9-]{0,47})\/applications\/([a-z0-9][a-z0-9-]{0,47})\/environments\/preview\/delivery\/setup$/;
const productionDeliverySetupPath = /^\/api\/cloud\/v1\/organizations\/([a-f0-9-]{36})\/projects\/([a-z0-9][a-z0-9-]{0,47})\/applications\/([a-z0-9][a-z0-9-]{0,47})\/environments\/production\/delivery\/setup$/;
const productionConnectReviewPath = /^\/api\/cloud\/v1\/organizations\/([a-f0-9-]{36})\/projects\/([a-z0-9][a-z0-9-]{0,47})\/applications\/([a-z0-9][a-z0-9-]{0,47})\/environments\/production\/delivery\/connection-review$/;
const productionDeploymentPath = /^\/api\/cloud\/v1\/organizations\/([a-f0-9-]{36})\/projects\/([a-z0-9][a-z0-9-]{0,47})\/applications\/([a-z0-9][a-z0-9-]{0,47})\/environments\/production\/deployments(?:\/([a-f0-9-]{36}|saved|lifecycle))?$/;
const maxConfigurationRevision = 2147483647;
const resourceId = /^[a-z0-9][a-z0-9-]{0,47}$/;
const repositoryName = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_.-]{1,100}$/;
const cookieName = "__Host-paige_cloud_session";
const cookieAttributes = "Path=/; Secure; HttpOnly; SameSite=Lax";
const clearSessionCookies = [cookieName + "=; " + cookieAttributes + "; Max-Age=0"];
const hostedAccountPosts = new Set(["/sign-up", "/verify-email", "/resend-code", "/sign-in", "/sign-out",
  "/recover", "/reset-password"]);
const linkEnrollmentPosts = new Set(["/register", "/register/resend", "/register/complete"]);
const codeEnrollmentPosts = new Set(["/sign-up", "/verify-email", "/resend-code"]);
const hostedApplicationPages = new Set(["/app", "/app/new"]);
const hostedApplicationAsset = /^\/app\/assets\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,179}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const gitCommit = /^[a-f0-9]{40}$/;
const sha256 = /^[a-f0-9]{64}$/;
const jwt = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const noCodeRecipient = new Set(["NotAuthorizedException", "UserNotFoundException", "InvalidParameterException"]);
const unusableEnrollmentCode = new Set([...noCodeRecipient, "CodeMismatchException", "ExpiredCodeException", "AliasExistsException"]);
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
  privatePreviewRelease, privatePreviewUnits, privatePreviewAgent, deliverySetup, githubDeliveryAuthorization, githubDeploymentEvents,
  productionGitHubWorkflowReceiver, dnsRecords, readHttpsStatus,
  productionDeployments, productionGitHubDeliveryAuthorization, productionRepositoryConnect, detectDnsProvider,
  engineeringAgentAccess, engineeringAgentConnectionsEnabled = false, engineeringAgentRenewal,
  engineeringAgentRegistrationScope = "", catalogSponsor,
  engineeringAgentRegistrationAllowed = ({ organization, project, application, environment }) =>
    engineeringAgentRegistrationScope === [organization, project, application, environment].join("/"),
  engineeringAgentRenewalAllowed = () => true,
  advertiseEngineeringAgentRenewal = Boolean(engineeringAgentRenewal),
  sourceAdmissionPreparation,
  enrollmentMode = "evaluator-only", hostedAccountOrigins = [], readHostedApplication, productionConversation, hostedEnrollment }) {
  const site = new URL(origin);
  if (site.protocol !== "https:" || site.origin !== origin) throw new Error("An HTTPS site origin is required");
  if (typeof edgeKey !== "string" || Buffer.byteLength(edgeKey) < 32) throw new Error("A private edge key is required");
  const expectedKey = Buffer.from(edgeKey);
  const hostedOrigins = new Set(hostedAccountOrigins.filter(value => {
    const host = typeof value === "string" && value.startsWith("https://") ? value.slice(8) : "";
    return value !== origin && normalizeDomainHostname(host) === host && host !== "paigecloud.tech" &&
      !host.endsWith(".paigecloud.tech");
  }));
  if (!["evaluator-only", "members", "public"].includes(enrollmentMode)) throw new Error("Invalid account enrollment mode");
  const publicAccounts = enrollmentMode !== "evaluator-only";
  const eligible = new Set(publicAccounts ? [] : evaluatorEmails.map(requireEmail));
  if (!publicAccounts && !eligible.size) throw new Error("An evaluator allowlist is required for the private pilot");
  if (typeof records.reserveAccountEmail !== "function") throw new Error("Account email admission is required");
  const allowsAccount = email => publicAccounts || eligible.has(email);

  function allowsLinkEnrollment(hostedOrigin) {
    return publicAccounts && hostedOrigins.has(hostedOrigin) && hostedEnrollment?.allows(hostedOrigin) === true;
  }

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

  function previewSessionId(event) {
    const token = sessionToken(event);
    return token ? createHmac("sha256", expectedKey)
      .update("private-preview-management-session.v1\0" + token).digest("hex") : null;
  }

  let authorizeProduction;
  if (hostedOrigins.has(productionConversation?.origin)) {
    try {
      authorizeProduction = createProductionConversationSubject({ ...productionConversation,
        resolveAccount: requireAccount, sessionToken,
        reportDenial: reason => console.warn("Production Conversation authorization denied", reason),
        readApplications: (actor, organization, project) => records.registryApplications(actor, organization, project) });
    } catch {
      console.error("Production Conversation subject configuration is unavailable");
    }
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

  async function handleRegistrySource(event, method, [, organization, project, application]) {
    if (method !== "PATCH" || !uuid.test(organization)) {
      throw new RequestError(404, "not_found");
    }
    if (event.headers?.origin !== origin) throw new RequestError(403, "origin_denied");
    const actor = await requireAccount(event);
    const { expectedSourceRepository, sourceRepository, environment } = readJson(event,
      ["expectedSourceRepository", "sourceRepository", "environment"]);
    if ((environment !== undefined && environment !== "production") ||
        typeof sourceRepository !== "string" || !repositoryName.test(sourceRepository) ||
        (expectedSourceRepository !== null && (typeof expectedSourceRepository !== "string" ||
          !repositoryName.test(expectedSourceRepository)))) throw new RequestError(400, "invalid_repository");
    const operation = environment === "production" ? "registryReplaceUnboundProductionRepository" : "registryReplaceUnboundRepository";
    if (typeof records[operation] !== "function") throw new RequestError(404, "not_found");
    const result = await records[operation](actor, organization, project, application,
      expectedSourceRepository, sourceRepository);
    if (!result) throw new RequestError(404, "not_found");
    if (["repository_changed", "repository_already_bound"].includes(result.error)) throw new RequestError(409, result.error);
    if (result.error === "invalid_repository") throw new RequestError(400, result.error);
    if (result.id !== application || typeof result.sourceRepository !== "string" ||
        result.sourceRepository.toLowerCase() !== sourceRepository.toLowerCase()) {
      throw new RequestError(503, "repository_update_unavailable");
    }
    return reply(200, { id: result.id, sourceRepository: result.sourceRepository });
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

  const resolveCatalogSponsor = catalogSponsor && typeof records.registryApplications === "function"
    ? createAccountsSessionResolver({
      verify: token => identity.verify(token),
      findIdentity: user => records.findIdentity(user),
      isEligible: allowsAccount,
      listApplications: (actor, organization, project) => records.registryApplications(actor, organization, project),
      sessionFingerprintKey: edgeKey
    }) : null;
  const sponsorEntryAvailable = scope => !!(
    resolveCatalogSponsor && typeof catalogSponsor?.run === "function" &&
    Object.entries(scope).every(([field, value]) => catalogSponsor.scope?.[field] === value) &&
    scope.environment === "production" && engineeringAgentRegistrationAllowed(scope)
  );

  async function withCatalogSponsor(event, scope, actor, connectionId, run) {
    const abort = new AbortController();
    const token = sessionToken(event);
    if (!token) throw new RequestError(401, "sign_in_required");
    const request = new Request(origin, {
      headers: { cookie: cookieName + "=" + token },
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(30_000)])
    });
    try {
      const session = await resolveCatalogSponsor(request, scope);
      if (session?.actorId !== actor) throw new RequestError(404, "not_found");
      const currentSponsor = async () => {
        if (request.signal.aborted) return null;
        const current = await resolveCatalogSponsor(request, scope);
        return current?.actorId === actor && current.sessionId === session.sessionId ? actor : null;
      };
      const context = Object.freeze({
        scope, actorId: actor, connectionId, sessionId: session.sessionId, signal: request.signal, currentSponsor
      });
      const response = await catalogSponsor.run(context, bound => run(bound, currentSponsor));
      if (await currentSponsor() !== actor) throw new RequestError(401, "sign_in_required");
      if (!response) throw new RequestError(503, "catalog_proposal_unavailable");
      return response;
    } finally {
      abort.abort();
    }
  }

  async function handleEngineeringAgentConnection(event, method, [, organization, project, application, environment, id, tokenPath]) {
    const list = method === "GET" && !id;
    const expectedMethod = id && !tokenPath ? "DELETE" : "POST";
    const scope = Object.freeze({ organization, project, application, environment });
    const renewalAvailable = Boolean(engineeringAgentRenewal) && engineeringAgentRenewalAllowed(scope) === true;
    const registrationOnly = !renewalAvailable && engineeringAgentRegistrationAllowed(scope) === true;
    const approvalsAvailable = renewalAvailable || registrationOnly;
    if (!engineeringAgentAccess || !engineeringAgentConnectionsEnabled || (tokenPath && !renewalAvailable) ||
        (!id && method === "POST" && !approvalsAvailable) ||
        (!list && method !== expectedMethod) || !uuid.test(organization) ||
        (id && !engineeringAgentId.test(id))) throw new RequestError(404, "not_found");
    if (event.headers?.[engineeringAgentHeader] !== undefined || event.headers?.[previewAgentHeader] !== undefined) {
      throw new RequestError(401, "sign_in_required");
    }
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
      return reply(200, { ...page, approvalsAvailable, ...(registrationOnly ? { renewalAvailable: false } : {}),
        ...(sponsorEntryAvailable(scope) ? { catalogQualificationAvailable: true } : {}) });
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

  function catalogChoiceReply(requestRef, { workId, workVersion, attempt }) {
    return reply(200, {
      state: "catalog_choice_closed", requestRef, workId, workVersion, attempt, execution: "unavailable"
    });
  }

  async function confirmCatalogChoice(catalogSponsorEntry, currentSponsor, key, requestRef, presentationRef, choice) {
    let receipt;
    try {
      receipt = await catalogSponsorEntry.submitSponsorChoice(Object.freeze({ key, presentationRef, choice }),
        currentSponsor);
    } catch {
      throw new RequestError(503, "catalog_choice_outcome_unknown");
    }
    if (await currentSponsor() !== key.sponsorId) throw new RequestError(401, "sign_in_required");
    if (receipt === null) throw new RequestError(404, "catalog_choice_confirmation_unavailable");
    if (receipt?.workId !== key.workId || receipt.attempt !== key.attempt || receipt.state !== "closed" ||
        receipt.workVersion !== String(BigInt(key.workVersion) + 1n)) {
      throw new RequestError(503, "catalog_choice_outcome_unknown");
    }
    return catalogChoiceReply(requestRef, receipt);
  }

  async function handleCatalogProposal(event, method, [, organization, project, application, environment, connectionId, stage]) {
    const choicePath = stage === "choice";
    const scope = Object.freeze({ organization, project, application, environment });
    if (!engineeringAgentConnectionsEnabled || !sponsorEntryAvailable(scope) || method !== "POST" ||
        !uuid.test(organization) || !uuid.test(connectionId)) throw new RequestError(404, "not_found");
    if (event.headers?.origin !== origin) throw new RequestError(403, "origin_denied");
    if (event.headers?.[engineeringAgentHeader] !== undefined || event.headers?.[previewAgentHeader] !== undefined) {
      throw new RequestError(401, "sign_in_required");
    }
    const actor = await requireAccount(event);
    const { requestRef, presentationRef, choice } = readJson(event,
      choicePath ? ["requestRef", "presentationRef", "choice"] : ["requestRef"], 256);
    if (typeof requestRef !== "string" || !catalogProposalRequestRef.test(requestRef)) {
      throw new RequestError(400, "invalid_catalog_proposal_request");
    }
    if (choicePath && (typeof presentationRef !== "string" || !uuid.test(presentationRef) ||
        (choice !== "approve" && choice !== "decline"))) {
      throw new RequestError(400, "invalid_catalog_choice");
    }
    return withCatalogSponsor(event, scope, actor, connectionId, async ({ catalogProposalPreparation, catalogSponsorEntry }, currentSponsor) => {
      const unavailable = choicePath ? "catalog_choice_confirmation_unavailable" : "catalog_presentation_unavailable";
      const request = {
        actor, scope, connectionId, requestRef
      };
      const outcome = await (stage
        ? catalogProposalPreparation.readExisting(request)
        : catalogProposalPreparation.prepare(request));
      if (await currentSponsor() !== actor) throw new RequestError(401, "sign_in_required");
      if (outcome?.status === 404) {
        if (!choicePath) throw new RequestError(404, stage ? unavailable : "not_found");
        const closed = await catalogProposalPreparation.readChoiceReceipt({ ...request, presentationRef, choice });
        if (await currentSponsor() !== actor) throw new RequestError(401, "sign_in_required");
        if (closed?.status === 404) throw new RequestError(404, unavailable);
        if (closed?.status !== 200 || closed.result?.state !== "closed") {
          throw new RequestError(503, "catalog_choice_outcome_unknown");
        }
        return catalogChoiceReply(requestRef, closed.result);
      }
      const prepared = outcome?.result;
      if (outcome?.status !== 200 || prepared?.state !== "catalog_proposal_prepared" || prepared.requestRef !== requestRef ||
          (stage && prepared.replayed !== true)) {
        if (stage) throw new RequestError(503, unavailable);
        throw new RequestError(503, outcome?.error === "catalog_proposal_outcome_unknown"
          ? "catalog_proposal_outcome_unknown" : "catalog_proposal_unavailable");
      }
      const { workId, workVersion, attempt, threadId, proposalId, proposalDigest, expiresAt, replayed } = prepared;
      const response = {
        state: prepared.state, execution: "unavailable", requestRef,
        workId, workVersion, attempt, proposalId, proposalDigest, expiresAt, replayed
      };
      const key = Object.freeze({
        organization, project, application, environment, sponsorId: actor, connectionId,
        workId, workVersion, attempt, threadId, proposalId, proposalDigest
      });
      if (!stage) {
        try {
          await catalogSponsorEntry.startPresentation(key, currentSponsor);
        } catch {
          throw new RequestError(503, "catalog_presentation_outcome_unknown");
        }
        if (await currentSponsor() !== actor) throw new RequestError(401, "sign_in_required");
        return reply(200, response);
      }
      if (choicePath) return confirmCatalogChoice(catalogSponsorEntry, currentSponsor, key, requestRef, presentationRef, choice);

      let receipt;
      try {
        receipt = await catalogSponsorEntry.readPresentation(key);
      } catch {
        // Re-read the original protected checkpoint with the same request reference.
        throw new RequestError(503, "catalog_presentation_outcome_unknown");
      }
      if (await currentSponsor() !== actor) throw new RequestError(401, "sign_in_required");
      if (receipt === null) throw new RequestError(404, "catalog_presentation_unavailable");
      if (!receipt || receipt.workId !== workId || receipt.attempt !== attempt ||
          typeof receipt.workVersion !== "string" || !/^[1-9][0-9]{0,18}$/.test(receipt.workVersion) ||
          (receipt.workVersion !== workVersion && BigInt(receipt.workVersion) !== BigInt(workVersion) + 1n) ||
          typeof receipt.presentationRef !== "string" || !uuid.test(receipt.presentationRef)) {
        throw new RequestError(503, "catalog_presentation_outcome_unknown");
      }

      return reply(200, {
        ...response,
        state: "catalog_proposal_presented",
        workVersion: receipt.workVersion,
        presentation: {
          operation: "services.catalog.read",
          method: "GET",
          path: `/api/cloud/v1/organizations/${organization}/projects/${project}/applications/${application}/environments/${environment}/services`,
          receiptRef: receipt.presentationRef
        }
      });
    });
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

  async function handleDnsRecords(event, method, [, organization, project, application, environment]) {
    if (typeof dnsRecords !== "function" || !["GET", "POST"].includes(method) || !uuid.test(organization) || event.rawQueryString) {
      throw new RequestError(404, "not_found");
    }
    if (method === "POST" && event.headers?.origin !== origin) throw new RequestError(403, "origin_denied");
    const actor = await requireAccount(event);
    const scope = Object.freeze({ organization, project, application, environment });
    const change = method === "POST" ? readJson(event, ["action", "name", "type", "expectedVersion", "ttl", "values"]) : undefined;
    let result;
    try {
      result = await dnsRecords({ actor, scope, reading: method === "GET", change });
    } catch {
      throw new RequestError(503, method === "GET" ? "dns_read_unavailable" : "dns_change_unconfirmed");
    }
    return reply(result.status, result.body);
  }

  async function handleDnsProvider(event, method, [, organization, project, application, environment]) {
    if (method !== "POST" || typeof detectDnsProvider !== "function" || !uuid.test(organization) || event.rawQueryString) {
      throw new RequestError(404, "not_found");
    }
    if (event.headers?.origin !== origin) throw new RequestError(403, "origin_denied");
    const actor = await requireAccount(event);
    const registered = async () => (await records.registryApplications(actor, organization, project))
      ?.some(entry => entry.id === application && entry.environments?.includes(environment)) === true;
    if (!await registered()) throw new RequestError(404, "not_found");
    const hostname = normalizeDomainHostname(readJson(event, ["hostname"], 1024).hostname);
    if (!hostname) throw new RequestError(400, "invalid_domain_hostname");
    const result = await detectDnsProvider(hostname);
    if (await requireAccount(event) !== actor || !await registered()) throw new RequestError(404, "not_found");
    const zone = normalizeDomainHostname(result?.zone);
    const nameservers = result?.nameservers;
    if (result?.status !== "detected" || result.hostname !== hostname || !zone ||
        (zone !== hostname && !hostname.endsWith("." + zone)) || !Array.isArray(nameservers) ||
        !nameservers.length || nameservers.length > 16 || !nameservers.every(name => normalizeDomainHostname(name) === name) ||
        !["namecheap", "other"].includes(result.provider) ||
        (result.provider === "namecheap" && !["basic", "free", "premium", "hosting"].includes(result.profile))) {
      throw new RequestError(503, "dns_provider_unavailable");
    }
    const target = normalizeDomainHostname(result.routing?.target);
    const routing = result.routing?.state === "cname" && target && target !== hostname
      ? { state: "cname", target }
      : { state: ["address", "missing"].includes(result.routing?.state) ? result.routing.state : "unknown" };
    return reply(200, { scope: { organization, project, application, environment }, hostname, zone, nameservers,
      provider: result.provider, ...(result.provider === "namecheap" && { profile: result.profile }), routing });
  }

  async function handleHttpsStatus(event, method, [, organization, project, application, environment]) {
    if (method !== "GET" || typeof readHttpsStatus !== "function" || !uuid.test(organization) ||
        environment !== "production" || event.rawQueryString) throw new RequestError(404, "not_found");
    const actor = await requireAccount(event);
    const scope = Object.freeze({ organization, project, application, environment });
    const result = await readHttpsStatus({ actor, scope });
    if (await requireAccount(event) !== actor || result.status === 404) throw new RequestError(404, "not_found");
    if (result.status !== 200) throw new RequestError(503, "https_status_unavailable");
    return reply(200, result.body);
  }

  function deliverySessionBinding(event) {
    return createHmac("sha256", expectedKey).update("github-delivery-session\0" + sessionToken(event)).digest("hex");
  }

  async function handleGitHubDeliveryReturn(event, method, stage) {
    if ((!githubDeliveryAuthorization && !productionGitHubDeliveryAuthorization) || method !== "GET") {
      throw new RequestError(404, "not_found");
    }
    const actor = await requireAccount(event);
    if (typeof event.rawQueryString !== "string" || event.rawQueryString.length > 2048) {
      throw new RequestError(400, "invalid_github_return");
    }
    const query = new URLSearchParams(event.rawQueryString);
    const authorization = githubDeliveryReturnEnvironment(query) === "production"
      ? productionGitHubDeliveryAuthorization : githubDeliveryAuthorization;
    if (!authorization) throw new RequestError(404, "not_found");
    const location = await authorization.resume({
      stage, actor, query, sessionBinding: deliverySessionBinding(event),
      currentSession: async () => await requireAccount(event) === actor,
    });
    if (!location) throw new RequestError(409, "github_authorization_unconfirmed");
    const response = reply(303);
    response.headers.location = location;
    response.headers["referrer-policy"] = "no-referrer";
    return response;
  }

  async function handleProductionDeliverySetup(event, method, [, organization, project, application]) {
    const authorization = productionGitHubDeliveryAuthorization;
    if (!authorization || !uuid.test(organization) || !["GET", "POST"].includes(method)) {
      throw new RequestError(404, "not_found");
    }
    if (method === "POST" && event.headers?.origin !== origin) throw new RequestError(403, "origin_denied");
    const actor = await requireAccount(event);
    const scope = Object.freeze({ organization, project, application, environment: "production" });
    const registered = async () => {
      const apps = await records.registryApplications(actor, organization, project);
      return Boolean(apps?.some(app => app.id === application && app.environments?.includes(scope.environment)));
    };
    if (!await registered()) throw new RequestError(404, "not_found");
    if (method === "GET") {
      const setup = await authorization.readProductionSetup?.({ actor, scope });
      if (!setup || await requireAccount(event) !== actor || !await registered()) throw new RequestError(404, "not_found");
      const { phase, repository, connection } = setup;
      if (!["authorization_required", "review_required", "connected"].includes(phase) ||
          !repositoryName.test(repository?.name ?? "") ||
          (phase === "authorization_required" ? repository.id !== null : !/^[1-9][0-9]{0,19}$/.test(repository.id ?? ""))) {
        throw new RequestError(503, "delivery_setup_unavailable");
      }
      if (phase === "connected" && (connection?.repositoryId !== repository.id ||
          typeof connection.operationId !== "string" || !uuid.test(connection.operationId) ||
          typeof connection.ref !== "string" || !connection.ref.startsWith("refs/heads/"))) {
        throw new RequestError(503, "delivery_setup_unavailable");
      }
      return reply(200, { contract: "paige.cloud.delivery.setup.v1", scope, phase,
        repository: { id: repository.id, name: repository.name },
        ...(phase === "connected" && { connection: {
          operationId: connection.operationId, repositoryId: connection.repositoryId, ref: connection.ref,
        } }) });
    }
    const intent = readJson(event, ["action"]);
    if (intent.action !== "authorize") throw new RequestError(400, "invalid_delivery_setup_operation");
    const authorizationUrl = await authorization.begin({ scope, actor, sessionBinding: deliverySessionBinding(event) });
    if (!authorizationUrl || await requireAccount(event) !== actor || !await registered()) {
      throw new RequestError(404, "not_found");
    }
    return reply(200, { contract: "paige.cloud.delivery.setup.v1", scope, authorizationUrl });
  }

  async function handleDeliverySetup(event, method, [, organization, project, application]) {
    if (!deliverySetup || !uuid.test(organization) || !["GET", "POST"].includes(method)) throw new RequestError(404, "not_found");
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
          !/\/\/|\/$|\/-/.test(intent.ref)) {
        intent = { action: "connect", operationId: intent.operationId, repositoryId: intent.repositoryId, ref: intent.ref };
      } else if (intent.action === "rollback" && Object.keys(intent).length === 4 &&
          [intent.operationId, intent.expectedOperation, intent.targetOperationId].every(value => typeof value === "string" && uuid.test(value))) {
        intent = { action: "rollback", operationId: intent.operationId,
          expectedOperation: intent.expectedOperation, targetOperationId: intent.targetOperationId };
      } else {
        throw new RequestError(400, "invalid_delivery_setup_operation");
      }
    }

    if (intent?.action === "authorize" && githubDeliveryAuthorization) {
      const authorizationUrl = await githubDeliveryAuthorization.begin({ scope, actor, sessionBinding: deliverySessionBinding(event) });
      if (!authorizationUrl) throw new RequestError(404, "not_found");
      return reply(200, { contract: "paige.cloud.delivery.setup.v1", scope, authorizationUrl });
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
    const { phase, repository, eligibleRefs, actions, workflow, serving, rollback, authorizationUrl, connection } = setup;
    const connectionReceipt = connection && typeof connection.operationId === "string" && uuid.test(connection.operationId) &&
      typeof connection.repositoryId === "string" && /^[1-9][0-9]{0,19}$/.test(connection.repositoryId) &&
      connection.repositoryId === repository?.id && typeof connection.ref === "string" &&
      /^refs\/heads\/[A-Za-z0-9][A-Za-z0-9_/-]{0,119}$/.test(connection.ref) && !/\/\/|\/$|\/-/.test(connection.ref)
      ? { operationId: connection.operationId, repositoryId: connection.repositoryId, ref: connection.ref }
      : undefined;
    return reply(200, {
      contract: setup.contract, scope, phase, eligibleRefs,
      repository: repository && { id: repository.id, name: repository.name },
      ...(connectionReceipt && { connection: connectionReceipt }),
      actions: actions && { authorize: actions.authorize === true, connect: actions.connect === true, rollback: actions.rollback === true },
      workflow: workflow && { yaml: workflow.yaml, reviewUrl: workflow.reviewUrl },
      serving: serving && { url: serving.url, commit: serving.commit, operationId: serving.operationId },
      rollback: rollback && { commit: rollback.commit, operationId: rollback.operationId },
      ...(intent?.action === "authorize" && { authorizationUrl }),
    });
  }

  async function handleProductionConnectReview(event, method, [, organization, project, application]) {
    if (method !== "POST" || !productionRepositoryConnect || !uuid.test(organization)) {
      throw new RequestError(404, "not_found");
    }
    if (event.headers?.origin !== origin) throw new RequestError(403, "origin_denied");
    const actor = await requireAccount(event);
    const scope = Object.freeze({ organization, project, application, environment: "production" });
    const revalidate = async () => await requireAccount(event) === actor &&
      (await records.registryApplications(actor, organization, project))?.some(
        entry => entry.id === application && entry.environments?.includes(scope.environment)) === true;
    if (!await revalidate()) throw new RequestError(404, "not_found");
    const { action, operationId, repositoryId, ref, reviewedCommit, reviewToken } = readJson(event,
      ["action", "operationId", "repositoryId", "ref", "reviewedCommit", "reviewToken"], 4608);
    const prepare = action === "prepare" && reviewedCommit === undefined && reviewToken === undefined;
    const confirm = (action === "approve" || action === "connect") &&
      validProductionCommit(reviewedCommit) && typeof reviewToken === "string" && reviewToken.length <= 4096;
    if ((!prepare && !confirm) || typeof operationId !== "string" || !uuid.test(operationId) ||
        typeof repositoryId !== "string" || !/^[1-9][0-9]{0,19}$/.test(repositoryId) ||
        typeof ref !== "string" || !/^refs\/heads\/[A-Za-z0-9][A-Za-z0-9_/-]{0,119}$/.test(ref) || /\/\/|\/$|\/-/.test(ref)) {
      throw new RequestError(400, "invalid_connection_review");
    }
    const perform = productionRepositoryConnect[action];
    if (typeof perform !== "function") throw new RequestError(404, "not_found");
    const result = await perform({ actor, scope, operationId, repositoryId, ref, reviewedCommit, reviewToken,
      sessionBinding: deliverySessionBinding(event), revalidate });
    if (!await revalidate() || result?.status === 404) throw new RequestError(404, "not_found");
    if (result?.status === 409) throw new RequestError(409, "connection_review_changed");
    if (result?.status !== 200) throw new RequestError(503, "connection_review_unavailable");
    if (prepare) return reply(200, { scope, repository: result.repository, ref: result.ref,
      commit: result.commit, expiresAt: result.expiresAt, reviewToken: result.reviewToken });
    if (action === "approve") return reply(200, { scope, operationId: result.operationId, approvalId: result.approvalId });
    return reply(200, { scope, connection: result.connection });
  }

  async function handleProductionDeployment(event, method, [, organization, project, application, reviewId]) {
    const collection = !reviewId ? "discover" : ["saved", "lifecycle"].includes(reviewId) ? reviewId : null;
    const action = collection === "lifecycle" && method === "POST" ? "rollback" : collection;
    if (!productionDeployments || !uuid.test(organization) || !["GET", "POST"].includes(method) ||
        (collection ? (method !== "GET" && action !== "rollback") || typeof productionDeployments[action] !== "function" : !uuid.test(reviewId))) {
      throw new RequestError(404, "not_found");
    }
    if (!collection && typeof productionDeployments[method === "POST" ? "start" : "read"] !== "function") {
      throw new RequestError(404, "not_found");
    }
    if (method === "POST" && event.headers?.origin !== origin) throw new RequestError(403, "origin_denied");
    const actor = await requireAccount(event);
    const scope = Object.freeze({ organization, project, application, environment: "production" });
    const registered = async () => {
      const apps = await records.registryApplications(actor, organization, project);
      return apps?.some(app => app.id === application && app.environments?.includes(scope.environment)) === true;
    };
    if (!await registered()) throw new RequestError(404, "not_found");
    const revalidate = async () => await requireAccount(event) === actor && await registered();
    if (collection) {
      const options = { actor, scope, revalidate };
      if (action === "rollback") {
        const intent = readJson(event, ["operationId", "expectedReleaseId", "targetReleaseId"], 512);
        if (![intent.operationId, intent.expectedReleaseId, intent.targetReleaseId].every(id => typeof id === "string" && uuid.test(id)) ||
            intent.expectedReleaseId === intent.targetReleaseId) throw new RequestError(400, "invalid_rollback");
        Object.assign(options, intent);
      }
      const result = await productionDeployments[action](Object.freeze(options));
      if (!await revalidate() || result?.status === 404) throw new RequestError(404, "not_found");
      if (action === "rollback") {
        if (result?.status === 409) throw new RequestError(409, "deployment_rollback_changed");
        if ([200, 202].includes(result?.status) && result.operationId === options.operationId &&
            typeof result.workId === "string" && uuid.test(result.workId)) {
          return reply(result.status, { scope, operationId: result.operationId, workId: result.workId });
        }
      }
      if (result?.status === 200 && action === "lifecycle") {
        const deployment = projectProductionLifecycle(result.deployment);
        if (deployment) return reply(200, { scope, deployment });
      }
      if (result?.status === 200 && collection === "discover") {
        const reviews = projectProductionReviews(result.reviews);
        if (reviews) return reply(200, { scope, reviews });
      }
      if (result?.status === 200 && collection === "saved") {
        const deliveries = projectProductionDeliveries(result.deliveries);
        if (deliveries) return reply(200, { scope, deliveries });
      }
      throw new RequestError(503, "deployment_status_unconfirmed");
    }
    const selected = { actor, scope, reviewId, revalidate };
    const commit = method === "POST" ? readJson(event, ["commit"], 256).commit : undefined;
    if (method === "POST" && !validProductionCommit(commit)) throw new RequestError(400, "invalid_commit");

    const result = method === "POST"
      ? await productionDeployments.start(Object.freeze({ ...selected, commit }))
      : await productionDeployments.read(Object.freeze(selected));
    if (!await revalidate() || result?.status === 404) throw new RequestError(404, "not_found");
    if (method === "POST" && result?.status === 409) throw new RequestError(409, "deployment_review_changed");
    const deployment = result?.deployment;
    if ((result?.status !== 200 && !(method === "POST" && result?.status === 202)) ||
        deployment?.reviewId !== reviewId || typeof deployment.operationId !== "string" || !uuid.test(deployment.operationId) ||
        typeof deployment.workId !== "string" || !uuid.test(deployment.workId) || !validProductionCommit(deployment.commit) ||
        (commit !== undefined && deployment.commit !== commit) ||
        !["queued", "building", "built", "failed", "unconfirmed"].includes(deployment.state)) {
      throw new RequestError(503, "deployment_status_unconfirmed");
    }
    const response = reply(result.status, { scope, deployment: { reviewId, operationId: deployment.operationId,
      workId: deployment.workId, commit: deployment.commit, state: deployment.state } });
    if (result.status === 202) response.headers.location = event.rawPath;
    return response;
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

  async function handlePreviewUnit(event, method, [, organization, project, application, environment, unitId, content]) {
    if (!privatePreviewUnits || !uuid.test(organization) || (unitId && !uuid.test(unitId)) ||
        (content && !unitId) || (method !== "GET" && (method !== "POST" || content))) {
      throw new RequestError(404, "not_found");
    }
    const actor = await requireAccount(event);
    const scope = Object.freeze({ organization, project, application, environment });
    const sameScope = value => ["organization", "project", "application", "environment"]
      .every(field => value?.[field] === scope[field]);
    const applications = () => records.registryApplications(actor, organization, project);
    const previewScopeRegistered = apps => Array.isArray(apps) && apps.some(app =>
      app?.id === application && app.environments?.includes(environment) &&
      app.privatePreview?.blueprint === "hosted-private-preview-v1" &&
      app.privatePreview?.environment === environment);
    if (method === "GET" && !unitId) {
      const units = [];
      for (const unit of (await privatePreviewUnits.list()).filter(unit => sameScope(unit.scope))) {
        const readable = await privatePreviewUnits.execute(unit.id, { actor, scope, kind: "account",
          action: "metadata", registeredApplications: applications });
        if (readable?.status === 200) units.push(unit);
      }
      return reply(200, { units });
    }
    if (!unitId) throw new RequestError(404, "not_found");
    if (method === "GET") {
      const action = content === "content" ? "content" : "metadata";
      const result = await privatePreviewUnits.execute(unitId, { actor, scope, kind: "account",
        action, registeredApplications: applications });
      if (!result) throw new RequestError(404, "not_found");
      if (result.status !== 200) throw new RequestError(result.status, result.error);
      if (await requireAccount(event) !== actor) throw new RequestError(401, "sign_in_required");
      // Read unit metadata only after the scoped grant has admitted the request.
      const status = await privatePreviewUnits.status(unitId, scope);
      if (!status || !sameScope(status.scope)) throw new RequestError(404, "not_found");
      if (!content) return reply(200, status);
      return result.document ?? reply(200, result.result);
    }
    const intent = readJson(event, ["action", "account", "grantActions", "expiresAt", "operationId",
      "expectedOperation", "digest", "html", "submissionId", "decision"], maxPreviewRequestBytes);
    if (!["share", "revoke", "close", "publish", "rollback", "submit", "review"].includes(intent.action)) {
      throw new RequestError(400, "invalid_preview_operation");
    }
    if (["share", "revoke", "close"].includes(intent.action)) {
      const action = intent.action;
      const managementFields = { share: ["account", "grantActions", "expiresAt", "operationId"],
        revoke: ["account", "operationId"], close: ["operationId"] }[action];
      if (Object.keys(intent).some(key => key !== "action" && !managementFields.includes(key))) {
        throw new RequestError(400, "invalid_preview_operation");
      }
      if (intent.operationId !== undefined && !uuid.test(intent.operationId ?? "")) {
        throw new RequestError(400, "invalid_preview_operation");
      }
      if (action === "share") {
        const actions = new Set(["metadata", "content", "publish", "rollback", "submit", "review", "publish-reviewed"]);
        if (!uuid.test(intent.account ?? "") || !Array.isArray(intent.grantActions) || !intent.grantActions.length ||
            intent.grantActions.some(value => typeof value !== "string" || !actions.has(value)) ||
            typeof intent.expiresAt !== "string" || !Number.isFinite(Date.parse(intent.expiresAt))) {
          throw new RequestError(400, "invalid_preview_operation");
        }
      } else if (action === "revoke" && !uuid.test(intent.account ?? "")) {
        throw new RequestError(400, "invalid_preview_operation");
      }
      const sessionId = previewSessionId(event);
      if (!sessionId) throw new RequestError(401, "sign_in_required");
      const operationId = intent.operationId ?? randomUUID();
      const recipient = action === "close" ? null : intent.account;
      if (!previewScopeRegistered(await records.registryApplications(actor, organization, project))) {
        throw new RequestError(409, "preview_unit_denied");
      }
      if (action === "share" &&
          !previewScopeRegistered(await records.registryApplications(recipient, organization, project))) {
        throw new RequestError(409, "preview_unit_denied");
      }
      const revision = await privatePreviewUnits.revision(unitId, scope);
      if (revision === null || revision === undefined) throw new RequestError(404, "not_found");
      const authority = Object.freeze({
        kind: "management", action, unitId, unitRevision: revision, scope,
        actor, sessionId, operationId, recipient,
        async authorize(context) {
          try {
            if (context?.phase !== "before" || context.action !== action || context.unitId !== unitId ||
                context.unitRevision !== revision || !sameScope(context.scope) ||
                context.actor !== actor || context.sessionId !== sessionId ||
                context.operationId !== operationId || context.recipient !== recipient) return false;
            if (await requireAccount(event) !== actor || previewSessionId(event) !== sessionId) return false;
            if (!previewScopeRegistered(await records.registryApplications(actor, organization, project))) return false;
            if (action === "share" &&
                !previewScopeRegistered(await records.registryApplications(recipient, organization, project))) return false;
            if (typeof records.lockPrivatePreviewManagementAuthority !== "function") return false;
            const locked = await records.lockPrivatePreviewManagementAuthority(Object.freeze({
              actor, sessionId, scope, unitId, unitRevision: context.unitRevision, action,
              recipient, operationId
            }));
            return locked === true;
          } catch {
            return false;
          }
        }
      });
      const unit = action === "share"
        ? await privatePreviewUnits.share(unitId, { account: intent.account, actions: intent.grantActions,
          expiresAt: intent.expiresAt }, scope, authority)
        : action === "revoke" ? await privatePreviewUnits.revoke(unitId, intent.account, scope, authority)
          : await privatePreviewUnits.close(unitId, scope, authority);
      if (!unit) throw new RequestError(409, "preview_unit_denied");
      if (await requireAccount(event) !== actor) throw new RequestError(401, "sign_in_required");
      return reply(200, { id: unit.id, sharedWith: unit.grants.map(grant => grant.account).sort(),
        ...(unit.revokedAt && { revokedAt: unit.revokedAt }) });
    }
    const result = await privatePreviewUnits.execute(unitId, { actor, scope, kind: "account",
      action: intent.action, intent, registeredApplications: applications });
    if (!result) throw new RequestError(404, "not_found");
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
    const route = typeof path === "string" && path.startsWith(prefix + "/") ? path.slice(prefix.length) : "";
    const hostedOrigin = event.headers?.["x-paige-cloud-hosted-origin"];
    if (hostedOrigin !== undefined) {
      if (!hostedOrigins.has(hostedOrigin)) throw new RequestError(404, "not_found");
      if (method === "GET" && route === "/session") {
        await requireAccount(event);
        return reply(204);
      }
      const appPage = hostedApplicationPages.has(path);
      if ((method === "GET" || method === "HEAD") && (appPage || hostedApplicationAsset.test(path))) {
        let actor;
        try {
          actor = await requireAccount(event);
        } catch (error) {
          if (!(error instanceof RequestError) || error.status !== 401 || !appPage) throw error;
          return { statusCode: 303, headers: { location: "/sign-in", "cache-control": "no-store" }, body: "" };
        }
        if (typeof readHostedApplication !== "function") throw new RequestError(503, "application_unavailable");
        const result = await readHostedApplication({ origin: hostedOrigin, actor, path: appPage ? "/app/index.html" : path, method });
        if (!result) throw new RequestError(404, "not_found");
        if (await requireAccount(event) !== actor) throw new RequestError(401, "sign_in_required");
        return result;
      }
      if (method !== "POST" || !(hostedAccountPosts.has(route) || linkEnrollmentPosts.has(route))) {
        throw new RequestError(404, "not_found");
      }
      if (codeEnrollmentPosts.has(route) && allowsLinkEnrollment(hostedOrigin)) throw new RequestError(404, "not_found");
    }
    if (path === developerCapabilitiesPath) {
      if (method !== "GET") throw new RequestError(404, "not_found");
      await requireAccount(event);
      return reply(200, developerCapabilities(workloadObservation, productionDeployments, detectDnsProvider,
        Boolean(privatePreviewRelease), Boolean(engineeringAgentAccess),
        Boolean(engineeringAgentAccess) && !publicAccounts,
        engineeringAgentConnectionsEnabled && Boolean(engineeringAgentAccess), advertiseEngineeringAgentRenewal,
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
    const catalogProposal = typeof path === "string" && path.match(catalogProposalPath);
    if (catalogProposal) return handleCatalogProposal(event, method, catalogProposal);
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
    if (workload?.[5] === "dns-records" && !workload[6]) return handleDnsRecords(event, method, workload);
    if (workload?.[5] === "dns-provider" && !workload[6]) return handleDnsProvider(event, method, workload);
    if (workload?.[5] === "https-status" && !workload[6]) return handleHttpsStatus(event, method, workload);
    const setup = typeof path === "string" && path.match(deliverySetupPath);
    if (setup) return handleDeliverySetup(event, method, setup);
    const productionSetup = typeof path === "string" && path.match(productionDeliverySetupPath);
    if (productionSetup) return handleProductionDeliverySetup(event, method, productionSetup);
    const connectReview = typeof path === "string" && path.match(productionConnectReviewPath);
    if (connectReview) return handleProductionConnectReview(event, method, connectReview);
    const productionDeployment = typeof path === "string" && path.match(productionDeploymentPath);
    if (productionDeployment) return handleProductionDeployment(event, method, productionDeployment);
    if (path === githubDeliverySetupPath) return handleGitHubDeliveryReturn(event, method, "setup");
    if (path === githubDeliveryCallbackPath) return handleGitHubDeliveryReturn(event, method, "callback");
    if (path === githubDeploymentWebhookPath) {
      const receiver = event.headers?.["x-github-event"] === "workflow_run" && productionGitHubWorkflowReceiver
        ? productionGitHubWorkflowReceiver : githubDeploymentEvents;
      if (!receiver || method !== "POST") throw new RequestError(404, "not_found");
      return reply(await receiver(event));
    }
    const preview = typeof path === "string" && path.match(previewReleasePath);
    if (preview) return handlePrivatePreview(event, method, preview);
    const previewUnit = typeof path === "string" && path.match(previewUnitPath);
    if (previewUnit) return handlePreviewUnit(event, method, previewUnit);
    const registrySource = typeof path === "string" && path.match(registrySourcePath);
    if (registrySource) return handleRegistrySource(event, method, registrySource);
    const registry = typeof path === "string" && path.match(registryPath);
    if (registry) return handleRegistry(event, method, registry[1], registry[2]);
    if (!route) throw new RequestError(404, "not_found");
    if (method !== "GET" && event.headers?.origin !== (hostedOrigin ?? origin)) throw new RequestError(403, "origin_denied");
    if (linkEnrollmentPosts.has(route) && event.rawQueryString) throw new RequestError(404, "not_found");

    switch (method + " " + route) {
      case "POST /register":
      case "POST /register/resend": {
        if (!allowsLinkEnrollment(hostedOrigin)) throw new RequestError(404, "not_found");
        const start = route === "/register";
        const body = readJson(event, start ? ["firstName", "lastName", "email"] : ["email"]);
        const email = requireEmail(body.email);
        const firstName = start ? requireName(body.firstName) : undefined;
        const lastName = start ? requireName(body.lastName) : undefined;
        if (start && /\p{Cc}/u.test(firstName + lastName)) throw new RequestError(400, "invalid_name");
        await reserveEmail(event, "enrollment", email);
        const metadata = hostedEnrollment.metadata(hostedOrigin, email);
        try {
          if (start) await identity.signUp(email, { firstName, lastName, metadata });
          else await identity.resendCode(email, metadata);
        } catch (error) {
          // A registered address and a new address receive the same response. A resend is always explicit.
          if (start ? error.name !== "UsernameExistsException" : !noCodeRecipient.has(error.name)) throw error;
        }
        return reply(202, { next: "check_email" });
      }
      case "POST /register/complete": {
        if (!allowsLinkEnrollment(hostedOrigin)) throw new RequestError(404, "not_found");
        const body = readJson(event, ["link", "password"]);
        const proof = hostedEnrollment.redeem(hostedOrigin, body.link);
        if (!proof) throw new RequestError(400, "invalid_enrollment_link");
        const password = requirePassword(body.password, true);
        try {
          await identity.confirmSignUp(proof.email, proof.code, password, { hostedEnrollment: true });
        } catch (error) {
          if (error.name === "EnrollmentPasswordUnconfirmed") throw new RequestError(503, "enrollment_password_unverified");
          if (unusableEnrollmentCode.has(error.name)) throw new RequestError(400, "invalid_enrollment_link");
          throw error;
        }
        return reply(204);
      }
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

  return async (event, execution) => {
    try {
      if (event?.type === "REQUEST" && event.requestContext?.apiId === productionConversation?.apiId && authorizeProduction) {
        return await authorizeProduction(event, execution);
      }
      return await handle(event);
    } catch (error) {
      const [status, code] = error instanceof RequestError ? [error.status, error.code]
        : providerErrors.get(error?.name) ?? [503, "account_service_unavailable"];
      if (!(error instanceof RequestError) && !providerErrors.has(error?.name)) {
        // Name only: never log messages, tokens, codes or customer values.
        console.error("accounts request failed", error?.name ?? "UnknownError");
      }
      return reply(status, { error: code });
    }
  };
}
