import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";

const base = "/api/cloud/v1/delivery/github/";
export const githubDeliverySetupPath = base + "setup";
export const githubDeliveryCallbackPath = base + "callback";
const scopeId = /^[a-z0-9][a-z0-9-]{0,47}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const repositoryName = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_.-]{1,100}$/;
const positiveId = /^[1-9][0-9]{0,19}$/;
const witnessValue = /^[a-f0-9]{64}$/;
const tokenValue = /^[A-Za-z0-9_]{12,2048}$/;
const stateValue = /^[A-Za-z0-9_-]{1,1300}\.[A-Za-z0-9_-]{43}$/;
const installationPageLimit = 10;

function deploymentsLocation({ organization, project, application, environment }) {
  const target = new URLSearchParams({ application, environment });
  return `/mission-control#projects/${organization}/${project}/deployments?${target}`;
}

function providerId(value) {
  return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
}

// The hint selects a verifier. Only resume can validate the state and session.
export function githubDeliveryReturnEnvironment(query) {
  const states = query.getAll("state");
  if (states.length !== 1 || !stateValue.test(states[0])) return null;
  try {
    return JSON.parse(Buffer.from(states[0].split(".")[0], "base64url"))?.scope?.environment ?? null;
  } catch {
    return null;
  }
}

export function createGitHubDeliveryAuthorization({ origin, appSlug, clientId, clientSecret, stateKey,
  readRegistration, readAuthorization, recordAuthorization, request = fetch, clock = Date.now,
  allowProductionConsent = false, allowPreviewConsent = true, unifiedReleaseApp = false }) {
  const site = new URL(origin);
  if (site.protocol !== "https:" || site.origin !== origin || !/^[a-z0-9-]{1,100}$/.test(appSlug) ||
      !/^[A-Za-z0-9_.-]{8,100}$/.test(clientId) || typeof clientSecret !== "string" || clientSecret.length < 32 ||
      !Buffer.isBuffer(stateKey) || stateKey.length < 32 ||
      [readRegistration, readAuthorization, recordAuthorization].some(port => typeof port !== "function")) {
    throw new Error("GitHub delivery authorization requires its app and protected receipt ports");
  }
  const callbackUrl = origin + githubDeliveryCallbackPath;
  const eligibleEnvironment = environment => (allowPreviewConsent === true && environment === "preview") ||
    (allowProductionConsent === true && environment === "production");

  function mac(purpose, sessionBinding, value) {
    return createHmac("sha256", stateKey).update(JSON.stringify([clientId, purpose, sessionBinding, value])).digest("base64url");
  }

  function seal(state, sessionBinding) {
    const payload = Buffer.from(JSON.stringify(state)).toString("base64url");
    return payload + "." + mac("state", sessionBinding, payload);
  }

  function open(value, sessionBinding, stage) {
    if (!stateValue.test(value ?? "")) return null;
    const [payload, signature] = value.split(".");
    if (!timingSafeEqual(Buffer.from(signature), Buffer.from(mac("state", sessionBinding, payload)))) return null;
    const state = JSON.parse(Buffer.from(payload, "base64url"));
    if (state.stage !== stage || !Number.isSafeInteger(state.expires) || state.expires <= clock()) return null;
    return state;
  }

  function authorize(state, sessionBinding) {
    const signed = seal({ ...state, stage: "callback", challengeId: randomUUID() }, sessionBinding);
    const verifier = mac("pkce", sessionBinding, signed);
    const url = new URL("https://github.com/login/oauth/authorize");
    url.search = new URLSearchParams({ client_id: clientId, redirect_uri: callbackUrl, state: signed,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" });
    return url.href;
  }

  function install(state, sessionBinding) {
    const url = new URL("https://github.com/apps/" + appSlug + "/installations/new");
    url.searchParams.set("state", seal({ ...state, stage: "setup", mode: "install" }, sessionBinding));
    return url.href;
  }

  async function getJson(url, options, signal) {
    try {
      const response = await request(url, { ...options, signal, redirect: "error" });
      if ([401, 403, 404].includes(response.status)) return null;
      if (!response.ok) throw new Error();
      return { body: await response.json(), link: response.headers.get("link") ?? "" };
    } catch {
      throw new Error("GitHub authorization service unavailable");
    }
  }

  function providerHeaders(token) {
    return { accept: "application/vnd.github+json", authorization: "Bearer " + token,
      "x-github-api-version": "2026-03-10" };
  }

  async function readGitHubUser(token, signal) {
    const user = await getJson("https://api.github.com/user", { headers: providerHeaders(token) }, signal);
    return providerId(user?.body?.id);
  }

  async function discoverInstallation(repository, token, signal, environment) {
    const owner = repository.split("/")[0];
    const headers = providerHeaders(token);
    const seen = new Set();
    let total;
    let match;
    for (let page = 1; page <= installationPageLimit && !signal.aborted; page += 1) {
      const result = await getJson("https://api.github.com/user/installations?per_page=100&page=" + page, { headers }, signal);
      const { installations, total_count: count } = result?.body ?? {};
      if (!Array.isArray(installations) || installations.length > 100 ||
          !Number.isSafeInteger(count) || count < 0 || (total !== undefined && count !== total)) return null;
      total = count;
      for (const installation of installations) {
        const installationId = providerId(installation?.id);
        const login = installation?.account?.login;
        if (!installationId || seen.has(installationId) || installation.app_slug !== appSlug ||
            typeof login !== "string" || !login) return null;
        seen.add(installationId);
        if (login.toLowerCase() !== owner) continue;
        const unified = unifiedReleaseApp && environment === "production";
        const permissionKeys = unified ? ["contents", "metadata", "actions", "pull_requests"] : ["contents", "metadata"];
        const selections = unified ? ["selected", "all"] : ["selected"];
        const permissions = installation.permissions;
        if (match || !selections.includes(installation.repository_selection) || installation.suspended_at !== null ||
            typeof permissions !== "object" || permissions === null || Object.keys(permissions).length !== permissionKeys.length ||
            permissionKeys.some(permission => permissions[permission] !== "read")) return null;
        match = installationId;
      }
      if (seen.size > total) return null;
      if (!result.link.includes('rel="next"')) return seen.size === total ? { installationId: match ?? null } : null;
      if (seen.size >= total || !installations.length) return null;
    }
    return null;
  }

  async function readRepository(installationId, name, token, signal) {
    const headers = providerHeaders(token);
    for (let page = 1; !signal.aborted; page += 1) {
      const result = await getJson("https://api.github.com/user/installations/" + installationId +
        "/repositories?per_page=100&page=" + page, { headers }, signal);
      if (!Array.isArray(result?.body?.repositories)) return null;
      const repository = result.body.repositories.find(candidate =>
        typeof candidate?.full_name === "string" && candidate.full_name.toLowerCase() === name);
      if (repository) {
        const id = providerId(repository.id);
        if (!id || repository.permissions?.admin !== true || repository.archived || repository.disabled) return null;
        const githubUserId = await readGitHubUser(token, signal);
        return githubUserId ? { repositoryId: id, repository: repository.full_name, githubUserId } : null;
      }
      if (!result.link.includes('rel="next"')) return null;
    }
    throw new Error("GitHub authorization service unavailable");
  }

  return {
    async begin({ scope, actor, sessionBinding }) {
      const { organization, project, application, environment } = scope;
      if (!uuid.test(organization) || !scopeId.test(project) || !scopeId.test(application) ||
          !eligibleEnvironment(environment)) return null;
      const registration = await readRegistration({ actor, scope });
      if (!repositoryName.test(registration?.repository ?? "") || !witnessValue.test(registration.witness) ||
          (registration.repositoryId !== null && !positiveId.test(registration.repositoryId ?? ""))) return null;
      return authorize({ mode: "discover", scope: { organization, project, application, environment },
        repository: registration.repository.toLowerCase(), repositoryId: registration.repositoryId,
        witness: registration.witness, operationId: randomUUID(), expires: clock() + 600_000 }, sessionBinding);
    },

    async resume({ stage, query, actor, sessionBinding, currentSession }) {
      const expected = stage === "setup" ? ["state", "installation_id", "setup_action"] : ["state", "code", "error"];
      if (Array.from(query.keys()).some(key => !expected.includes(key) || query.getAll(key).length !== 1)) return null;
      const state = open(query.get("state"), sessionBinding, stage);
      if (!state || !eligibleEnvironment(state.scope?.environment)) return null;
      const scope = Object.freeze(state.scope);
      const current = async () => {
        if (clock() >= state.expires || !await currentSession()) return false;
        const registration = await readRegistration({ actor, scope });
        return clock() < state.expires && registration?.repository?.toLowerCase() === state.repository &&
          registration.repositoryId === state.repositoryId && registration.witness === state.witness;
      };
      if (!await current()) return null;

      if (stage === "setup") {
        const installationId = query.get("installation_id");
        if (!positiveId.test(installationId ?? "") || !["install", "update"].includes(query.get("setup_action"))) return null;
        // The browser-provided installation is only a selector until GitHub verifies the user/repository intersection.
        return authorize({ ...state, installationId }, sessionBinding);
      }

      const code = query.get("code");
      if (query.has("error") || !/^[A-Za-z0-9_-]{1,256}$/.test(code ?? "")) return null;
      const discovering = state.mode === "discover";
      let operation;
      if (!discovering) {
        if (!positiveId.test(state.installationId ?? "")) return null;
        operation = Object.freeze({ actor, scope, operationId: state.operationId,
          installationId: state.installationId, witness: state.witness, expiresAt: new Date(state.expires).toISOString() });
        const recorded = await readAuthorization(operation);
        if (recorded && recorded.operationId === operation.operationId &&
            recorded.installationId === operation.installationId && recorded.repository === state.repository &&
            positiveId.test(recorded.repositoryId ?? "") &&
            (state.repositoryId === null || recorded.repositoryId === state.repositoryId)) {
          return await current() ? deploymentsLocation(scope) : null;
        }
        if (recorded) return null;
      }
      if (clock() >= state.expires) return null;
      const signal = AbortSignal.timeout(12_000);
      const exchange = await getJson("https://github.com/login/oauth/access_token", { method: "POST",
        headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: callbackUrl,
          code_verifier: mac("pkce", sessionBinding, query.get("state")) }) }, signal);
      const token = exchange?.body?.access_token;
      if (typeof token !== "string" || !token.startsWith("ghu_") || !tokenValue.test(token)) return null;
      const selected = await discoverInstallation(state.repository, token, signal, scope.environment);
      if (!selected) return null;
      if (discovering) {
        const githubUserId = selected.installationId === null ? null : await readGitHubUser(token, signal);
        if (selected.installationId !== null && !githubUserId) return null;
        if (!await current()) return null;
        // The first exchange only discovers the installation. Pinning its ID
        // in a fresh signed state keeps receipt replay ahead of code exchange.
        return selected.installationId === null
          ? install(state, sessionBinding)
          : authorize({ ...state, mode: "existing", installationId: selected.installationId, githubUserId }, sessionBinding);
      }
      if (selected.installationId !== operation.installationId) return null;
      const observed = await readRepository(state.installationId, state.repository, token, signal);
      if (!observed || (state.repositoryId !== null && observed.repositoryId !== state.repositoryId) ||
          (state.mode === "existing" && observed.githubUserId !== state.githubUserId) || !await current()) return null;
      const proof = Object.freeze({ ...operation, ...observed });
      const written = await recordAuthorization(proof, current);
      return written === true ? deploymentsLocation(scope) : null;
    },
  };
}
