const base = "/api/cloud/auth";
const find = selector => document.querySelector(selector);
const status = find("[data-account-status]");
const failure = find("[data-account-error]") || status;
const credentials = find('[data-account-form="credentials"]');
const profile = find('[data-account-form="profile"]');
const workspace = find("[data-workspace]");
const links = find("[data-account-links]");
const publicReturn = new URLSearchParams(location.search).get("from");
const publicEntryControls = new Set(["get-started", "header-sign-in", "footer-sign-in", "integrations"]);
const entrySource = publicEntryControls.has(publicReturn) ? publicReturn : "";
const accountRoute = path => entrySource ? path + "?from=" + entrySource : path;
const hostedAccountReturn = document.body?.dataset.hostedAccountReturn;
const hostedReturn = hostedAccountReturn === "/account.html" ||
  /^\/app\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]*(?:\?entry=[a-zA-Z0-9_-]+)?$/.test(hostedAccountReturn ?? "")
  ? hostedAccountReturn : "";
const homeLink = find("[data-account-home]");
if (homeLink && location.pathname !== "/account") {
  if (entrySource) homeLink.href = "/#" + entrySource;
  homeLink.hidden = false;
}
const sessionUpdates = typeof BroadcastChannel === "function" ? new BroadcastChannel("paige-cloud-session") : null;

const screens = {
  "/sign-in": {
    title: "Sign in", action: "Sign in", path: "/sign-in", password: "current-password",
    links: [["Forgot password?", "/recover"], ["Create an account", "/signup"]]
  },
  "/signup": {
    title: "Create an account", intro: "Start with email verification.",
    action: "Request verification", path: "/sign-up",
    links: [["Already have an account? Sign in", "/sign-in"]]
  },
  "/verify-email": {
    title: "Verify your email", intro: "Enter your six-digit code and choose a password.",
    action: "Verify email", path: "/verify-email", code: true, password: "new-password",
    links: [["Sign in", "/sign-in"], ["Forgot password?", "/recover"]]
  },
  "/recover": {
    title: "Recover your account", intro: "Enter the email address associated with your account.",
    action: "Send reset code", path: "/recover", links: [["Back to sign in", "/sign-in"]]
  },
  "/reset-password": {
    title: "Reset your password", intro: "Enter the code you received and choose a new password.",
    action: "Reset password", path: "/reset-password", password: "new-password", code: true,
    links: [["Request another reset code", "/recover"]]
  }
};

const errors = {
  invalid_credentials: "Check your email address and password, then try again.",
  registration_unavailable: "New registrations are unavailable right now. You can still sign in or recover an existing account.",
  email_already_registered: "An account already exists for this address. Sign in or verify your email.",
  invalid_code: "Check the six-digit code and try again.",
  expired_code: "That code has expired. Request a new one.",
  enrollment_password_unverified: "Your email was verified. Use password recovery to finish setting up your sign-in.",
  recovery_sessions_unverified: "Your password changed. We could not confirm that other sessions ended. Sign in with your new password, then sign out to end them.",
  invalid_password: "Check the password requirements and try again.",
  invalid_email: "Enter a valid email address.",
  invalid_name: "Enter a name with no more than 120 characters.",
  invalid_identifier: "Use a lowercase ID that starts with a letter or number and contains only letters, numbers, or hyphens.",
  invalid_kind: "Choose Application or Service.",
  invalid_repository: "Enter the repository as owner/repository.",
  organization_exists: "Your first organization already exists. Reload the workspace to see it.",
  organization_changed: "The organization name changed in another session. Reload to see the current name.",
  try_again_later: "Too many attempts. Wait a minute, then try again."
};

async function requestJson(url, method, body) {
  const response = await fetch(url, {
    method, credentials: "same-origin", cache: "no-store",
    ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  });
  const result = response.headers.get("content-type")?.includes("application/json") ? await response.json() : null;
  if (!response.ok) {
    const error = new Error(errors[result?.error] ?? "PAIGE Cloud account access is temporarily unavailable. Try again.");
    error.status = response.status;
    error.code = result?.error;
    throw error;
  }
  return result;
}

function request(path, method = "GET", body) {
  return requestJson(base + path, method, body);
}

function showError(error) {
  failure.textContent = error.message;
  failure.hidden = false;
}

async function run(button, operation, isCurrent = () => true) {
  button.disabled = true;
  failure.textContent = "";
  if (failure !== status) failure.hidden = true;
  status.textContent = "Working…";
  try {
    await operation();
    if (isCurrent() && status.textContent === "Working…") status.textContent = "";
  } catch (error) {
    if (isCurrent()) {
      if (error.status === 401 && (workspace || (profile && !profile.hidden))) {
        clearWorkspace();
        location.replace("/sign-in");
      }
      else {
        if (failure !== status) status.textContent = "";
        showError(error);
      }
    }
  } finally {
    button.disabled = false;
  }
}

let screen;
let screenRevision = 0;
function showScreen(path, email = "", message = "", moveFocus = false) {
  screenRevision += 1;
  failure.textContent = "";
  failure.hidden = true;
  screen = screens[path] ?? screens["/sign-in"];
  document.title = screen.title + " · PAIGE Cloud";
  const heading = find("[data-account-heading]");
  heading.textContent = screen.title;
  find("[data-account-intro]").textContent = screen.intro ?? "";
  const signupSteps = find("[data-signup-steps]");
  if (signupSteps) {
    signupSteps.hidden = path !== "/signup" && path !== "/verify-email";
    signupSteps.closest("main").classList.toggle("account-with-steps", !signupSteps.hidden);
    for (const step of signupSteps.querySelectorAll("[data-signup-step]")) {
      if (step.dataset.signupStep === path) step.setAttribute("aria-current", "step");
      else step.removeAttribute("aria-current");
    }
  }
  status.textContent = message;
  credentials.reset();
  const password = credentials.elements.password;
  password.required = Boolean(screen.password);
  password.disabled = !screen.password;
  password.autocomplete = screen.password || "current-password";
  const choosingPassword = screen.password === "new-password";
  password.minLength = choosingPassword ? 15 : 1;
  password.maxLength = choosingPassword ? 256 : 512;
  if (choosingPassword) password.pattern = "\\S+";
  else password.removeAttribute("pattern");
  find("[data-password-field]").hidden = !screen.password;
  find("[data-password-note]").hidden = screen.password !== "new-password";
  credentials.elements.code.required = Boolean(screen.code);
  credentials.elements.code.disabled = !screen.code;
  find("[data-code-label]")?.replaceChildren("Six-digit code");
  find("[data-code-field]").hidden = !screen.code;
  find("[data-resend]").hidden = path !== "/verify-email";
  find("[data-account-submit]").textContent = screen.action;
  credentials.elements.email.value = email;
  links.replaceChildren(...screen.links.map(([label, href]) => {
    const link = document.createElement("a");
    link.href = accountRoute(href);
    link.textContent = label;
    return link;
  }));
  credentials.hidden = false;
  if (moveFocus) {
    heading.tabIndex = -1;
    heading.focus();
  }
}

function advance(path, email, message) {
  history.pushState(null, "", accountRoute(path));
  showScreen(path, email, message, true);
}

credentials?.addEventListener("submit", event => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(credentials));
  const submitted = screen.path;
  const revision = screenRevision;
  const isCurrent = () => screenRevision === revision;
  run(event.submitter, async () => {
    try {
      await request(submitted, "POST", values);
    } catch (error) {
      if (isCurrent() && submitted === "/sign-in" && error.code === "authenticator_required") {
        const code = credentials.elements.code;
        code.required = true;
        code.disabled = false;
        find("[data-code-field]").hidden = false;
        find("[data-code-label]")?.replaceChildren("Authenticator code");
        find("[data-account-submit]").textContent = "Verify and sign in";
        status.textContent = "Enter the current six-digit code from your authenticator app.";
        code.focus();
        return;
      }
      if (isCurrent() && submitted === "/sign-in" && error.code === "verification_required") {
        advance("/verify-email", values.email, "Verify your email before signing in.");
        return;
      }
      if (isCurrent() && submitted === "/sign-in" && ["invalid_code", "expired_code"].includes(error.code)) {
        credentials.elements.code.value = "";
        credentials.elements.code.focus();
        error.message = "Enter the current six-digit code from your authenticator app.";
      }
      throw error;
    }
    if (submitted === "/sign-in" || submitted === "/reset-password") sessionUpdates?.postMessage("changed");
    if (!isCurrent()) return;
    switch (submitted) {
      case "/sign-up": advance("/verify-email", values.email, "Check your inbox for a verification code."); break;
      case "/verify-email": advance("/sign-in", values.email, "Email verified. You can sign in now."); break;
      case "/recover": advance("/reset-password", values.email, "If a reset code can be sent, it will arrive by email."); break;
      case "/reset-password":
        advance("/sign-in", values.email, "Password reset. Sign in with your new password.");
        break;
      case "/sign-in":
        if (hostedReturn) await request("/session");
        if (isCurrent()) location.replace(hostedReturn || "/mission-control");
        break;
    }
  }, isCurrent);
});

find("[data-resend]")?.addEventListener("click", event => {
  const email = credentials.elements.email;
  if (!email.reportValidity()) return;
  const revision = screenRevision;
  const isCurrent = () => screenRevision === revision;
  run(event.currentTarget, async () => {
    await request("/resend-code", "POST", { email: email.value });
    if (isCurrent()) status.textContent = "If this account is eligible, a new code will arrive by email.";
  }, isCurrent);
});

async function readAccount() {
  try {
    return await request("/account");
  } catch (error) {
    if (error.status === 401) location.replace("/sign-in");
    else showError(error);
    return null;
  }
}

const organizationControl = find("[data-active-organization]");
const projectStatus = find("[data-project-status]");
const projectRetry = find("[data-project-retry]");
const projectList = find("[data-projects]");
const projectEditor = find("[data-create-project]");
const organizationEditor = find("[data-rename-organization]");
let organizations = [];
let projectRevision = 0;
let workspaceClosed = false;
const pendingDeliveryByScope = new Map();
const deliveryRecoveryStorageKey = "paige.cloud.delivery.pending.v1";
let deliveryRecoveryAccount = null;
const missionHeading = find("[data-mission-heading]");
const missionViewsReady = missionHeading && getComputedStyle(workspace)
  .getPropertyValue("--mission-operating-views").trim() === "1";
const releaseInventoryReady = missionViewsReady && getComputedStyle(workspace)
  .getPropertyValue("--mission-release-inventory").trim() === "1";
const developerPage = find("[data-developer-reference]");
const developerLink = find("[data-developer-link]");
const developerStatus = find("[data-developer-status]");
const developerOperations = find("[data-developer-operations]");
const developerRetry = find("[data-developer-retry]");
const developerProjects = developerPage?.querySelector('a[href="#projects"]');
const developerDeployments = developerPage?.querySelector('a[href="#deployments"]');
const developerBack = developerPage && commandElement("a", "mission-link");
if (developerBack) developerPage.querySelector(".developer-intro")?.after(developerBack);
const developerReady = developerPage && developerLink && missionViewsReady && getComputedStyle(workspace)
  .getPropertyValue("--mission-developer-reference").trim() === "1";
let developerRevision = 0;
const missionMenu = find("[data-mission-menu]");
const missionNavigation = find("#mission-navigation");
const legacyCompactMission = missionMenu && matchMedia("(max-width: 760px)");
const missionObservation = find("[data-mission-observation]");
const missionObservationLink = find("[data-mission-observation-link]");
let attentionScope;
let observabilityTarget;
let pendingReleaseEvidence;
let missionRouteRevision = 0;
const missionAtlas = find("[data-mission-atlas]");
const atlasStatus = find("[data-atlas-status]");
const atlasApps = find("[data-atlas-apps]");
const atlasOpen = find("[data-atlas-open]");
const atlasRetry = find("[data-atlas-retry]");
const atlasSelection = find("[data-atlas-selection]");
const atlasLinks = find("[data-atlas-links]");
const atlasReady = Boolean(missionViewsReady && missionAtlas &&
  getComputedStyle(workspace).getPropertyValue("--mission-workspace-map").trim() === "1");
const projectBack = find("[data-project-back]");
const setupPanel = find("[data-project-setup]");
const privatePreviewPanel = find("[data-private-preview]");
const focusedProjectsReady = Boolean(projectBack && setupPanel && missionViewsReady && getComputedStyle(workspace)
  .getPropertyValue("--mission-focused-project").trim() === "1");
const commandScope = find("[data-command-scope]");
const activeProject = find("[data-active-project]");
const activeEnvironment = find("[data-active-environment]");
const commandReady = Boolean(commandScope && activeProject && activeEnvironment && atlasReady && focusedProjectsReady &&
  getComputedStyle(workspace).getPropertyValue("--mission-command-center").trim() === "1");
const companyDirectory = find("[data-company-directory]");
const companyDashboard = find("[data-company-dashboard]");
const companyStatus = find("[data-company-status]");
const companySections = { overview: "Overview", applications: "Applications", repositories: "Repository connections", environments: "Environments" };
const companyRegistryHeadings = {
  overview: "Applications", "preview-setup": "Applications", applications: "Application registry",
  environments: "Environment registry", repositories: "Repository records", deployments: "Release records",
  infrastructure: "Registered workloads", configuration: "Configuration records", observability: "Project evidence"
};
const commandDialog = find("[data-mission-command-dialog]");
const commandFilter = find("[data-mission-command-filter]");
const railSetup = find("[data-mission-setup-entry]");
const catalogReady = Boolean(commandReady && companyDashboard && companyDirectory && commandDialog &&
  getComputedStyle(workspace).getPropertyValue("--mission-company-dashboard").trim() === "1");
const companyTopology = find("[data-company-topology]");
const topologyReady = Boolean(catalogReady && companyTopology && find("[data-atlas-destination]") &&
  getComputedStyle(workspace).getPropertyValue("--mission-company-topology").trim() === "1");
const registryWorkbenchReady = topologyReady &&
  getComputedStyle(workspace).getPropertyValue("--mission-registry-workbench").trim() === "1";
const configurationWorkbenchReady = registryWorkbenchReady &&
  getComputedStyle(workspace).getPropertyValue("--mission-configuration-workbench").trim() === "1";
const accessWorkbenchReady = configurationWorkbenchReady &&
  getComputedStyle(workspace).getPropertyValue("--mission-access-workbenches").trim() === "1";
const deliveryWorkbenchReady = accessWorkbenchReady &&
  getComputedStyle(workspace).getPropertyValue("--mission-delivery-workbenches").trim() === "1";
const serviceWorkbenchReady = deliveryWorkbenchReady &&
  getComputedStyle(workspace).getPropertyValue("--mission-service-workbenches").trim() === "1";
const organizationSection = find(".mission-organization");
const accessWorkbench = accessWorkbenchReady && organizationSection ? commandElement("div", "access-workbench") : null;
if (accessWorkbench) organizationSection.append(accessWorkbench);
let accessWorkbenchRevision = 0;
const compactMission = topologyReady ? matchMedia("(max-width: 639px)") : legacyCompactMission;
const mapFocus = find("[data-map-focus]");
const mapLegend = find("[data-map-legend]");
const mapArrange = find("[data-map-arrange]");
const mapMinimap = find("[data-map-minimap]");
const atlasFacts = find("[data-atlas-facts]");
const atlasDestination = find("[data-atlas-destination]");
if (topologyReady) workspace.classList.add("mission-command-room", "intelligent-command");
const missionCatalog = [
  [["overview", "Mission Control"], ["organization", "Organizations & members"], ["projects", "Projects & applications"], ["environments", "Environments"], ["workspaces", "Workspaces", "Engineering workspace leases are unavailable here. Use Projects & applications to manage registered Cloud resources."]],
  [["repositories", "Repository connections"], ["deployments", "Deployments"], ["infrastructure", "Infrastructure / compute"], ["domains", "Domains & Edge", "Check a custom hostname and manage DNS for an application environment."]],
  [["databases", "Databases", "Application database management is unavailable in this workspace."], ["storage", "Object storage", "Application object storage is unavailable in this workspace."], ["functions", "APIs & functions", "Function management is unavailable in this workspace."], ["events", "Events, queues & jobs", "Event and job management is unavailable in this workspace."], ["configuration", "Configuration"], ["secrets", "Secrets & credentials", "Vault-backed credential management is unavailable in this workspace."]],
  [["execution", "Agent execution", "Agent execution is unavailable in this workspace."], ["observability", "Observability"], ["recovery", "Incidents & recovery", "Recovery controls are unavailable in this workspace. Use Deployments to review release evidence."], ["backups", "Backups & restore", "Application backup and restore is unavailable in this workspace."], ["usage", "Usage & costs", "Scoped resource and cost readback is unavailable in this workspace."]],
  [["developer", "Developer Platform"], ["security", "Security & access", "Organization access management is unavailable in this workspace. Use Account & sessions for your own sign-in settings."], ["account", "Account & sessions"]]
];

const commercialReady = Boolean(serviceWorkbenchReady && companyDirectory &&
  getComputedStyle(workspace).getPropertyValue("--mission-commercial-experience").trim() === "1");
const commercialFamilies = new Map([
  ["service-build", ["Build & Deploy", "Engineering workspaces, source and releases.", ["workspaces", "repositories", "deployments"]]],
  ["service-backend", ["Backend Services", "Databases, storage and application interfaces.", ["databases", "storage", "functions"]]],
  ["service-edge", ["Edge & Network", "Domains, certificates and traffic.", ["domains"]]],
  ["service-infrastructure", ["Infrastructure", "Workloads, health and configuration.", ["infrastructure", "configuration"]]],
  ["service-intelligence", ["Intelligence & Automation", "Agents, events, queues and scheduled work.", ["events", "execution"]]],
  ["service-governance", ["Security & Governance", "Access, policy and credential references.", ["secrets", "security"]]],
  ["service-operations", ["Operations", "Reliability, recovery and cost evidence.", ["observability", "recovery", "backups", "usage"]]]
]);
const commercialDestinations = new Map(missionCatalog.flat().map(row => [row[0], row]));
const commercialPairSections = new Set(["overview", "repositories", "deployments", "infrastructure", "configuration", "observability", "security"]);
let commercial;
let commercialAccount;

function commercialPreference() {
  if (!commercialAccount) return {};
  try { return JSON.parse(sessionStorage.getItem("paige-cloud-workspace-" + commercialAccount)) ?? {}; }
  catch { return {}; }
}
function setCommercialPreference(value) {
  if (!commercialAccount) return;
  try { sessionStorage.setItem("paige-cloud-workspace-" + commercialAccount, JSON.stringify(value)); }
  catch { /* Availability of browser session storage is optional. */ }
}
function rememberCommercialRoute(scope) {
  if (!commercialReady || !scope || ["developer", "preview-setup"].includes(scope.section) || !companyReturn(location.hash)) return;
  const current = commercialPreference();
  if (current.restore && current.last !== location.hash) {
    setCommercialPreference({ restore: true, last: location.hash });
  }
}
function commercialSelection(target, records) {
  if (!target) return null;
  const application = records.find(record => record.id === target.get("application"));
  const environment = target.get("environment");
  return application && (!environment || application.environments.includes(environment))
    ? { application, environment } : null;
}
function scopeResourceQuery(scope, destination) {
  if (!scope) return null;
  const origin = scope.section === "developer" ? companyReturn(scope.registeredTarget?.get("return")) : scope;
  if (!origin || origin.organization !== scope.organization || origin.project !== scope.project) return null;
  const target = origin.registeredTarget;
  const requiresPair = commercialPairSections.has(destination);
  return target?.has("application") && (!requiresPair || target.has("environment")) ? target : null;
}
function commercialLink(route, title = commercialDestinations.get(route)?.[1]) {
  const anchor = commandElement("a", "", title);
  anchor.dataset.missionRoute = route;
  anchor.href = "#" + route;
  return anchor;
}
function commercialGroup(title) {
  const group = commandElement("div", "mission-nav-group");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", title);
  group.append(commandElement("p", "", title));
  return group;
}
function installCommercialWorkspace() {
  workspace.classList.add("commercial-workspace");
  missionNavigation.classList.add("commercial-navigation");
  projectBack.textContent = "Organization Headquarters";
  const heading = companyDirectory.querySelector("h2");
  heading.textContent = "Projects";
  const oldGroups = missionNavigation.querySelectorAll(".mission-nav-group");
  const existing = new Map([...missionNavigation.querySelectorAll("[data-mission-route]")].map(a => [a.dataset.missionRoute, a]));
  const account = find("[data-mission-account]");
  const headquarters = commercialLink("hq", "Organization Headquarters");
  headquarters.href = "#overview";
  const projectNav = existing.get("overview");
  const projectDirectory = existing.get("projects");
  const usage = commercialLink("usage", "Usage & billing");
  usage.dataset.commercialOrganization = "";
  const activity = commercialLink("observability", "Activity & evidence");
  activity.dataset.commercialOrganization = "";
  const orgGroup = commercialGroup("Organization");
  orgGroup.append(headquarters, projectDirectory, existing.get("organization"), usage, activity);
  const projectGroup = commercialGroup("Project workspace");
  const projectRegistry = commercialLink("projects");
  projectGroup.append(projectNav, projectRegistry, existing.get("environments"));
  const services = commercialGroup("Services");
  const families = [];
  const catalog = commandElement("section", "commercial-catalog");
  catalog.setAttribute("aria-labelledby", "commercial-catalog-heading");
  const catalogTitle = commandElement("h2", "", "Service catalog");
  catalogTitle.id = "commercial-catalog-heading";
  const cards = commandElement("div", "commercial-family-grid");
  catalog.append(catalogTitle, cards);
  for (const [route, [title, description, routes]] of commercialFamilies) {
    const menu = commandElement("details", "commercial-family-menu");
    menu.append(commandElement("summary", "", title), commercialLink(route, title + " overview"),
      ...routes.map(key => existing.get(key)));
    services.append(menu);
    const card = commercialLink(route, "");
    card.className = "commercial-family-card";
    card.append(commandElement("strong", "", title), commandElement("span", "", description));
    cards.append(card);
    families.push({ route, routes, menu });
  }
  const access = commercialGroup("Access");
  access.append(existing.get("developer") ?? developerLink, account);
  oldGroups.forEach(group => group.remove());
  missionNavigation.append(orgGroup, projectGroup, services, access);
  const home = commandElement("div", "commercial-hq");
  const portfolio = commandElement("div", "commercial-portfolio");
  const settings = commandElement("section", "mission-panel commercial-preferences");
  const choice = commandElement("label", "commercial-restore", "Restore the last authorized workspace in this tab");
  const restore = document.createElement("input");
  restore.type = "checkbox";
  choice.prepend(restore);
  restore.addEventListener("change", () => {
    const previous = commercialPreference();
    setCommercialPreference(restore.checked ? { restore: true, last: previous.last } : {});
  });
  const message = commandElement("p", "mission-state");
  message.setAttribute("role", "status");
  const manage = commercialLink("projects", "Manage projects");
  manage.className = "mission-link";
  settings.append(commandElement("h2", "", "Workspace preferences"),
    commandElement("p", "", "Choose a project to work with its applications and environments."),
    manage, choice, message);
  companyDirectory.before(home);
  portfolio.append(companyDirectory, settings);
  home.append(portfolio, catalog);
  return { home, headquarters, orgGroup, projectGroup, services, families, restore, message };
}
function showCommercialNavigation(view, scope) {
  if (!commercial) return;
  const current = scope?.section ?? view;
  commercial.orgGroup.hidden = Boolean(scope);
  commercial.projectGroup.hidden = !scope;
  commercial.services.hidden = !scope && !commercialFamilies.has(view);
  commercial.home.hidden = view !== "overview";
  workspace.toggleAttribute("data-commercial-family", commercialFamilies.has(current));
  commercial.restore.checked = commercialPreference().restore === true;
  if (view === "overview") commercial.headquarters.setAttribute("aria-current", "page");
  else commercial.headquarters.removeAttribute("aria-current");
  for (const { route, routes, menu } of commercial.families) menu.open = current === route || routes.includes(current);
}
function scopedEnvironmentPath(scope) {
  return "/api/cloud/v1/organizations/" + encodeURIComponent(scope.organization) +
    "/projects/" + encodeURIComponent(scope.project) + "/applications/" + encodeURIComponent(scope.application) +
    "/environments/" + encodeURIComponent(scope.environment);
}

function addScopedWorkbenchCheck(item, scope, {label, path, schema, waiting, signIn, retry, render, onRead}) {
  const base = scopedEnvironmentPath(scope);
  const button = commandElement("button", "plain-button", label);
  button.type = "button";
  const status = commandElement("p");
  status.setAttribute("role", "status");
  button.addEventListener("click", async () => {
    const route = location.hash;
    const current = () => !workspaceClosed && item.isConnected && location.hash === route;
    if (button.getAttribute("aria-disabled") === "true") return;
    button.setAttribute("aria-disabled", "true");
    status.textContent = waiting;
    try {
      onRead?.();
      const result = await requestJson(base + path, "GET");
      if (!current()) return;
      if (schema && (result?.schema !== schema || !Object.entries(scope).every(([key, value]) => result.scope?.[key] === value))) {
        throw new Error("Unexpected service scope");
      }
      render(status, result);
    } catch (error) {
      if (!current()) return;
      status.textContent = error.status === 401 ? signIn
        : [403, 404].includes(error.status) ? "Service evidence is unavailable in this environment."
        : error.status === 409 ? "The serving release changed. Check again."
        : retry;
    } finally {
      if (current()) button.removeAttribute("aria-disabled");
    }
  });
  item.append(button, status);
}

function workbenchCheckTime(value) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return null;
  const time = commandElement("time", "", new Date(value).toLocaleString());
  time.dateTime = value;
  return time;
}

const engineeringGrantId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const engineeringCredentialFormat = /^pcag_v1\.[a-f0-9-]{36}\.[a-zA-Z0-9_-]{43}\.[a-zA-Z0-9_-]{43}$/;
const pendingEngineeringGrants = new Map();

function validEngineeringGrant(grant) {
  return typeof grant?.id === "string" && engineeringGrantId.test(grant.id) &&
    typeof grant.issuedAt === "string" && typeof grant.expiresAt === "string" &&
    Number.isFinite(Date.parse(grant.issuedAt)) && Date.parse(grant.expiresAt) > Date.parse(grant.issuedAt);
}

function addRenewableAgentControls(section, scope) {
  const path = scopedEnvironmentPath(scope) + "/engineering-agent-connections";
  const route = location.hash;
  const current = () => section.isConnected && !workspaceClosed && location.hash === route;
  const heading = commandElement("h4", "", "Renewable connections");
  const status = commandElement("p");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  const form = commandElement("form", "registry-editor");
  const label = commandElement("label", "", "Connection request");
  const request = commandElement("textarea", "agent-credential-field");
  request.required = true;
  request.maxLength = 512;
  request.rows = 3;
  request.spellcheck = false;
  request.setAttribute("autocomplete", "off");
  const approve = commandElement("button", "button button-dark", "Approve connection");
  approve.type = "submit";
  label.append(request);
  form.append(commandElement("p", "account-note", "Paste the request from your Agent client. It contains the connection ID and public key. The client keeps its private key."), label, approve);
  const list = commandElement("ul", "agent-grant-list");
  list.setAttribute("aria-label", "Renewable Engineering Agent connections");
  const actions = commandElement("div", "registry-actions");
  const refresh = commandElement("button", "plain-button", "Refresh connections");
  const next = commandElement("button", "plain-button", "Next connections");
  refresh.type = next.type = "button";
  form.hidden = next.hidden = true;
  actions.append(refresh, next);
  section.append(heading, status, form, list, actions);
  let pageAfter;
  let nextCursor;
  let busy = false;

  const states = {
    eligible: "Eligible for renewal",
    pending_admission: "Awaiting qualification",
    revoked: "Revoked"
  };

  async function load(after, announcement) {
    status.textContent = "Checking connections…";
    form.hidden = true;
    list.replaceChildren();
    next.hidden = true;
    nextCursor = undefined;
    const page = await requestJson(path + (after ? "?after=" + encodeURIComponent(after) : ""), "GET");
    if (!current()) return;
    const entries = page?.connections;
    if (!Array.isArray(entries) || entries.length > 30 || typeof page.approvalsAvailable !== "boolean" ||
        (page.nextCursor !== null && (typeof page.nextCursor !== "string" ||
          !entries.length || page.nextCursor !== entries[entries.length - 1]?.id)) ||
        entries.some(connection => typeof connection?.id !== "string" ||
          !engineeringGrantId.test(connection.id) || !Object.hasOwn(states, connection.state) ||
          !Number.isFinite(Date.parse(connection.acceptedAt)))) {
      throw new Error("The connection list could not be verified.");
    }
    pageAfter = after;
    nextCursor = page.nextCursor;
    next.hidden = !nextCursor;
    form.hidden = !page.approvalsAvailable;
    const message = page.approvalsAvailable
      ? (entries.length ? "" : "No renewable connections in this environment.")
      : "New approvals and renewal are paused. Existing connections can still be revoked.";
    status.textContent = announcement || message;
    for (const connection of entries) {
      const row = commandElement("li");
      const id = commandElement("span", "agent-grant-id");
      id.append(commandElement("code", "", connection.id));
      const state = commandElement("span", "",
        !page.approvalsAvailable && connection.state === "eligible" ? "Renewal paused" : states[connection.state]);
      row.append(id, state);
      if (connection.state !== "revoked") {
        const revoke = commandElement("button", "plain-button", "Revoke");
        revoke.type = "button";
        revoke.setAttribute("aria-label", "Revoke connection " + connection.id);
        revoke.addEventListener("click", () => perform(async () => {
          await change("DELETE", path + "/" + encodeURIComponent(connection.id), undefined, pageAfter, "Connection revoked.");
        }, revoke));
        row.append(revoke);
      }
      list.append(row);
    }
  }

  async function perform(operation, control) {
    if (busy || !current()) return;
    busy = true;
    control.disabled = true;
    try {
      await operation();
    } catch (error) {
      if (current()) {
        status.textContent = error.status === 404 ? "Renewable connections are unavailable in this environment."
          : error.status === 401 ? "Sign in again to manage connections."
          : error.message;
      }
    } finally {
      busy = false;
      control.disabled = false;
    }
  }

  async function change(method, destination, payload, after, confirmation) {
    try {
      await requestJson(destination, method, payload);
    } catch (error) {
      if (error.status >= 400 && error.status < 500) throw error;
      if (current()) {
        status.textContent = "The change outcome is unknown. Refresh connections before retrying.";
        form.hidden = next.hidden = true;
        list.replaceChildren();
        nextCursor = undefined;
      }
      return;
    }
    if (!current()) return;
    if (method === "POST") form.reset();
    try {
      await load(after, confirmation);
    } catch {
      if (current()) status.textContent = confirmation + " The connection list could not be refreshed. Try refreshing it.";
    }
  }

  form.addEventListener("submit", event => {
    event.preventDefault();
    void perform(async () => {
      let intent;
      try { intent = JSON.parse(request.value); } catch { throw new Error("Paste a valid connection request from your Agent client."); }
      if (!intent || Object.keys(intent).length !== 2 || typeof intent.connectionId !== "string" ||
          !engineeringGrantId.test(intent.connectionId) || typeof intent.publicKey !== "string" ||
          !/^[A-Za-z0-9_-]{43}$/.test(intent.publicKey)) {
        throw new Error("Use a request containing a connection ID and an Ed25519 public key.");
      }
      await change("POST", path, { connectionId: intent.connectionId, publicKey: intent.publicKey },
        undefined, "Connection approved. Qualification determines when the Agent can renew.");
    }, approve);
  });
  refresh.addEventListener("click", () => perform(() => load(undefined), refresh));
  next.addEventListener("click", () => perform(() => load(nextCursor), next));
  queueMicrotask(() => void perform(() => load(undefined), refresh));
}

function addEngineeringGrantControls(section, scope) {
  const environmentPath = scopedEnvironmentPath(scope);
  const grantsPath = environmentPath + "/engineering-agents";
  const catalogPath = environmentPath + "/services";
  const route = location.hash;
  const current = () => !workspaceClosed && section.isConnected && location.hash === route;
  const actions = commandElement("div", "agent-grant-actions");
  const status = commandElement("p");
  const handoff = commandElement("div", "agent-grant-handoff");
  const records = commandElement("div");
  const button = label => {
    const control = commandElement("button", "plain-button", label);
    control.type = "button";
    return control;
  };
  const refresh = button("Manage Agent access");
  const issue = button("Connect Engineering Agent");
  let busy = false;
  let ready = false;
  let credential;
  let shownGrant;
  let credentialLifetime;
  let credentialExpiry;
  status.setAttribute("role", "status");
  issue.hidden = true;
  actions.append(refresh, issue);
  section.append(commandElement("p", "", "View and manage Agent access for this environment."),
    actions, status, handoff, records);

  function forgetCredential() {
    credentialLifetime?.abort();
    clearTimeout(credentialExpiry);
    handoff.replaceChildren();
    credential = undefined;
    shownGrant = undefined;
    issue.disabled = busy || !ready;
  }

  function showCredential(grant) {
    credential = grant.token;
    shownGrant = grant.id;
    const heading = commandElement("h4", "", "Connection details");
    heading.tabIndex = -1;
    const field = commandElement("input", "agent-credential-field");
    field.id = "engineering-agent-credential";
    field.setAttribute("aria-label", "Engineering Agent credential");
    field.readOnly = true;
    field.spellcheck = false;
    field.autocomplete = "off";
    field.hidden = true;
    const show = button("Show credential");
    const copy = button("Copy credential");
    const done = button("Close connection details");
    const sharing = commandElement("div", "agent-grant-actions");
    credentialLifetime = new AbortController();
    const lifecycle = { once: true, signal: credentialLifetime.signal };
    window.addEventListener("pagehide", forgetCredential, lifecycle);
    window.addEventListener("hashchange", forgetCredential, lifecycle);
    credentialExpiry = setTimeout(forgetCredential, Math.max(0, Date.parse(grant.expiresAt) - Date.now()));
    done.addEventListener("click", () => {
      forgetCredential();
      issue.focus();
    });
    copy.addEventListener("click", async () => {
      if (!current() || !credential) return;
      if (Date.parse(grant.expiresAt) <= Date.now()) return forgetCredential();
      try {
        await navigator.clipboard.writeText(credential);
        if (copy.isConnected) status.textContent = "Credential copied.";
      } catch {
        if (copy.isConnected) status.textContent = "Could not copy the credential. Show it to select it manually.";
      }
    });
    show.setAttribute("aria-expanded", "false");
    show.setAttribute("aria-controls", field.id);
    show.addEventListener("click", () => {
      if (!current()) return forgetCredential();
      if (Date.parse(grant.expiresAt) <= Date.now()) {
        forgetCredential();
        status.textContent = "The credential expired. Connect the agent again if it still needs access.";
        issue.focus();
        return;
      }
      const visible = show.getAttribute("aria-expanded") === "true";
      field.value = visible ? "" : credential;
      field.hidden = visible;
      show.setAttribute("aria-expanded", String(!visible));
      show.textContent = visible ? "Show credential" : "Hide credential";
      if (!visible) {
        field.focus();
        field.select();
      }
    });
    const endpoint = commandElement("code", "", location.origin + catalogPath);
    const expires = commandElement("p");
    expires.append("Expires ", workbenchCheckTime(grant.expiresAt), ".");
    sharing.append(show, copy, done);
    handoff.replaceChildren(heading, expires,
      commandElement("p", "", "Give the credential to the intended agent through its private credential input. It is shown only here."),
      commandElement("p", "", "The agent sends it in the X-Paige-Engineering-Agent header to:"),
      endpoint, sharing, field);
    return heading;
  }

  function renderGrants(grants) {
    const list = commandElement("ul", "agent-grant-list");
    list.setAttribute("aria-label", "Recorded Engineering Agent grants");
    for (const grant of grants) {
      const row = commandElement("li");
      const unexpired = Date.parse(grant.expiresAt) > Date.now();
      const identity = commandElement("div", "agent-grant-id");
      identity.append("Grant ID ", commandElement("code", "", grant.id));
      const detail = commandElement("div");
      if (grant.revokedAt !== null) detail.append("Revoked ", workbenchCheckTime(grant.revokedAt));
      else detail.append(unexpired ? "Expires " : "Expired ", workbenchCheckTime(grant.expiresAt));
      row.append(identity, detail);
      if (grant.revokedAt === null && unexpired) {
        const revoke = button("Revoke");
        revoke.setAttribute("aria-label", "Revoke grant " + grant.id);
        revoke.addEventListener("click", () => changeAccess(async () => {
          await requestJson(grantsPath + "/" + grant.id, "DELETE");
          if (current()) status.textContent = "Agent access revoked.";
        }, "Could not confirm revocation. Refresh access to check this grant."));
        row.append(revoke);
      }
      list.append(row);
    }
    records.replaceChildren(grants.length ? list : commandElement("p", "", "No Agent grants for this environment."));
  }

  async function readGrants() {
    const result = await requestJson(grantsPath, "GET");
    if (!current()) return;
    const grants = result?.agents;
    if (!Array.isArray(grants) || grants.length > 32 || grants.some(grant => !validEngineeringGrant(grant) ||
        (grant.revokedAt !== null && (typeof grant.revokedAt !== "string" || !Number.isFinite(Date.parse(grant.revokedAt)))))) {
      throw new Error("Unexpected Engineering Agent grant records");
    }
    renderGrants(grants);
    if (shownGrant && !grants.some(grant => grant.id === shownGrant && grant.revokedAt === null)) forgetCredential();
    const pending = pendingEngineeringGrants.get(grantsPath);
    const recorded = grants.find(grant => grant.id === pending);
    const canIssue = result.canIssue !== false;
    ready = canIssue;
    issue.hidden = !canIssue;
    refresh.textContent = "Refresh access";
    if (!canIssue) {
      pendingEngineeringGrants.delete(grantsPath);
      if (status.textContent === "Checking Agent access…") status.textContent = "New Agent connections require qualified admission.";
      return;
    }
    if (pending && !recorded) {
      status.textContent = "The previous request is unconfirmed. Connect to retry the same request.";
    } else if (recorded?.revokedAt === null && Date.parse(recorded.expiresAt) > Date.now()) {
      ready = false;
      status.textContent = "The previous grant was recorded. Its credential cannot be recovered. Revoke it before connecting again.";
    } else if (recorded) {
      pendingEngineeringGrants.delete(grantsPath);
    }
  }

  async function changeAccess(action, retry) {
    if (busy || !current()) return;
    busy = true;
    section.setAttribute("aria-busy", "true");
    for (const control of section.querySelectorAll("button")) control.disabled = true;
    status.textContent = "Checking Agent access…";
    let completed = false;
    try {
      await action();
      completed = true;
      if (current()) await readGrants();
      if (current() && status.textContent === "Checking Agent access…") status.textContent = "Agent access is up to date.";
    } catch (error) {
      if (!current()) return;
      ready = false;
      records.replaceChildren();
      if ([401, 403, 404].includes(error.status)) forgetCredential();
      if (error.code === "agent_admission_required") issue.hidden = true;
      status.textContent = error.status === 401 ? "Sign in again to manage Agent access."
        : error.code === "agent_admission_required" ? "New Agent connections require qualified admission."
        : [403, 404].includes(error.status) ? "Agent access is unavailable in this environment."
        : error.status === 429 ? "Too many connection requests. Wait, then refresh access."
        : completed ? "Refresh access to update the grant list." : retry;
    } finally {
      busy = false;
      if (current()) {
        section.removeAttribute("aria-busy");
        for (const control of section.querySelectorAll("button")) control.disabled = false;
        issue.disabled = !ready || Boolean(credential);
        if (!handoff.childElementCount && document.activeElement === document.body) refresh.focus();
      }
    }
  }

  refresh.addEventListener("click", () => changeAccess(async () => {}, "Could not check Agent access. Try again."));
  issue.addEventListener("click", () => {
    if (!ready || busy || credential || !current()) return;
    let heading;
    void changeAccess(async () => {
      const prior = pendingEngineeringGrants.get(grantsPath);
      const id = prior ?? crypto.randomUUID();
      pendingEngineeringGrants.set(grantsPath, id);
      let grant;
      try {
        grant = await requestJson(grantsPath, "POST", { id });
      } catch (error) {
        if (!prior && [400, 401, 403, 404, 429].includes(error.status)) pendingEngineeringGrants.delete(grantsPath);
        throw error;
      }
      if (!current()) return;
      if (!validEngineeringGrant(grant) || grant.id !== id || typeof grant.token !== "string" ||
          !engineeringCredentialFormat.test(grant.token) || !grant.token.startsWith("pcag_v1." + id + ".")) {
        throw new Error("Unexpected Engineering Agent credential");
      }
      pendingEngineeringGrants.delete(grantsPath);
      heading = showCredential(grant);
      status.textContent = "One-hour Agent access created.";
    }, "Could not confirm the connection. Refresh access before trying again.").then(() => {
      if (current() && heading?.isConnected) heading.focus();
    });
  });
}

function validCatalogServices(services) {
  if (!Array.isArray(services)) return false;
  const hasText = value => typeof value === "string" && value.trim().length > 0;
  const validRows = services.every(service => hasText(service?.id) && hasText(service.family) &&
    hasText(service.name) && hasText(service.entitlement?.state) &&
    hasText(service.operationalAvailability?.state) && hasText(service.recordEvidence?.state) &&
    (service.recordEvidence.state !== "recorded" ||
      (hasText(service.recordEvidence.source) && typeof service.recordEvidence.recordedAt === "string" &&
        Number.isFinite(Date.parse(service.recordEvidence.recordedAt)))));
  return validRows && new Set(services.map(service => service.id)).size === services.length;
}

function addScopedServiceRecordCheck(item, serviceId, scope) {
  addScopedWorkbenchCheck(item, scope, {
    label: "Check service record", path: "/services", schema: "paige.cloud.environment-service-catalog.v1",
    waiting: "Checking this environment…",
    signIn: "Sign in again to check this record.", retry: "Could not check the record. Try again.",
    render(status, catalog) {
      if (!validCatalogServices(catalog.services)) throw new Error("Unexpected service catalog");
      const record = catalog.services.find(service => service?.id === serviceId)?.recordEvidence;
      const time = workbenchCheckTime(record?.recordedAt);
      if (record?.state === "recorded" && time) status.replaceChildren("Record saved ", time, ".");
      else if (record?.state === "not_recorded") status.textContent = "No record is saved in this environment.";
      else status.textContent = "Record status is unknown.";
    }
  });
}

function addPrivatePreviewCheck(item, scope) {
  addScopedWorkbenchCheck(item, scope, {
    label: "Check serving Preview", path: "/private-preview/check", schema: "paige.cloud.service-observation.v1",
    waiting: "Verifying the serving Private Preview…",
    signIn: "Sign in again to check Private Preview.", retry: "Could not verify Private Preview. Try again.",
    render(status, observation) {
      const time = workbenchCheckTime(observation.observedAt);
      if (!time || observation.service !== "cloud.deployment" || observation.source !== "private_preview_serving_artifact") {
        throw new Error("Unexpected Preview observation");
      }
      if (observation.state === "no_release") {
        status.replaceChildren("No Private Preview release was serving at ", time, ".");
      } else if (observation.state === "verified" &&
          typeof observation.evidence?.sha256 === "string" && /^[a-f0-9]{64}$/.test(observation.evidence.sha256) &&
          Number.isSafeInteger(observation.evidence.bytes) && observation.evidence.bytes > 0) {
        status.replaceChildren("Serving Private Preview artifact verified at ", time, ".");
      } else {
        throw new Error("Unexpected Preview evidence");
      }
    }
  });
}

function showCommercialFamily(panel, heading, message, family, organization, project, selection) {
  const [, description, routes] = family;
  heading.textContent = "Workbenches";
  message.textContent = description;
  const list = commandElement("div", "service-workbench commercial-service-list");
  if (organization) {
    const scopeLabel = [organization.name, project?.name, selection?.application?.name, selection?.environment].filter(Boolean);
    list.append(commandElement("p", "commercial-scope-label", scopeLabel.join(" / ")));
  }
  for (const key of routes) {
    const [, label, unavailable] = commercialDestinations.get(key);
    const item = commandElement("div", "commercial-service-row");
    const link = commercialLink(key, label);
    link.className = "mission-link";
    link.href = scopeNavigationHref(key, project ? projectWorkspaceRoute() : null);
    item.append(link, commandElement("p", "", unavailable ?? "Open the workbench to check availability and evidence in this scope."));
    const recordId = key === "repositories" ? "cloud.repository-binding"
      : key === "configuration" ? "cloud.configuration" : null;
    if (organization && project && selection?.environment) {
      const scope = { organization: organization.id, project: project.id,
        application: selection.application.id, environment: selection.environment };
      if (recordId) addScopedServiceRecordCheck(item, recordId, scope);
      if (key === "deployments" && scope.environment === "preview" &&
          selection.application.privatePreviewActions?.includes("content")) addPrivatePreviewCheck(item, scope);
    }
    list.append(item);
  }
  message.after(list);
  panel.hidden = false;
}

let pendingCommercialRestore;
function settleCommercialRestore(valid) {
  if (!pendingCommercialRestore || pendingCommercialRestore !== location.hash) return;
  pendingCommercialRestore = undefined;
  if (valid) return;
  setCommercialPreference({ restore: true });
  if (commercial) commercial.message.textContent = "The last workspace is unavailable. Choose an authorized project.";
  location.replace("#overview");
}

const unavailablePages = new Map(missionCatalog.flat().filter(([, , state]) => state).map(([route, , state]) => [route, state]));
const serviceWorkbenches = {
  workspaces: {
    title: "Workspace inventory", evidence: ["Workspace leases", "Lease and checkpoint records are unavailable."],
    controls: ["Lease activity", "Starting, resuming and stopping a workspace requires a lease service."],
    destination: ["projects", "Open projects and applications"]
  },
  domains: {
    title: "Connect a hostname", evidence: ["Public DNS", "Check who manages DNS and whether a record has been published."],
    controls: ["HTTPS", "A verified deployment target is required to connect a hostname."],
    destination: ["deployments", "View deployments"]
  },
  databases: {
    title: "Database inventory", evidence: ["Managed databases", "Database inventory and connection metadata are unavailable."],
    controls: ["Database operations", "Health, access and backup evidence require a managed database connection."],
    destination: ["configuration", "Open configuration"]
  },
  storage: {
    title: "Storage inventory", evidence: ["Buckets and usage", "Bucket inventory and storage usage are unavailable."],
    controls: ["Retention and access", "Retention, lifecycle and access settings require a storage connection."],
    destination: ["backups", "Open backups and restore"]
  },
  functions: {
    title: "Function inventory", evidence: ["APIs and routes", "Function versions, execution records and endpoints are unavailable."],
    controls: ["Published contracts", "Use the Developer Platform catalog for existing Cloud account APIs."],
    destination: ["developer", "Open Developer Platform"]
  },
  events: {
    title: "Delivery activity", evidence: ["Events, queues and jobs", "No delivery history is available to this console."],
    controls: ["Reconciliation", "Replay and cancellation require an authorized delivery record."],
    destination: ["observability", "Open observability"]
  },
  secrets: {
    title: "Reference rotation", evidence: ["Vault references", "Reference metadata and reader verification are unavailable."],
    controls: ["Non-secret settings", "Use Configuration for settings that do not require Vault."],
    destination: ["configuration", "Open configuration"]
  },
  execution: {
    title: "Execution records", evidence: ["Runs and receipts", "Run status, execution limits and receipts are unavailable."],
    controls: ["Execution authority", "Starting or canceling a run requires the execution service to verify its scope."],
    destination: ["developer", "Open Developer Platform"]
  },
  recovery: {
    title: "Incident timeline", evidence: ["Signals and impact", "Incident records and recovery checkpoints are unavailable."],
    controls: ["Response options", "Use Deployments to inspect existing release evidence."],
    destination: ["deployments", "Open deployments"]
  },
  backups: {
    title: "Backup evidence", evidence: ["Backup inventory", "Recovery points, retention and integrity evidence are unavailable."],
    controls: ["Restore evidence", "A restore requires a verified recovery point and eligible destination."],
    destination: ["recovery", "Open incidents and recovery"]
  },
  usage: {
    title: "Usage and allocation", evidence: ["Metered usage", "Metering and attributable charges are unavailable in this scope."],
    controls: ["Budget and forecast", "Budgets and forecasts require current usage and charge records."],
    destination: ["infrastructure", "Open infrastructure"]
  },
  security: {
    title: "Permission findings", evidence: ["Findings and coverage", "The findings and audit inventories are unavailable."],
    controls: ["Workspace access", "View your recorded company roles in Organizations & members."],
    destination: ["organization", "Open Organizations & members"]
  }
};
const commandActivity = find("[data-command-activity]");
const activityList = find("[data-activity-list]");
const mapViewport = find("[data-map-viewport]");
const commandSetup = find("[data-command-setup]");
let mapScale = 100;
let mapProject;
let mapEnvironments = [];
const mapObservations = new Map();
const mapSavedConfigurations = new Map();
const mapDeniedInspections = new Set();
let previousProjectTrigger;
let legacyAtlasNavigation;
let atlasRead = 0;
let atlasProject;
let atlasApplication;
let atlasFrame;
let dashboard;

function commandElement(tag, className, label) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (label) element.textContent = label;
  if (tag === "button") element.type = "button";
  return element;
}

function createDashboardDialog(title, className) {
  const dialog = commandElement("dialog", `mission-command-dialog ${className}`);
  const heading = commandElement("h2", "", title);
  heading.id = `${className}-title`;
  dialog.setAttribute("aria-labelledby", heading.id);
  const header = commandElement("header");
  const close = commandElement("button", "plain-button ic-close", "×");
  close.setAttribute("aria-label", `Close ${title}`);
  close.addEventListener("click", () => dialog.close());
  header.append(heading, close);
  dialog.append(header);
  document.body.append(dialog);
  return dialog;
}

function refreshDashboardScope() {
  if (!dashboard) return;
  if (dashboard.switcher.open) dashboard.switcher.close();
  const organization = activeOrganization();
  const selected = activeProject.selectedOptions[0];
  const isCompany = Boolean(selected?.value);
  dashboard.company.textContent = isCompany ? selected.textContent : "All companies";
  dashboard.company.setAttribute("aria-label", `Switch company. Current scope ${dashboard.company.textContent}`);
  dashboard.company.disabled = !organization || activeProject.disabled;
  dashboard.organization.disabled = !organization;
  dashboard.organizationPicker.hidden = organizations.length < 2;
  dashboard.railTitle.textContent = isCompany ? selected.textContent : organization?.name || "Workspace";
  dashboard.railScope.textContent = isCompany ? "Company workspace" : "Organization workspace";
  dashboard.railContext.hidden = !organization;
  dashboard.presence.sync();
}

function renderDashboardSummary({ company, applications, environments, organization, companies }) {
  if (!dashboard) return;
  const overview = workspace.dataset.missionView === "overview" || workspace.dataset.companyView === "overview";
  dashboard.summary.hidden = !overview || !organization;
  if (!organization) {
    dashboard.summary.replaceChildren();
    return;
  }
  const reviews = [...mapObservations.values()];
  const observed = reviews.length ? `${reviews.length} checked` : "Unobserved";
  const facts = company
    ? [["Applications", applications ?? "Checking"], ["Environments", environments ?? "Checking"], ["Workload health", observed], ["Workspace role", company.role]]
    : [["Company workspaces", companies ?? "Checking"], ["Applications", "Scoped by company"], ["Workload health", "Scoped by environment"], ["Organization role", organization?.role ?? ""]];
  dashboard.summary.replaceChildren(...facts.map(([term, value]) => {
    const item = commandElement("div");
    item.append(commandElement("dt", "", term), commandElement("dd", "", String(value)));
    return item;
  }));
}

function openDashboardInspector() {
  if (!dashboard) return;
  dashboard.inspector.hidden = false;
  dashboard.inspect.setAttribute("aria-expanded", "true");
  drawAtlasLinks();
}

function resetDashboardInspector() {
  if (!dashboard) return;
  dashboard.inspector.hidden = true;
  dashboard.inspect.setAttribute("aria-expanded", "false");
  dashboard.filter.value = "";
  filterDashboardAtlas();
}

function filterDashboardAtlas() {
  const query = dashboard.filter.value.trim().toLocaleLowerCase();
  let matches = 0;
  for (const node of missionAtlas.querySelectorAll("[data-atlas-node]")) {
    const match = node.textContent.toLocaleLowerCase().includes(query);
    node.closest("li").hidden = !match;
    if (match && node.getClientRects().length) matches++;
  }
  dashboard.empty.hidden = !query || matches > 0;
  drawAtlasLinks();
}

function mountMissionPresence(assistant) {
  const station = commandElement("div", "ic-workstation");
  missionAtlas.before(station);
  station.append(missionAtlas);
  const panel = commandElement("aside", "ic-presence");
  panel.id = "mission-paige-presence";
  panel.hidden = true;
  panel.setAttribute("aria-labelledby", "mission-paige-title");
  const header = commandElement("header");
  const title = commandElement("h2", "", "PAIGE Chat");
  title.id = "mission-paige-title";
  const close = commandElement("button", "plain-button ic-close", "×");
  close.setAttribute("aria-label", "Close PAIGE Chat");
  header.append(title, close);
  const context = commandElement("p", "ic-presence-scope");
  const availability = commandElement("p", "ic-presence-availability", "Chat is unavailable in this workspace. Drafts stay in this tab.");
  availability.id = "mission-paige-availability";
  const composer = commandElement("div", "ic-presence-composer");
  const draft = commandElement("textarea");
  draft.rows = 3;
  draft.maxLength = 4000;
  draft.placeholder = "Draft a message…";
  draft.setAttribute("aria-label", "PAIGE message draft");
  draft.setAttribute("aria-describedby", availability.id);
  const composerActions = commandElement("div", "ic-composer-actions");
  for (const label of ["Dictate", "PAIGE Live", "Send"]) {
    const control = commandElement("button", "plain-button", label);
    control.disabled = true;
    composerActions.append(control);
  }
  composer.append(draft, composerActions);
  panel.append(header, context, availability, composer);
  station.append(panel);

  const wide = matchMedia("(min-width: 1171px)");
  const drafts = new Map();
  const visibility = new Map();
  const deniedOrganizations = new Set();
  const deniedComputeTargets = new Set();
  let key = "";
  let computeContext;
  assistant.setAttribute("aria-controls", panel.id);
  function show(open) {
    panel.hidden = !open;
    assistant.setAttribute("aria-expanded", String(open));
    drawAtlasLinks();
  }
  function sync() {
    const organization = activeOrganization();
    const route = projectWorkspaceRoute();
    const project = activeProject.selectedOptions[0];
    const allowed = !workspaceClosed && organization && !deniedOrganizations.has(organization.id) && (!route ||
      (route.organization === organization.id && route.project === project?.value));
    if (route?.section !== "infrastructure") computeContext = undefined;
    const selectedCompute = allowed && computeContext?.hash === location.hash &&
      route?.organization === computeContext.organization && route?.project === computeContext.project ? computeContext : null;
    const activeTarget = route && allowed ? environmentTarget() : null;
    const target = selectedCompute ?? (activeTarget && !deniedComputeTargets.has(JSON.stringify([
      organization.id, route.project, activeTarget.application.id, activeTarget.environment
    ])) ? activeTarget : null);
    const next = allowed ? JSON.stringify([organization.id, route?.project, target?.application.id, target?.environment, selectedCompute?.resource]) : "";
    if (next !== key) {
      key = next;
      draft.value = drafts.get(key) ?? "";
    }
    context.textContent = key ? [organization.name, route ? project.textContent : "", target?.application.name,
      target?.environment, selectedCompute?.label].filter(Boolean).join(" / ") : "";
    const overview = workspace.dataset.missionView === "overview" || workspace.dataset.companyView === "overview";
    show(Boolean(key && (visibility.get(key) ?? (wide.matches && overview))));
  }
  function dismiss() {
    if (key) visibility.set(key, false);
    show(false);
    assistant.focus();
  }
  function forget(matchesScope) {
    for (const candidate of new Set([...drafts.keys(), ...visibility.keys()])) {
      if (!matchesScope(JSON.parse(candidate))) continue;
      drafts.delete(candidate);
      visibility.delete(candidate);
    }
    if (key && matchesScope(JSON.parse(key))) clear();
  }
  function clear() {
    key = "";
    draft.value = "";
    context.textContent = "";
    show(false);
  }
  draft.addEventListener("input", () => { if (key) drafts.set(key, draft.value); });
  close.addEventListener("click", dismiss);
  panel.addEventListener("keydown", event => { if (event.key === "Escape") dismiss(); });
  assistant.addEventListener("click", () => {
    if (!key || workspaceClosed || commandScope.hidden) return;
    const open = panel.hidden;
    visibility.set(key, open);
    show(open);
    if (open) draft.focus();
  });
  wide.addEventListener("change", sync);
  return {
    sync,
    compute(target, open = false) {
      if (target) deniedComputeTargets.delete(JSON.stringify([target.organization, target.project, target.application.id, target.environment]));
      computeContext = target ? { ...target, hash: location.hash } : undefined;
      sync();
      if (open && target && key) {
        visibility.set(key, true);
        show(true);
        draft.focus();
      }
    },
    denyCompute({ organization, project, application, environment }) {
      deniedComputeTargets.add(JSON.stringify([organization, project, application.id, environment]));
      forget(([org, company, app, env]) => org === organization && company === project && app === application.id && env === environment);
      computeContext = undefined;
      sync();
    },
    resetSession() {
      computeContext = undefined;
      drafts.clear();
      visibility.clear();
      deniedOrganizations.clear();
      deniedComputeTargets.clear();
      clear();
    },
    acceptRegistry(organization, projects) {
      deniedOrganizations.delete(organization);
      const allowedProjects = new Set(projects.map(project => project.id));
      forget(([orgId, project]) => orgId === organization && project && !allowedProjects.has(project));
    },
    denyOrganization(organization) {
      deniedOrganizations.add(organization);
      forget(([orgId]) => orgId === organization);
    },
    denyProject(organization, project) {
      forget(([orgId, projectId]) => orgId === organization && projectId === project);
    }
  };
}

function installIntelligentCommand() {
  const summary = commandElement("dl", "ic-summary");
  summary.setAttribute("aria-label", "Scoped workspace summary");
  summary.hidden = true;
  find(".mission-context").after(summary);

  const organization = commandElement("button", "plain-button ic-toolbar-button ic-organization", "Organization");
  organization.setAttribute("aria-label", "Open organization Mission Control");
  organization.addEventListener("click", () => {
    if (!workspaceClosed && activeOrganization()) location.hash = "overview";
  });
  const company = commandElement("button", "plain-button ic-toolbar-button ic-company", "All companies");
  const switcher = createDashboardDialog("Switch dashboard", "ic-switcher");
  const organizationOption = commandElement("button", "ic-company-option", "Organization Mission Control");
  const companyTitle = commandElement("h3", "", "Company dashboards");
  const search = commandElement("input");
  search.type = "search";
  search.placeholder = "Find a company…";
  search.setAttribute("aria-label", "Find a company dashboard");
  const companies = commandElement("ul", "ic-company-options");
  const noCompany = commandElement("p", "ic-no-match", "No matching companies.");
  noCompany.setAttribute("role", "status");
  switcher.append(organizationOption, companyTitle, search, companies, noCompany);
  company.setAttribute("aria-haspopup", "dialog");
  const choose = value => {
    if (!workspaceClosed && !activeProject.disabled && [...activeProject.options].some(option => option.value === value)) {
      activeProject.value = value;
      activeProject.dispatchEvent(new Event("change"));
    }
    switcher.close();
  };
  organizationOption.addEventListener("click", () => choose(""));
  function showCompanies() {
    const filter = search.value.trim().toLocaleLowerCase();
    const options = [...activeProject.options].filter(option => option.value && option.textContent.toLocaleLowerCase().includes(filter));
    companies.replaceChildren(...options.map(option => {
      const item = commandElement("li");
      const button = commandElement("button", "ic-company-option", option.textContent);
      if (option.selected) button.setAttribute("aria-current", "true");
      button.addEventListener("click", () => choose(option.value));
      item.append(button);
      return item;
    }));
    noCompany.hidden = options.length > 0;
    if (!activeProject.value) organizationOption.setAttribute("aria-current", "true");
    else organizationOption.removeAttribute("aria-current");
  }
  search.addEventListener("input", showCompanies);
  switcher.addEventListener("close", () => companies.replaceChildren());
  company.addEventListener("click", () => {
    if (workspaceClosed || activeProject.disabled) return;
    search.value = "";
    showCompanies();
    switcher.showModal();
    search.focus();
  });
  commandScope.insertBefore(organization, find("[data-workspace-picker]"));
  organization.after(company);
  const railContext = commandElement("div", "ic-rail-context");
  const railTitle = commandElement("strong");
  const railScope = commandElement("span");
  railContext.hidden = true;
  railContext.append(railTitle, railScope);
  missionNavigation.prepend(railContext);

  const viewChoices = commandElement("div", "ic-map-views");
  viewChoices.setAttribute("role", "group");
  viewChoices.setAttribute("aria-label", "Infrastructure views");
  for (const label of ["Atlas", "Graph", "List"]) {
    const view = commandElement("button", "plain-button", label);
    view.dataset.view = label.toLowerCase();
    view.addEventListener("click", () => setDashboardMapView(view.dataset.view));
    viewChoices.append(view);
  }
  const mapHeader = find(".mission-atlas-header");
  mapHeader.append(viewChoices);
  find("#mission-atlas-heading").textContent = "Infrastructure Atlas";
  const filterBar = commandElement("div", "ic-atlas-filter");
  const filter = commandElement("input");
  filter.type = "search";
  filter.setAttribute("aria-label", "Filter this scope");
  filter.placeholder = "Filter this scope…";
  const empty = commandElement("p", "ic-no-match", "No matching resources.");
  empty.hidden = true;
  empty.setAttribute("role", "status");
  filterBar.append(filter, empty);
  mapHeader.after(filterBar);
  filter.addEventListener("input", filterDashboardAtlas);
  const inspector = find(".mission-atlas-detail");
  inspector.id = "mission-resource-inspector";
  inspector.hidden = true;
  const inspect = commandElement("button", "plain-button", "Inspector");
  inspect.setAttribute("aria-controls", inspector.id);
  inspect.setAttribute("aria-expanded", "false");
  const closeInspector = commandElement("button", "plain-button ic-close", "×");
  closeInspector.setAttribute("aria-label", "Close resource inspector");
  inspector.prepend(closeInspector);
  function hideInspector() {
    inspector.hidden = true;
    inspect.setAttribute("aria-expanded", "false");
    inspect.focus();
    drawAtlasLinks();
  }
  closeInspector.addEventListener("click", hideInspector);
  inspect.addEventListener("click", () => inspector.hidden ? openDashboardInspector() : hideInspector());
  const legacyList = find("[data-map-list]");
  legacyList.hidden = true;
  legacyList.after(inspect);

  const activityBody = commandActivity.querySelector(".mission-panel-body");
  const activityHeading = find("#mission-activity-heading");
  const activityToggle = commandElement("button", "plain-button ic-activity-toggle", "Activity & evidence");
  activityBody.id = "mission-activity-content";
  activityBody.hidden = true;
  activityToggle.setAttribute("aria-expanded", "false");
  activityToggle.setAttribute("aria-controls", activityBody.id);
  activityToggle.addEventListener("click", () => {
    activityBody.hidden = !activityBody.hidden;
    activityToggle.setAttribute("aria-expanded", String(!activityBody.hidden));
  });
  activityHeading.firstChild.replaceWith(activityToggle);

  const presence = mountMissionPresence(find("[data-mission-assistant]"));
  return { organization, organizationPicker: find("[data-organization-picker]"), company, switcher, summary, railTitle, railScope, railContext, viewChoices,
    filter, empty, inspector, inspect, legacyList, presence };
}

function setDashboardMapView(view) {
  if (!dashboard) return;
  missionAtlas.dataset.icView = view;
  const list = view === "list";
  if ((dashboard.legacyList.getAttribute("aria-pressed") === "true") !== list) dashboard.legacyList.click();
  syncDashboardMapTools();
  for (const button of dashboard.viewChoices.children) button.setAttribute("aria-pressed", String(button.dataset.view === view));
  filterDashboardAtlas();
}

function syncDashboardMapTools() {
  if (!dashboard) return;
  const arrange = missionAtlas.dataset.icView === "graph" && !companyTopology.hidden;
  if (!arrange) setMapArrange(false);
  if (mapArrange) mapArrange.hidden = !arrange;
}
const missionViews = {
  overview: ["Mission Control", ""],
  ...(commandReady && { organization: ["Organizations & members", accessWorkbenchReady ? "" : "Manage organization details. Member administration is unavailable in this workspace."] }),
  projects: ["Projects", ""],
  infrastructure: ["Infrastructure", "Open a project to inspect a registered workload. Health is checked on demand for its bound environment."],
  deployments: ["Deployments", "Open a project to check the serving release for a bound workload."],
  configuration: ["Configuration", "Open an application environment to view its saved non-secret settings and check what the workload consumed."],
  ...(developerReady && { developer: ["Developer Platform", ""] }),
  ...(catalogReady && Object.fromEntries(missionCatalog.flat().filter(([route, , state]) => state ||
    ["environments", "repositories", "observability"].includes(route)).map(([route, label]) => [route, [label, ""]])))
};

function renderCompanyDirectory(projects = []) {
  if (!catalogReady) return;
  companyDirectory.hidden = workspace.dataset.missionView !== "overview" || !projects.length;
  find("[data-company-directory-list]").replaceChildren(...projects.map(project => {
    const row = document.createElement("li");
    const link = document.createElement("a");
    link.href = projectWorkspaceHash(organizationControl.value, project.id);
    link.textContent = project.name;
    link.setAttribute("aria-label", `Open ${project.name} company dashboard`);
    row.append(link);
    return row;
  }));
}

function projectWorkspaceHash(organization, project, section = "overview") {
  const root = `#projects/${encodeURIComponent(organization)}/${encodeURIComponent(project)}`;
  return catalogReady && section !== "overview" ? `${root}/${section}` : root;
}

function readCompanyRoute(hash) {
  const [path, query] = hash.split(/\?(.*)/s);
  const match = path.match(/^#projects\/([a-f0-9-]{36})\/([a-z0-9][a-z0-9-]{0,47})(?:\/([a-z-]+))?$/);
  if (!match) return null;
  return { organization: match[1], project: match[2], section: match[3] ?? "overview",
    registeredTarget: query === undefined ? null : new URLSearchParams(query) };
}

const resourceTargetSections = ["applications", "environments", "repositories", "deployments", "domains", "infrastructure", "configuration", "observability", "security", "overview", ...commercialFamilies.keys()];

function companyReturn(hash, allowDeveloper = false) {
  const scope = typeof hash === "string" && readCompanyRoute(hash);
  if (!scope || !(Object.hasOwn(companySections, scope.section) || scope.section === "preview-setup" || commercialFamilies.has(scope.section) ||
      (!["organization", "account", "projects"].includes(scope.section) && missionCatalog.some(group => group.some(([route]) => route === scope.section))))) return null;
  const query = scope.registeredTarget;
  if (query && allowDeveloper && scope.section === "developer") {
    const origin = query.size === 1 && companyReturn(query.get("return"));
    if (!origin || origin.section === "developer" || origin.organization !== scope.organization || origin.project !== scope.project) return null;
  } else if (query && (!resourceTargetSections.includes(scope.section) ||
      [...query].some(([key, value]) => !["application", "environment"].includes(key) ||
        !/^[a-z0-9][a-z0-9-]{0,47}$/.test(value) || query.getAll(key).length !== 1))) return null;
  return scope;
}

function projectWorkspaceRoute() {
  if (!focusedProjectsReady) return null;
  const scope = readCompanyRoute(location.hash);
  if (!scope) return null;
  const { section, registeredTarget } = scope;
  const recognized = section === "overview" || (catalogReady && Object.hasOwn(companySections, section)) ||
    (catalogReady && privatePreviewPanel && section === "preview-setup") ||
    (topologyReady && companySectionForRoute(section) === section);
  const scopedSections = registryWorkbenchReady
    ? ["applications", "environments", "repositories", "deployments", "infrastructure"]
    : ["repositories", "deployments", "infrastructure"];
  if (configurationWorkbenchReady) scopedSections.push("configuration");
  if (serviceWorkbenchReady) scopedSections.push("observability", "domains", "security");
  if (serviceWorkbenchReady && developerReady) scopedSections.push("developer");
  if (commercialReady) scopedSections.push("overview", ...commercialFamilies.keys());
  if (!recognized || (registeredTarget && (!scopedSections.includes(section) ||
      (commercialReady && !companyReturn(location.hash, true))))) return null;
  return scope;
}

function showCompanyDashboard(scope, status = "") {
  if (!catalogReady) return;
  companyDashboard.hidden = !scope;
  companyStatus.textContent = status;
  for (const link of companyDashboard.querySelectorAll("[data-company-section]")) {
    const section = link.dataset.companySection;
    if (scope) link.href = projectWorkspaceHash(scope.organization, scope.project, section);
    else link.removeAttribute("href");
    if (scope?.section === section) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
}

function companySectionForRoute(route) {
  if (route === "projects") return "applications";
  if (commercialReady && commercialFamilies.has(route)) return route;
  if (Object.hasOwn(companySections, route)) return route;
  if (route === "developer" && serviceWorkbenchReady && developerReady) return route;
  if (topologyReady && (["deployments", "infrastructure", "configuration", "observability"].includes(route) ||
      (unavailablePages.has(route) && (serviceWorkbenchReady || !["security", "workspaces"].includes(route))))) return route;
}

function scopeNavigationHref(route, scope) {
  if (route === "account") return scope && companyReturn(location.hash, true)
    ? `/account#${new URLSearchParams({ return: location.hash })}` : "/account";
  const section = companySectionForRoute(route);
  if (!scope || !section) return `#${route}`;
  const destination = projectWorkspaceHash(scope.organization, scope.project, section);
  if (section !== "developer") return destination;
  if (scope.section === "developer") return location.hash;
  return companyReturn(location.hash) ? `${destination}?${new URLSearchParams({ return: location.hash })}` : destination;
}

function companySectionLabel(section) {
  return companySections[section] ?? commercialFamilies.get(section)?.[0] ?? commercialDestinations.get(section)?.[1];
}

function projectWorkspaceHeading(section, projectName = "Company dashboard") {
  if (section === "overview") return commercialReady ? "Mission Control" : projectName;
  if (section === "preview-setup") return "First application";
  return companySectionLabel(section) ?? projectName;
}

const setupFields = {
  application: {
    label: "App name", question: "What should this app be called?",
    parse: value => {
      const name = value.replace(/^(?:call it |name it |i want (?:an )?app called )/i, "");
      if (name === value && /^(?:i |approve\b|deploy\b|launch\b|create\b|set up\b)/i.test(value)) return "";
      return /^[a-z0-9][a-z0-9 -]{0,59}$/i.test(name) ? name : "";
    }
  },
  source: {
    label: "GitHub repository", question: "Which GitHub repository should we use?",
    parse: value => {
      const repository = value.replace(/^(?:use |from )/i, "").replace(/^https:\/\/github\.com\//i, "").replace(/\/$/, "");
      return /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_][a-z0-9_.-]{0,99}$/i.test(repository) ? repository : "";
    }
  },
  runtime: {
    label: "Runtime", question: "What kind of app are we preparing?",
    choices: ["Node.js", "Static site"],
    parse: value => /^(?:use |run on )?node(?:\.js|js)?$/i.test(value) ? "Node.js"
      : /^(?:use )?(?:a )?static (?:site|website)$/i.test(value) ? "Static site" : ""
  }
};
const setupForm = setupPanel?.querySelector("[data-setup-compose]");
const setupInput = setupForm?.elements.answer;
const setupReview = setupPanel?.querySelector("[data-setup-review]");
const setupSnapshot = setupPanel?.querySelector("[data-setup-snapshot]");
const setupResponse = setupPanel?.querySelector("[data-setup-response]");
let setupDraft;
let draggedSetupField;

function resetProjectSetup() {
  if (!setupPanel) return;
  setupDraft = undefined;
  draggedSetupField = undefined;
  setupPanel.hidden = true;
  setupForm.reset();
  setupResponse.textContent = "";
  setupPanel.querySelector("[data-setup-steps]").replaceChildren();
  setupReview.removeAttribute("aria-disabled");
  clearSetupSnapshot();
}

function openProjectSetup(project, organization, registryPath) {
  if (!focusedProjectsReady || !organization) return;
  setupDraft = { project, organization, registryPath, values: {}, order: Object.keys(setupFields), revision: 0 };
  setupPanel.hidden = false;
  paintProjectSetup();
}

function invalidateSetupReview() {
  setupDraft.revision++;
  setupReview.removeAttribute("aria-disabled");
  clearSetupSnapshot();
}

function clearSetupSnapshot() {
  setupSnapshot.hidden = true;
  setupSnapshot.querySelector("ol").replaceChildren();
  setupSnapshot.querySelector("[data-setup-scope]").textContent = "";
}

function moveSetupField(field, destination, control) {
  if (!setupDraft) return;
  const from = setupDraft.order.indexOf(field);
  if (from < 1 || destination < 1 || destination >= setupDraft.order.length) {
    setupResponse.textContent = "Start with the app name. You can swap repository and runtime.";
    return;
  }
  if (from === destination) return;
  setupDraft.order.splice(from, 1);
  setupDraft.order.splice(destination, 0, field);
  invalidateSetupReview();
  paintProjectSetup();
  if (control) setupPanel.querySelector(`[data-setup-field="${field}"] [data-setup-move]`)?.focus();
  setupResponse.textContent = `Moved ${setupFields[field].label.toLowerCase()} to position ${destination + 1}.`;
}

function paintProjectSetup() {
  if (!setupDraft) return;
  const { order, values, edit } = setupDraft;
  const current = edit ?? order.find(field => !values[field]);
  if (current !== setupDraft.current) setupInput.value = "";
  setupDraft.current = current;
  const question = setupPanel.querySelector("[data-setup-question]");
  const choices = setupPanel.querySelector("[data-setup-choices]");
  setupForm.hidden = !current;
  setupReview.hidden = Object.keys(values).length < order.length;
  setupPanel.querySelector("[data-setup-edit]").hidden = !edit;
  question.textContent = current ? setupFields[current].question : "";
  choices.replaceChildren();
  for (const choice of setupFields[current]?.choices ?? []) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "plain-button";
    button.textContent = choice;
    button.onclick = () => {
      setupInput.value = choice;
      setupForm.requestSubmit();
    };
    choices.append(button);
  }
  choices.hidden = !choices.children.length;
  setupPanel.querySelector("[data-setup-steps]").replaceChildren(...order.map((field, index) => {
    const item = document.createElement("li");
    item.dataset.setupField = field;
    item.dataset.complete = String(Boolean(values[field]));
    const description = document.createElement("span");
    const label = document.createElement("strong");
    const value = document.createElement("small");
    const editButton = document.createElement("button");
    const actions = document.createElement("div");
    label.textContent = setupFields[field].label;
    value.textContent = values[field] ?? "Needs an answer";
    description.append(label, value);
    editButton.type = "button";
    editButton.className = "plain-button";
    editButton.textContent = "Edit";
    editButton.setAttribute("aria-label", `Edit ${setupFields[field].label.toLowerCase()}`);
    editButton.onclick = () => {
      setupDraft.edit = field;
      paintProjectSetup();
      setupInput.value = values[field] ?? "";
      setupInput.focus();
    };
    actions.append(editButton);
    if (index > 0) {
      const move = document.createElement("button");
      move.type = "button";
      move.className = "plain-button";
      move.dataset.setupMove = "";
      move.textContent = index === 1 ? "Move down" : "Move up";
      move.setAttribute("aria-label", `${move.textContent} ${setupFields[field].label.toLowerCase()}`);
      move.onclick = () => moveSetupField(field, index === 1 ? 2 : 1, move);
      actions.append(move);
      item.draggable = true;
      item.ondragstart = event => {
        draggedSetupField = field;
        event.dataTransfer.setData("text/plain", setupFields[field].label);
        event.dataTransfer.effectAllowed = "move";
      };
      item.ondragend = () => { draggedSetupField = undefined; };
    }
    item.ondragover = event => { if (draggedSetupField) event.preventDefault(); };
    item.ondrop = event => {
      if (!draggedSetupField) return;
      event.preventDefault();
      const dragged = draggedSetupField;
      draggedSetupField = undefined;
      moveSetupField(dragged, index);
    };
    item.append(description, actions);
    return item;
  }));
}

setupForm?.addEventListener("submit", event => {
  event.preventDefault();
  if (!setupDraft) return;
  const field = setupDraft.edit ?? setupDraft.order.find(key => !setupDraft.values[key]);
  if (!field) return;
  const raw = setupInput.value.trim();
  setupInput.value = "";
  const privateInput = /\b(?:password|secret|token|api[ -]?key)\s*[:=]|\b(?:gh[pousr]_|github_pat_|AKIA[A-Z0-9]{16})/i;
  const value = privateInput.test(raw) ? "" : setupFields[field].parse(raw);
  if (!value) {
    setupResponse.textContent = privateInput.test(raw) ? "Keep credentials in Vault. Enter only the setup answer."
      : `I still need ${setupFields[field].label.toLowerCase()}. ${field === "source" ? "Use owner/repository." : "Answer the question above."}`;
    return;
  }
  setupDraft.values[field] = value;
  setupDraft.edit = undefined;
  invalidateSetupReview();
  paintProjectSetup();
  setupResponse.textContent = `Updated ${setupFields[field].label.toLowerCase()}.`;
  if (setupForm.hidden) setupReview.focus();
  else setupInput.focus();
});

setupPanel?.querySelector("[data-setup-edit]").addEventListener("click", () => {
  setupDraft.edit = undefined;
  setupInput.value = "";
  paintProjectSetup();
  (setupForm.hidden ? setupReview : setupInput).focus();
});

setupReview?.addEventListener("click", async () => {
  const draft = setupDraft;
  if (!draft || setupReview.hidden || setupReview.getAttribute("aria-disabled") === "true") return;
  const revision = draft.revision;
  const route = location.hash;
  const current = () => setupDraft === draft && draft.revision === revision && route === location.hash;
  setupReview.setAttribute("aria-disabled", "true");
  clearSetupSnapshot();
  setupResponse.textContent = "Checking project access…";
  try {
    const projects = await readRegistryList(draft.registryPath);
    if (!current()) return;
    if (!projects.some(project => project.id === draft.project.id && project.role === "owner")) {
      void loadProjects();
      return;
    }
    setupSnapshot.querySelector("[data-setup-scope]").textContent = `${draft.organization.name} / ${draft.project.name}`;
    setupSnapshot.querySelector("ol").replaceChildren(...draft.order.map(field => {
      const item = document.createElement("li");
      item.textContent = `${setupFields[field].label} · ${draft.values[field]}`;
      return item;
    }));
    setupSnapshot.hidden = false;
    setupSnapshot.querySelector("h4").focus();
    setupResponse.textContent = "Draft ready for your review. No app was created.";
  } catch (error) {
    if (!current()) return;
    if (error.status === 401) {
      clearWorkspace();
      location.replace("/sign-in");
    } else if (error.status === 404 || error.status === 403) {
      void loadProjects();
    } else {
      setupResponse.textContent = "Project access could not be checked. Try reviewing again.";
    }
  } finally {
    if (current()) setupReview.removeAttribute("aria-disabled");
  }
});

function rememberProjectTrigger(organization, project) {
  previousProjectTrigger = { organization, project, fromMap: workspace.dataset.missionView === "overview" };
}

function restoreProjectTrigger() {
  if (previousProjectTrigger?.organization !== organizationControl.value || document.activeElement !== missionHeading) return;
  const { project, fromMap } = previousProjectTrigger;
  if (workspace.dataset.missionView !== (fromMap ? "overview" : "projects")) return;
  const buttons = fromMap ? missionAtlas?.querySelectorAll("[data-atlas-node]") ?? [] : projectList.querySelectorAll("[data-project-open]");
  for (const button of buttons) {
    if ((button.dataset.atlasNode ?? button.dataset.projectOpen) !== project) continue;
    button.focus();
    previousProjectTrigger = undefined;
    break;
  }
}

function resetAtlasInspector(message = "") {
  if (!atlasReady) return;
  atlasRead++;
  atlasProject = undefined;
  atlasApplication = undefined;
  atlasSelection.textContent = "Project scope";
  atlasStatus.textContent = message;
  atlasApps.replaceChildren();
  atlasOpen.hidden = true;
  atlasOpen.textContent = "Open workspace";
  atlasRetry.hidden = true;
  if (atlasFacts) {
    atlasFacts.hidden = true;
    atlasFacts.replaceChildren();
  }
  if (topologyReady) atlasRetry.onclick = null;
  if (atlasDestination) {
    atlasDestination.hidden = true;
    atlasDestination.removeAttribute("href");
  }
  for (const button of missionAtlas.querySelectorAll("[data-atlas-node]")) button.setAttribute("aria-pressed", "false");
}

function showWorkspaceChoices(projects = [], selected = "") {
  if (!commandReady) return;
  activeProject.replaceChildren(new Option(commercialReady ? "Choose a project" : "All workspaces", ""), ...projects.map(project => new Option(project.name, project.id)));
  activeProject.value = projects.some(project => project.id === selected) ? selected : "";
  activeProject.disabled = !projects.length;
  refreshDashboardScope();
}

function showEnvironmentChoices(records = []) {
  if (!commandReady) return;
  mapEnvironments = records.flatMap(application => application.environments.map(environment => ({ application, environment })));
  activeEnvironment.replaceChildren(new Option("All environments", ""), ...mapEnvironments.map(({ application, environment }, index) =>
    new Option(`${application.name} / ${environment}`, String(index))));
  if (commercialReady) {
    const scope = projectWorkspaceRoute();
    const selected = scope?.section === "overview" && commercialSelection(scope.registeredTarget, records);
    const index = selected ? mapEnvironments.findIndex(option => option.application === selected.application && option.environment === selected.environment) : -1;
    if (index >= 0) activeEnvironment.value = String(index);
  }
  activeEnvironment.disabled = !mapEnvironments.length;
  find("[data-environment-picker]").hidden = workspace.dataset.missionView !== "project" ||
    (catalogReady && workspace.dataset.companyView !== "overview");
  paintReleaseTrail();
  dashboard?.presence.sync();
}

function environmentKey(application, environment) {
  return `${application}/${environment}`;
}

function filterCommandActivity() {
  const target = environmentTarget();
  const scopedObservability = serviceWorkbenchReady && workspace.dataset.companyView === "observability";
  let visible = false;
  for (const row of activityList.children) {
    row.hidden = scopedObservability
      ? !observabilityTarget || row.dataset.project !== observabilityTarget.project ||
        row.dataset.application !== observabilityTarget.application || row.dataset.environment !== observabilityTarget.environment
      : Boolean(target && (row.dataset.application !== target.application.id || row.dataset.environment !== target.environment));
    visible ||= !row.hidden;
  }
  find("[data-activity-empty]").hidden = visible;
}

function clearCommandActivity(scope) {
  if (!commandReady) return;
  if (!scope) {
    activityList.replaceChildren();
    mapObservations.clear();
    mapSavedConfigurations.clear();
    mapDeniedInspections.clear();
  }
  else {
    const key = environmentKey(scope.application, scope.environment);
    mapObservations.delete(key);
    mapSavedConfigurations.delete(key);
    mapDeniedInspections.add(key);
    for (const row of [...activityList.children]) {
      if (row.dataset.project === scope.project && row.dataset.application === scope.application &&
          row.dataset.environment === scope.environment) row.remove();
    }
    if (workspace.dataset.missionView === "project") {
      const node = [...missionAtlas.querySelectorAll("[data-observed-state]")].find(button => button.dataset.atlasNode === scope.application);
      if (node) {
        delete node.dataset.observedState;
        updateAtlasCaption(node, companyTopology?.contains(node) ? "Registered" : "Application");
      }
    }
    refreshEnvironmentEvidence(scope.application, scope.environment);
  }
  filterCommandActivity();
  paintReleaseTrail();
}

function recordWorkloadCheck(scope, result) {
  if (!commandReady || !scope || workspace.dataset.missionView !== "project") return;
  const item = document.createElement("li");
  const time = document.createElement("time");
  const state = document.createElement("strong");
  const observed = new Date(result.observedAt);
  if (!Number.isFinite(observed.getTime())) return;
  time.dateTime = result.observedAt;
  time.textContent = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" }).format(observed);
  state.textContent = result.state === "healthy" ? "Healthy" : "Needs attention";
  state.dataset.activityState = result.state;
  item.dataset.project = scope.project;
  item.dataset.application = scope.application;
  item.dataset.environment = scope.environment;
  item.append(time, state, `${scope.label} · Release v${result.release.version}`);
  activityList.prepend(item);
  if (activityList.children.length > 12) activityList.lastElementChild.remove();
  filterCommandActivity();
  const key = environmentKey(scope.application, scope.environment);
  mapDeniedInspections.delete(key);
  mapObservations.set(key, result);
  const node = [...missionAtlas.querySelectorAll("[data-atlas-node]")].find(button => button.dataset.atlasNode === scope.application);
  if (node) {
    node.dataset.observedState = result.state;
    updateAtlasCaption(node, `${result.state === "healthy" ? "Last checked healthy" : "Attention at last check"} · v${result.release.version}`);
  }
  refreshEnvironmentEvidence(scope.application, scope.environment);
}

function updateAtlasCaption(node, caption) {
  node.querySelector("small").textContent = caption;
  if (companyTopology?.contains(node) && node.getAttribute("aria-pressed") === "true") {
    const fact = atlasFacts?.lastElementChild?.querySelector("dd");
    if (fact) fact.textContent = caption;
  }
}

function drawAtlasLinks() {
  if (!atlasReady || !atlasLinks) return;
  cancelAnimationFrame(atlasFrame);
  atlasFrame = requestAnimationFrame(() => {
    const board = atlasLinks.getBoundingClientRect();
    if (topologyReady) drawMapMinimap();
    if (!board.width || !board.height) return;
    const density = Math.min(window.devicePixelRatio || 1, 2);
    atlasLinks.width = Math.round(board.width * density);
    atlasLinks.height = Math.round(board.height * density);
    const context = atlasLinks.getContext("2d");
    if (!context) return;
    const company = missionAtlas.classList.contains("mission-company-map");
    const regional = missionAtlas.dataset.icView === "atlas" && !missionAtlas.hasAttribute("data-ic-large") &&
      !missionAtlas.classList.contains("mission-environment-map");
    if (company && !regional) return;
    context.scale(density, density);
    const hub = find(company ? ".ic-company-hub" : ".mission-atlas-hub")?.getBoundingClientRect();
    if (!hub?.width) return;
    if (regional) {
      context.strokeStyle = "#263d55";
      for (let row = -30; row < board.height + 40; row += 29) {
        context.beginPath();
        for (let x = 0; x <= board.width; x += 8) {
          const y = row + Math.sin(x / board.width * Math.PI * 2 + row / 170) * 21;
          if (x === 0) context.moveTo(x, y);
          else context.lineTo(x, y);
        }
        context.stroke();
      }
      for (const button of missionAtlas.querySelectorAll(company ? ".ic-company-tiles [data-atlas-node]" : ".mission-atlas-projects [data-atlas-node]")) {
        const target = button.getBoundingClientRect();
        if (!target.width) continue;
        const selected = button.getAttribute("aria-pressed") === "true";
        context.setLineDash(selected ? [] : [3, 5]);
        context.strokeStyle = selected ? "#f1c77c" : "#45617a";
        context.beginPath();
        context.moveTo(hub.left + hub.width / 2 - board.left, hub.top + hub.height / 2 - board.top);
        context.lineTo(target.left + target.width / 2 - board.left, target.top + target.height / 2 - board.top);
        context.stroke();
      }
      return;
    }
    const compact = matchMedia("(max-width: 550px)").matches;
    for (const lane of missionAtlas.querySelectorAll("[data-atlas-projects]")) {
      const start = lane.dataset.atlasProjects === "start";
      const clip = lane.getBoundingClientRect();
      for (const button of lane.querySelectorAll("button")) {
        const node = button.getBoundingClientRect();
        if (!node.width) continue;
        const middle = node.top + node.height / 2;
        if (middle < clip.top || middle > clip.bottom) continue;
        const fromX = (compact ? hub.left + hub.width / 2 : start ? hub.left : hub.right) - board.left;
        const fromY = (compact ? hub.bottom : hub.top + hub.height / 2) - board.top;
        const toX = (start ? node.right : node.left) - board.left;
        const toY = middle - board.top;
        const bend = compact ? fromX : (fromX + toX) / 2;
        const selected = button.getAttribute("aria-pressed") === "true";
        context.strokeStyle = selected ? "#f0c579" : "#52647b";
        context.lineWidth = selected ? 2 : 1;
        context.beginPath();
        context.moveTo(fromX, fromY);
        context.lineTo(bend, fromY);
        context.lineTo(bend, toY);
        context.lineTo(toX, toY);
        context.stroke();
      }
    }
  });
}

function drawMapMinimap() {
  if (!mapMinimap || mapMinimap.hidden) return;
  const canvas = mapMinimap.querySelector("canvas");
  const context = canvas.getContext("2d");
  const board = companyTopology.getBoundingClientRect();
  if (!context || !board.width || !board.height) return;
  context.clearRect(0, 0, canvas.width, canvas.height);
  for (const node of companyTopology.querySelectorAll("button")) {
    const bounds = node.getBoundingClientRect();
    context.fillStyle = node.getAttribute("aria-pressed") === "true" ? "#f0c579" : "#9cc4e9";
    context.fillRect(18 + (bounds.left - board.left) / board.width * (canvas.width - 36),
      15 + (bounds.top - board.top) / board.height * (canvas.height - 30),
      bounds.width / board.width * (canvas.width - 36), Math.max(5, bounds.height / board.height * 25));
  }
}

function setMapArrange(enabled) {
  if (!mapArrange) return;
  mapArrange.setAttribute("aria-pressed", String(enabled));
  companyTopology.classList.toggle("is-arranging", enabled);
  for (const node of companyTopology.querySelectorAll("button")) node.draggable = enabled;
}

function paintCompanyTopology(organization, project, applications) {
  const ready = applications !== undefined;
  const environments = applications?.reduce((total, app) => total + app.environments.length, 0);
  const scope = section => projectWorkspaceHash(organization.id, project.id, section);
  const source = [
    ["Repository connections", "Per application", "Select an application and environment to review its repository binding.", "repositories"],
    ["Domains & Edge", "Unavailable", "Domain and edge management is unavailable in this release."]
  ];
  const workload = applications?.length ? applications.map(app => {
    const observation = mapObservations.get(environmentKey(app.id, app.inspectionEnvironment));
    const state = observation ? `${observation.state === "healthy" ? "Last checked healthy" : "Attention at last check"} · v${observation.release.version}` : "Registered";
    const detail = app.environments.length ? `Environments: ${app.environments.join(", ")}` : "No environments registered.";
    return [app.name, state, detail, undefined, app.id, observation?.state];
  }) : [["Application", "Not registered", project.role === "owner"
    ? "Register an application and its first environment for this company."
    : "This company has no registered applications.", "applications"]];
  const data = [
    ["Environments", environments ? `${environments} registered` : "Not registered", "View the environments registered to this company’s applications.", "environments"],
    ["Configuration", "Per environment", "Choose a registered environment to see its saved configuration and any observed runtime revision.", "configuration"]
  ];
  renderDashboardSummary({ company: project, organization, applications: applications?.length, environments });
  companyTopology.hidden = !ready;
  companyTopology.replaceChildren();
  const hasMap = ready && !mapViewport.classList.contains("mission-map-as-list");
  if (mapArrange) mapArrange.hidden = !hasMap;
  if (mapMinimap) mapMinimap.hidden = !hasMap;
  find("[data-atlas-count]").textContent = ready
    ? `${applications.length} ${applications.length === 1 ? "application" : "applications"} · ${environments} ${environments === 1 ? "environment" : "environments"}`
    : "Loading inventory…";
  mapLegend.textContent = ready && applications.length ? "Registered inventory" : ready ? "Setup map · No connected resources shown" : "Registry read pending";
  const activityScope = find("[data-activity-scope]");
  if (activityScope) {
    activityScope.textContent = project.name;
    activityScope.hidden = false;
  }
  const select = (button, name, detail, section, app) => {
    resetAtlasInspector(detail);
    button.setAttribute("aria-pressed", "true");
    atlasSelection.textContent = name;
    if (atlasFacts) {
      renderEvidenceFacts(atlasFacts, [["Company", project.name], ["Connection", button.querySelector("small").textContent]]);
      atlasFacts.hidden = false;
    }
    if (app) {
      atlasApplication = app;
      atlasOpen.textContent = "Show application details";
      atlasOpen.hidden = false;
    } else if (section) {
      atlasDestination.href = scope(section);
      atlasDestination.textContent = ({
        repositories: "Open repository connections",
        applications: project.role === "owner" ? "Register an application" : "View applications",
        environments: "Open environments",
        configuration: "Open configuration",
        deployments: "Open deployments",
        infrastructure: "Open infrastructure"
      })[section];
      atlasDestination.hidden = false;
    }
    drawMapMinimap();
  };
  resetAtlasInspector(ready ? "" : "Checking applications and environments for this company.");
  atlasSelection.textContent = ready ? project.name : "Company inventory";
  if (!ready) return;
  if (dashboard) {
    const verified = [...mapObservations.values()].some(record => record.release?.version != null);
    const regions = [source[0], ["Applications", applications.length ? `${applications.length} registered` : "Not registered", "Manage the applications registered to this company.", "applications"],
      data[0], ["Deployments", verified ? "Release check available" : "Unobserved", "Review releases for this company’s registered environments.", "deployments"],
      ["Infrastructure / compute", mapObservations.size ? "Workload checks available" : "Unobserved", "Inspect workloads by application and environment.", "infrastructure"]];
    const tiles = commandElement("ul", "ic-company-tiles");
    tiles.setAttribute("aria-label", "Company management areas");
    for (const [name, state, detail, section] of regions) {
      const item = commandElement("li");
      const button = commandElement("button", "ic-region");
      button.dataset.atlasNode = "";
      button.setAttribute("aria-pressed", "false");
      button.append(commandElement("strong", "", name), commandElement("small", "", state));
      button.addEventListener("click", () => { select(button, name, detail, section); openDashboardInspector(); });
      item.append(button);
      tiles.append(item);
    }
    const hub = commandElement("div", "ic-company-hub");
    hub.append(commandElement("strong", "", project.name), commandElement("small", "", "Company registry"));
    companyTopology.append(tiles, hub);
  }
  for (const [label, resources] of [["Source & Edge", source], ["Application", workload], ["Data & Configuration", data]]) {
    const lane = document.createElement("section");
    const heading = document.createElement("h3");
    const list = document.createElement("ul");
    heading.textContent = label;
    lane.append(heading, list);
    for (const [name, state, detail, section, app, observation] of resources) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      const title = document.createElement("strong");
      const status = document.createElement("small");
      button.type = "button";
      button.dataset.atlasNode = app ?? "";
      if (observation) button.dataset.observedState = observation;
      button.setAttribute("aria-pressed", "false");
      title.textContent = name;
      status.textContent = state;
      button.append(title, status);
      item.append(button);
      list.append(item);
      button.addEventListener("click", () => { select(button, name, detail, section, app); openDashboardInspector(); });
      if (resources === workload && item === list.firstChild) select(button, name, detail, section, app);
    }
    companyTopology.append(lane);
  }
  drawAtlasLinks();
}

function paintAtlas(organization, projects = [], registryPath, revision, project, applications) {
  if (!atlasReady) return;
  missionAtlas.classList.remove("mission-environment-map");
  if (catalogReady) find(".mission-topology-lanes").hidden = true;
  missionAtlas.hidden = !organization;
  missionAtlas.toggleAttribute("data-ic-large", !project && projects.length > 6);
  if (dashboard && !project) renderDashboardSummary({ organization, companies: registryPath ? projects.length : undefined });
  if (topologyReady) {
    const company = Boolean(organization && project);
    missionAtlas.classList.toggle("mission-company-map", company);
    companyTopology.hidden = true;
    if (mapMinimap) mapMinimap.hidden = true;
    if (mapArrange) mapArrange.hidden = true;
    setMapArrange(false);
    companyTopology.replaceChildren();
    mapLegend.textContent = "Registered relationships";
    find("[data-activity-scope]").hidden = true;
    if (company) {
      for (const list of missionAtlas.querySelectorAll("[data-atlas-projects]")) list.replaceChildren();
      workspace.classList.toggle("mission-atlas-populated", Boolean(applications?.length));
      paintCompanyTopology(organization, project, applications);
      if (dashboard) { syncDashboardMapTools(); filterDashboardAtlas(); }
      return;
    }
  }
  const records = project ? applications ?? [] : projects;
  const kind = project ? "application" : "project";
  workspace.classList.toggle("mission-atlas-populated", records.length > 0);
  find("[data-atlas-organization]").textContent = project?.name ?? organization?.name ?? "";
  const atlasKind = find("[data-atlas-kind]");
  if (atlasKind) atlasKind.textContent = project ? "Project workspace" : "Organization";
  find("[data-atlas-count]").textContent = registryPath
    ? project ? `${records.length} ${kind}${records.length === 1 ? "" : "s"}` : `${records.length} ${records.length === 1 ? "company" : "companies"}`
    : "";
  find("[data-atlas-list]").hidden = commandReady || !projects.length;
  let message = "";
  if (project) message = records.length ? "Select an application to see its registered environments." : "No applications registered.";
  else if (registryPath) message = projects.length ? "Select a project to see its applications and environments." : "No projects are registered in this scope.";
  else if (organization) message = "Checking available projects…";
  resetAtlasInspector(message);
  if (project) atlasSelection.textContent = project.name;
  const split = Math.ceil(records.length / 2);
  for (const [lane, nodes] of [["start", records.slice(0, split)], ["end", records.slice(split)]]) {
    const list = find(`[data-atlas-projects="${lane}"]`);
    list.setAttribute("aria-label", `${lane === "end" ? "More " : ""}${kind} nodes`);
    list.replaceChildren(...nodes.map((record, index) => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      const name = document.createElement("strong");
      const role = document.createElement("small");
      item.dataset.icRegionIndex = String(lane === "start" ? index + 1 : split + index + 1);
      button.type = "button";
      button.dataset.atlasNode = record.id;
      button.setAttribute("aria-pressed", "false");
      name.textContent = record.name;
      role.textContent = project ? "Application" : record.role;
      if (project) {
        const observation = mapObservations.get(environmentKey(record.id, record.inspectionEnvironment));
        if (observation) {
          button.dataset.observedState = observation.state;
          role.textContent = `${observation.state === "healthy" ? "Last checked healthy" : "Attention at last check"} · v${observation.release.version}`;
        }
      }
      button.append(name, role);
      button.addEventListener("click", () => {
        if (project) {
          if (workspaceClosed || revision !== projectRevision || !button.isConnected) return;
          resetAtlasInspector();
          button.setAttribute("aria-pressed", "true");
          atlasSelection.textContent = record.name;
          atlasStatus.textContent = record.environments.length ? "Registered environments" : "No registered environments.";
          atlasApps.replaceChildren(...record.environments.map(environment => {
            const item = document.createElement("li");
            item.textContent = environment;
            return item;
          }));
          atlasApplication = record.id;
          atlasOpen.textContent = "Show application details";
          atlasOpen.hidden = false;
          openDashboardInspector();
          drawAtlasLinks();
          return;
        }
        void selectAtlasProject({ project: record, organization: organization.id, registryPath, revision, button });
      });
      item.append(button);
      return item;
    }));
  }
  if (dashboard) filterDashboardAtlas();
  else drawAtlasLinks();
}

function environmentTarget() {
  return activeEnvironment.value === "" ? undefined : mapEnvironments[Number(activeEnvironment.value)];
}

function refreshEnvironmentEvidence(application, environment) {
  const current = environmentTarget();
  if (current?.application.id === application && current.environment === environment) paintEnvironmentAtlas(current);
}

function paintReleaseTrail() {
  const panel = find("[data-command-trail]");
  const target = environmentTarget();
  const key = target && environmentKey(target.application.id, target.environment);
  const result = mapObservations.get(key);
  const saved = mapSavedConfigurations.get(key);
  const companyOverview = topologyReady && mapProject && workspace.dataset.companyView === "overview";
  panel.hidden = !companyOverview && !result && saved === undefined;
  const facts = [
    ["Observed release", result && `v${result.release.version}`],
    ["Consumed configuration", result?.consumedConfiguration && `r${result.consumedConfiguration.revision}`],
    ["Saved configuration", saved === undefined ? undefined : `r${saved}`]
  ];
  renderEvidenceFacts(panel.querySelector("dl"), facts, companyOverview ? "Not observed" : "Unverified");
}

function renderEvidenceFacts(list, facts, unknown) {
  list.replaceChildren(...facts.map(([label, value]) => {
    const row = document.createElement("div");
    const term = document.createElement("dt");
    const description = document.createElement("dd");
    term.textContent = label;
    description.textContent = value ?? unknown;
    row.append(term, description);
    return row;
  }));
}

function paintEnvironmentAtlas({ application, environment }) {
  missionAtlas.classList.add("mission-environment-map");
  if (topologyReady) {
    missionAtlas.classList.remove("mission-company-map");
    companyTopology.hidden = true;
    if (mapMinimap) mapMinimap.hidden = true;
    if (mapArrange) mapArrange.hidden = true;
    setMapArrange(false);
    mapLegend.textContent = "Registered relationships and observed evidence";
  }
  if (catalogReady) find(".mission-topology-lanes").hidden = false;
  const key = environmentKey(application.id, environment);
  const result = mapObservations.get(key);
  const saved = mapSavedConfigurations.get(key);
  const status = result ? (result.state === "healthy" ? "Healthy when checked" : "Needs attention") : "Registered";
  const bound = application.inspectionEnvironment === environment;
  const notes = [result ? `Checked ${new Date(result.observedAt).toLocaleString()}.` :
    mapDeniedInspections.has(key) ? "Workload inspection evidence is unavailable to this workspace." :
      bound ? "Open the application controls to check workload health." : "No workload inspection is bound to this environment."];
  if (result?.consumedConfiguration) notes.push(`Consumed configuration revision ${result.consumedConfiguration.revision}.`);
  const select = (label, detail, button) => {
    resetAtlasInspector(detail);
    if (button) button.setAttribute("aria-pressed", "true");
    atlasSelection.textContent = label;
    atlasApplication = application.id;
    atlasOpen.textContent = "Show application details";
    atlasOpen.hidden = false;
    drawAtlasLinks();
  };
  const source = [[application.name, "Application", `Registered in ${mapProject.project.name}.`]];
  const evidence = [];
  if (result) evidence.push(["Observed release", `Version ${result.release.version}`, `Commit ${result.release.commit}. ${notes[0]}`]);
  if (result?.consumedConfiguration) evidence.push(["Runtime configuration", `Consumed r${result.consumedConfiguration.revision}`, `${notes[1]} See the application details to check the saved revision.`]);
  if (saved !== undefined) evidence.push(["Saved configuration", `Saved r${saved}`, "This is the saved revision. The workload reports the revision it actually consumed."]);
  find("[data-atlas-count]").textContent = `${application.name} / ${environment}`;
  find("[data-atlas-organization]").textContent = environment;
  find("[data-atlas-kind]").textContent = status;
  for (const [lane, resources] of [["start", source], ["end", evidence]]) {
    const list = find(`[data-atlas-projects="${lane}"]`);
    list.setAttribute("aria-label", lane === "start" ? "Registered application" : "Observed workload evidence");
    list.replaceChildren(...resources.map(([name, kind, detail]) => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      const label = document.createElement("strong");
      const caption = document.createElement("small");
      button.type = "button";
      button.dataset.atlasNode = "";
      button.setAttribute("aria-pressed", "false");
      label.textContent = name;
      caption.textContent = kind;
      button.append(label, caption);
      button.addEventListener("click", () => { select(name, detail, button); openDashboardInspector(); });
      item.append(button);
      return item;
    }));
  }
  select(environment, `${status}. ${notes.join(" ")}`);
  if (topologyReady && atlasFacts) {
    renderEvidenceFacts(atlasFacts, [
      ["Environment", environment],
      ["Observed release", result && `v${result.release.version}`],
      ["Consumed configuration", result?.consumedConfiguration && `r${result.consumedConfiguration.revision}`],
      ["Saved configuration", saved === undefined ? undefined : `r${saved}`]
    ], "Not observed");
    atlasFacts.hidden = false;
  }
  paintReleaseTrail();
  if (dashboard) filterDashboardAtlas();
}

async function selectAtlasProject(selection) {
  const view = workspace.dataset.missionView;
  if (workspaceClosed || (view !== "overview" && !(commandReady && view === "infrastructure")) ||
      selection.revision !== projectRevision || selection.organization !== organizationControl.value) return;
  resetAtlasInspector("Loading applications…");
  openDashboardInspector();
  const read = atlasRead;
  const current = () => read === atlasRead && !workspaceClosed &&
    workspace.dataset.missionView === view && selection.revision === projectRevision &&
    selection.organization === organizationControl.value;
  atlasProject = selection;
  selection.button.setAttribute("aria-pressed", "true");
  drawAtlasLinks();
  atlasSelection.textContent = selection.project.name;
  try {
    const records = await readRegistryList(`${selection.registryPath}/${encodeURIComponent(selection.project.id)}/applications`);
    if (!current()) return;
    atlasApps.replaceChildren(...records.map(app => {
      if (typeof app.name !== "string" || !Array.isArray(app.environments) ||
          !app.environments.every(environment => typeof environment === "string")) throw new Error("Invalid application record");
      const item = document.createElement("li");
      const label = document.createElement("strong");
      const environments = document.createElement("ul");
      environments.setAttribute("aria-label", "Registered environments");
      label.textContent = app.name;
      for (const environment of app.environments) {
        const target = document.createElement("li");
        target.textContent = environment;
        environments.append(target);
      }
      if (!app.environments.length) {
        const empty = document.createElement("li");
        empty.textContent = "No registered environments";
        environments.append(empty);
      }
      item.append(label, environments);
      return item;
    }));
    atlasStatus.textContent = records.length ? `${records.length} ${records.length === 1 ? "application" : "applications"} registered` : "No applications registered.";
    atlasOpen.hidden = false;
  } catch (error) {
    if (!current()) return;
    if (error.status === 401) {
      clearWorkspace();
      location.replace("/sign-in");
      return;
    }
    if (error.status === 403 || error.status === 404) {
      void loadProjects(undefined, "Project access changed. The registry has been refreshed.");
      return;
    }
    atlasStatus.textContent = "The application registry could not be reached.";
    atlasRetry.hidden = false;
  }
}

atlasRetry?.addEventListener("click", () => {
  if (atlasProject) {
    atlasProject.button.focus();
    void selectAtlasProject(atlasProject);
  }
});

atlasOpen?.addEventListener("click", () => {
  if (atlasApplication && workspace.dataset.missionView === "project") {
    const application = [...projectList.querySelectorAll("[data-application-record]")]
      .find(item => item.dataset.applicationRecord === atlasApplication);
    const label = application?.querySelector("strong");
    if (label) {
      label.tabIndex = -1;
      label.focus();
    }
    return;
  }
  if (!atlasProject || atlasProject.revision !== projectRevision || atlasProject.organization !== organizationControl.value) return;
  if (focusedProjectsReady) {
    rememberProjectTrigger(atlasProject.organization, atlasProject.project.id);
    location.hash = projectWorkspaceHash(atlasProject.organization, atlasProject.project.id);
  } else {
    legacyAtlasNavigation = { project: atlasProject.project.id, organization: atlasProject.organization };
    location.hash = "projects";
  }
});

if (atlasReady && atlasLinks) {
  const atlasResize = new ResizeObserver(drawAtlasLinks);
  atlasResize.observe(atlasLinks);
  for (const lane of missionAtlas.querySelectorAll("[data-atlas-projects]")) {
    lane.addEventListener("scroll", drawAtlasLinks, { passive: true });
  }
}

if (commandReady) {
  for (const selector of ["[data-map-tools]", "[data-map-footer]", "[data-workspace-picker]", "[data-command-organization]"]) {
    find(selector).hidden = false;
  }
  const picker = find("[data-organization-picker]");
  find("[data-command-organization]").dataset.missionRoute = "organization";
  picker.querySelector("span").classList.add("mission-sr-only");
  commandScope.prepend(picker);
  const zoomFit = find('[data-map-zoom="fit"]');
  const list = find("[data-map-list]");
  const viewport = mapViewport;
  if (topologyReady) {
    mapMinimap?.addEventListener("click", () => zoomFit.click());
    mapArrange?.addEventListener("click", () => setMapArrange(mapArrange.getAttribute("aria-pressed") !== "true"));
    let dragged;
    companyTopology.addEventListener("dragstart", event => {
      if (!event.target.closest("button")?.draggable || !event.dataTransfer) return;
      dragged = event.target.closest("li");
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", "map-node");
    });
    companyTopology.addEventListener("dragend", () => { dragged = undefined; });
    companyTopology.addEventListener("dragover", event => {
      if (dragged?.parentElement === event.target.closest("ul")) event.preventDefault();
    });
    companyTopology.addEventListener("drop", event => {
      const target = event.target.closest("li");
      if (!dragged || !target || dragged.parentElement !== target.parentElement || dragged === target) return;
      event.preventDefault();
      if (event.clientY < target.getBoundingClientRect().top + target.offsetHeight / 2) target.before(dragged);
      else target.after(dragged);
      drawMapMinimap();
    });
    companyTopology.addEventListener("keydown", event => {
      const button = event.target.closest("button");
      if (!button?.draggable || !event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
      const item = button.closest("li");
      const previous = event.key === "ArrowUp";
      const sibling = previous ? item.previousElementSibling : item.nextElementSibling;
      if (!sibling) return;
      event.preventDefault();
      if (previous) sibling.before(item);
      else sibling.after(item);
      button.focus();
      drawMapMinimap();
    });
    const assistant = find("[data-mission-assistant]");
    if (assistant) assistant.hidden = false;
  }
  for (const button of missionAtlas.querySelectorAll("[data-map-zoom]")) {
    button.addEventListener("click", () => {
      mapScale = button === zoomFit ? 100 : Math.max(75, Math.min(160, mapScale + (button.dataset.mapZoom === "in" ? 15 : -15)));
      viewport.style.setProperty("--map-scale", `${mapScale}%`);
      if (button === zoomFit) viewport.scrollTo(0, 0);
      find("[data-map-scale]").textContent = `${mapScale}%`;
      drawAtlasLinks();
    });
  }
  if (topologyReady && mapFocus && document.fullscreenEnabled) {
    mapFocus.hidden = false;
    mapFocus.addEventListener("click", async () => {
      try {
        if (document.fullscreenElement === missionAtlas) await document.exitFullscreen();
        else await missionAtlas.requestFullscreen();
      } catch {
        // The other map controls remain available when the host denies fullscreen.
      }
    });
    document.addEventListener("fullscreenchange", () => {
      const focused = document.fullscreenElement === missionAtlas;
      mapFocus.setAttribute("aria-pressed", String(focused));
      mapFocus.textContent = focused ? "Exit focus" : "Focus map";
      drawAtlasLinks();
    });
  }
  list.addEventListener("click", () => {
    const enabled = list.getAttribute("aria-pressed") !== "true";
    if (enabled && document.fullscreenElement === missionAtlas) void document.exitFullscreen().catch(() => {});
    list.setAttribute("aria-pressed", String(enabled));
    list.textContent = enabled ? "Map view" : "List view";
    viewport.classList.toggle("mission-map-as-list", enabled);
    find("[data-map-tools]").hidden = enabled;
    if (topologyReady && !companyTopology.hidden) {
      setMapArrange(false);
      if (mapArrange) mapArrange.hidden = enabled;
      if (mapMinimap) mapMinimap.hidden = enabled;
    }
    drawAtlasLinks();
  });
  if (topologyReady && find("[data-mission-assistant]")) {
    dashboard = installIntelligentCommand();
    setDashboardMapView(compactMission.matches ? "list" : "atlas");
  }
  activeProject.addEventListener("change", () => {
    if (!activeOrganization() || workspaceClosed || activeProject.disabled) return;
    const organization = organizationControl.value;
    const project = activeProject.value;
    const current = projectWorkspaceRoute();
    if (current?.organization === organization && current.project === project) return;
    const route = current?.section ?? location.hash.slice(1);
    const section = companySectionForRoute(route === "preview-setup" ? "applications" : route);
    const target = project ? projectWorkspaceHash(organization, project, section) : "#overview";
    if (target === location.hash) return;
    ++projectRevision;
    clearCommandActivity();
    clearObservedAttention();
    showEnvironmentChoices();
    resetProjectSetup();
    paintAtlas();
    projectList.replaceChildren();
    location.hash = target;
  });
  activeEnvironment.addEventListener("change", () => {
    if (!mapProject || mapProject.revision !== projectRevision || workspace.dataset.missionView !== "project") return;
    const selected = environmentTarget();
    if (commercialReady) {
      const scope = projectWorkspaceRoute();
      if (scope?.section === "overview") {
        const base = projectWorkspaceHash(scope.organization, scope.project);
        const next = selected ? base + "?" + new URLSearchParams({ application: selected.application.id, environment: selected.environment }) : base;
        if (next !== location.hash) { location.hash = next; return; }
      }
    }
    if (selected) paintEnvironmentAtlas(selected);
    else paintAtlas(mapProject.organization, [], mapProject.path, mapProject.revision, mapProject.project, mapProject.applications);
    filterCommandActivity();
    paintReleaseTrail();
    dashboard?.presence.sync();
  });
  commandSetup.addEventListener("click", () => {
    if (commandSetup.dataset.previewTarget) {
      location.hash = commandSetup.dataset.previewTarget;
      return;
    }
    if (setupPanel.hidden) return;
    const control = setupPanel.querySelector("form:not([hidden]) input") || setupPanel.querySelector("h2");
    control.tabIndex = 0;
    control.focus();
  });
}

if (catalogReady) {
  const pageLink = (route, label) => {
    const link = document.createElement("a");
    const scope = projectWorkspaceRoute();
    const authorized = scope?.project === activeProject.value && scope.organization === organizationControl.value;
    link.href = scopeNavigationHref(route, authorized ? scope : null);
    link.textContent = label;
    return link;
  };
  const groups = [...missionNavigation.querySelectorAll(".mission-nav-group")];
  const sharedRoutes = developerReady ? ["organization", "account"] : ["organization", "developer", "account"];
  const sharedGroup = serviceWorkbenchReady ? commandElement("div", "mission-nav-group") : null;
  if (sharedGroup) {
    sharedGroup.setAttribute("role", "group");
    sharedGroup.setAttribute("aria-label", "Organization and account");
    const label = commandElement("p", "", "Organization & account");
    label.setAttribute("aria-hidden", "true");
    sharedGroup.append(label);
    missionNavigation.append(sharedGroup);
  }
  for (const [index, pages] of missionCatalog.entries()) {
    const group = groups[index];
    group.hidden = false;
    for (const [route, label] of pages) {
      const existing = [...missionNavigation.querySelectorAll("a")].find(link => link.hash === `#${route}` ||
        (route === "account" && link.getAttribute("href") === "/account"));
      const link = existing ?? pageLink(route, label);
      if (route === "account") link.dataset.missionAccount = "";
      else link.dataset.missionRoute = route;
      link.textContent = label;
      const destination = sharedGroup && sharedRoutes.includes(route) ? sharedGroup : group;
      destination.append(link);
    }
  }
  if (commercialReady) commercial = installCommercialWorkspace();
  else if (topologyReady) commandActivity.after(companyDirectory);
  const results = find("[data-mission-command-results]");
  function filterPages() {
    const query = commandFilter.value.trim().toLowerCase();
    const destinations = commercialReady ? [
      ...missionCatalog.flat(), ...[...commercialFamilies].map(([route, [title]]) => [route, title])
    ] : missionCatalog.flat();
    const matches = destinations.filter(([, label]) => label.toLowerCase().includes(query));
    results.replaceChildren(...matches.map(([route, label, state]) => {
      const row = document.createElement("li");
      const link = pageLink(route, label);
      link.addEventListener("click", () => commandDialog.close());
      row.append(link);
      if (state) {
        const unavailable = document.createElement("span");
        unavailable.textContent = "Unavailable";
        row.append(unavailable);
      }
      return row;
    }));
    find("[data-mission-command-empty]").hidden = matches.length > 0;
  }
  function openCommands() {
    if (workspaceClosed || commandScope.hidden || commandDialog.open) return;
    commandFilter.value = "";
    filterPages();
    commandDialog.showModal();
    commandFilter.focus();
  }
  commandFilter.addEventListener("input", filterPages);
  commandDialog.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    commandDialog.close();
  });
  for (const button of document.querySelectorAll("[data-mission-command]")) {
    button.hidden = false;
    button.addEventListener("click", openCommands);
  }
  document.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k" && !commandScope.hidden) {
      event.preventDefault();
      openCommands();
    }
  });
  find("[data-mission-rail-tools]").hidden = false;
  railSetup.addEventListener("click", () => {
    if (commandSetup.dataset.previewTarget || !setupPanel.hidden) commandSetup.click();
    else if (location.hash === "#projects") missionHeading.focus();
    else location.hash = "projects";
  });
}

function developerSourceRoute(scope) {
  const query = scope?.registeredTarget;
  const origin = query?.size === 1 && companyReturn(query.get("return"));
  return origin && origin.section !== "developer" && origin.organization === scope.organization &&
    origin.project === scope.project ? origin : null;
}

function renderScopedServiceInventory(services) {
  const destinations = new Map([
    ["build-deploy", "service-build"], ["backend-services", "service-backend"],
    ["edge-network", "service-edge"], ["infrastructure", "service-infrastructure"],
    ["intelligence-automation", "service-intelligence"], ["security-governance", "service-governance"],
    ["operations", "service-operations"]
  ]);
  const families = new Map();
  for (const service of services) {
    if (!families.has(service.family)) families.set(service.family, []);
    families.get(service.family).push(service);
  }
  const inventory = commandElement("div", "developer-service-inventory");
  for (const [family, records] of families) {
    const group = commandElement("details");
    const list = commandElement("ul");
    list.setAttribute("role", "list");
    const label = commercialFamilies.get(destinations.get(family))?.[0] ?? family;
    group.append(commandElement("summary", "", label + " (" + records.length + ")"), list);
    for (const service of records) {
      const row = commandElement("li");
      const states = commandElement("dl");
      const evidence = service.recordEvidence;
      states.append(
        commandElement("dt", "", "Entitlement"), commandElement("dd", "", service.entitlement.state === "unknown" ? "Unknown" : service.entitlement.state),
        commandElement("dt", "", "Availability"), commandElement("dd", "", service.operationalAvailability.state === "unverified" ? "Unverified" : service.operationalAvailability.state),
        commandElement("dt", "", "Environment evidence")
      );
      const detail = commandElement("dd", "", evidence.state === "recorded" ? "Recorded" :
        evidence.state === "not_recorded" ? "No record" : "Unknown");
      if (evidence.state === "recorded") {
        const time = workbenchCheckTime(evidence.recordedAt);
        if (time) detail.append(" · ", time);
      }
      states.append(detail);
      row.append(commandElement("strong", "", service.name), states);
      list.append(row);
    }
    inventory.append(group);
  }
  return inventory;
}

function renderDeveloperCatalog(result) {
  const item = commandElement("li", "developer-catalog");
  const operations = commandElement("label", "developer-select", "Operation");
  const select = commandElement("select");
  operations.append(select);
  const grid = commandElement("div", "access-workbench-grid");
  const contract = commandElement("section", "access-workbench-panel");
  const identity = commandElement("section", "access-workbench-panel");
  const title = commandElement("h3");
  contract.setAttribute("aria-live", "polite");
  const method = commandElement("span", "developer-method");
  const route = commandElement("code");
  const endpoint = commandElement("div", "developer-endpoint");
  const authority = commandElement("p");
  const readback = commandElement("div");
  const inventory = commandElement("div");
  const project = projectWorkspaceRoute();
  const selection = developerSourceRoute(project)?.registeredTarget;
  const application = selection?.get("application");
  const environment = selection?.get("environment");
  endpoint.append(method, route);
  contract.append(title, endpoint, commandElement("h4", "", "Required authority"), authority, readback);
  identity.append(commandElement("h3", "", "Client access"),
    commandElement("p", "", "HTTP API · Cloud account session"),
    commandElement("p", "", "Each request rechecks access to its resource."),
    commandElement("p", "", "SDK, CLI, MCP and event adapters require separate qualification."),
    commandElement("h4", "", "Contract"),
    commandElement("code", "", result.schema));
  result.operations.forEach(({ name }, index) => select.add(new Option(name, String(index))));
  const show = () => {
    const operation = result.operations[Number(select.value)];
    title.textContent = operation.name;
    method.textContent = operation.method;
    route.textContent = operation.path;
    authority.textContent = operation.access;
    readback.replaceChildren();
    inventory.replaceChildren();
    if (operation.id === "services.catalog.read" && operation.method === "GET" && application && environment) {
      const check = commandElement("div");
      check.append(commandElement("p", "", `${application} / ${environment}`));
      addScopedWorkbenchCheck(check, { organization: project.organization, project: project.project, application, environment }, {
        label: "Read this environment’s catalog", path: "/services", schema: "paige.cloud.environment-service-catalog.v1",
        waiting: "Reading this environment…", signIn: "Sign in again to read the catalog.",
        retry: "Could not read the catalog. Try again.",
        onRead: () => inventory.replaceChildren(),
        render(status, catalog) {
          if (catalog.catalogVersion !== 1 || !validCatalogServices(catalog.services)) {
            throw new Error("Unexpected service catalog");
          }
          const count = catalog.services.length;
          if (count) inventory.replaceChildren(renderScopedServiceInventory(catalog.services));
          status.textContent = `${count} ${count === 1 ? "service" : "services"} listed. Entitlements and availability vary by service.`;
        }
      });
      readback.append(check);
    }
  };
  select.addEventListener("change", show);
  show();
  grid.append(contract, identity);
  item.append(commandElement("h3", "", "Private operation catalog"), operations, grid, inventory);
  return item;
}

function setDeveloperScope(scope) {
  if (!developerBack || !developerProjects || !developerDeployments) return;
  const query = scope?.registeredTarget;
  const origin = query?.size === 1 && companyReturn(query.get("return"));
  const sameCompany = origin && origin.section !== "developer" && origin.organization === scope.organization && origin.project === scope.project;
  developerBack.hidden = !scope;
  if (!scope) {
    developerBack.removeAttribute("href");
    developerBack.textContent = "";
    developerProjects.href = "#projects";
    developerDeployments.href = "#deployments";
    return;
  }
  const applications = projectWorkspaceHash(scope.organization, scope.project, "applications");
  const deployments = projectWorkspaceHash(scope.organization, scope.project, "deployments");
  const target = sameCompany ? origin.registeredTarget : null;
  const application = target?.get("application");
  const environment = target?.get("environment");
  developerProjects.href = application ? `${applications}?${new URLSearchParams({ application })}` : applications;
  developerDeployments.href = application && environment
    ? `${deployments}?${new URLSearchParams({ application, environment })}` : deployments;
  developerBack.href = sameCompany ? query.get("return") : applications;
  const label = sameCompany && origin.section !== "overview" ? companySectionLabel(origin.section) : null;
  developerBack.textContent = label ? `Back to ${label}` : sameCompany ? "Back to company overview" : "Back to applications";
}

function renderDeveloperDelivery(delivery) {
  const statusLabels = { readback: "Readback only", unavailable: "Unavailable" };
  if (!Array.isArray(delivery) || !delivery.length || !delivery.every(stage => stage &&
      [stage.id, stage.name, stage.detail].every(value => typeof value === "string") &&
      Object.hasOwn(statusLabels, stage.status))) return null;

  const section = commandElement("section");
  const stages = commandElement("ol");
  for (const { name, status, detail } of delivery) {
    const stage = commandElement("li");
    stage.append(commandElement("strong", "", name), commandElement("p", "", `${statusLabels[status]}. ${detail}`));
    stages.append(stage);
  }
  section.append(commandElement("h3", "", "Application delivery"), stages);
  return section;
}

function renderDeveloperOnboarding(onboarding) {
  const { steps, pending, delivery } = onboarding ?? {};
  if (!Array.isArray(steps) || !steps.length || !Array.isArray(pending) || !pending.length ||
      !steps.every(step => step && [step.name, step.method, step.path, step.detail].every(value => typeof value === "string")) ||
      !pending.every(item => typeof item?.name === "string")) return null;

  const item = commandElement("li", "developer-onboarding");
  const guide = commandElement("details");
  const list = commandElement("ol");
  for (const { name, method, path, access, detail, example } of steps) {
    const step = commandElement("li");
    step.append(commandElement("strong", "", name), commandElement("code", "", method + " " + path),
      commandElement("p", "", detail));
    if (typeof access === "string") step.append(commandElement("p", "", access));
    if (example) step.append(commandElement("code", "", JSON.stringify(example)));
    list.append(step);
  }
  const deliveryGuide = renderDeveloperDelivery(delivery);
  const stages = new Set(deliveryGuide ? delivery.map(stage => stage.id) : []);
  const limits = commandElement("ul");
  for (const { id, name } of pending) {
    if (id === "repository-activation" && stages.has("submit")) continue;
    if (id === "deployment-lifecycle" && stages.has("deploy") && stages.has("recover")) continue;
    limits.append(commandElement("li", "", name));
  }
  guide.append(commandElement("summary", "", "Set up an application"), list);
  if (deliveryGuide) guide.append(deliveryGuide);
  if (limits.childElementCount) guide.append(commandElement("h3", "", "Unavailable through standard onboarding"), limits);
  item.append(guide);
  return item;
}

async function loadDeveloperReference() {
  const revision = ++developerRevision;
  const routeHash = location.hash;
  const current = () => !workspaceClosed && revision === developerRevision && routeHash === location.hash && !developerPage.hidden;
  developerOperations.replaceChildren();
  developerRetry.hidden = true;
  developerStatus.textContent = "Loading API reference…";
  try {
    const result = await requestJson("/api/cloud/v1/developer/capabilities", "GET");
    if (!current()) return;
    if (result?.schema !== "paige.cloud.developer-capabilities.v1" || result.authentication !== "cloud-account-session" ||
      !Array.isArray(result.operations) || !result.operations.every(operation => operation &&
        [operation.name, operation.method, operation.path, operation.access].every(value => typeof value === "string"))) {
      throw new Error("Invalid API reference");
    }
    developerStatus.textContent = result.operations.length ? "" : "No endpoints are available in this environment.";
    const guide = renderDeveloperOnboarding(result.onboarding);
    if (guide) developerOperations.append(guide);
    if (accessWorkbench && result.operations.length) {
      developerOperations.append(renderDeveloperCatalog(result));
      return;
    }
    developerOperations.append(...result.operations.map(({ name, method, path, access }) => {
      const item = document.createElement("li");
      const label = document.createElement("strong");
      const route = document.createElement("code");
      const detail = document.createElement("p");
      label.textContent = name;
      route.textContent = `${method} ${path}`;
      detail.textContent = access;
      item.append(label, route, detail);
      return item;
    }));
  } catch (error) {
    if (!current()) return;
    if (error.status === 401 && !workspaceClosed) {
      clearWorkspace();
      location.replace("/sign-in");
      return;
    }
    developerStatus.textContent = "API reference is unavailable. Try again.";
    developerRetry.hidden = false;
  }
}

async function loadWorkspaceAccess() {
  if (!accessWorkbench) return;
  accessWorkbench.replaceChildren();
  const organization = activeOrganization();
  if (workspace.dataset.missionView !== "organization" || !organization) return;
  const route = missionRouteRevision;
  const revision = ++accessWorkbenchRevision;
  const current = () => !workspaceClosed && revision === accessWorkbenchRevision && route === missionRouteRevision &&
    workspace.dataset.missionView === "organization" && activeOrganization()?.id === organization.id;
  const heading = commandElement("h2", "", "Workspace access");
  const status = commandElement("p", "", "Reading your company access…");
  status.setAttribute("role", "status");
  const grid = commandElement("div", "access-workbench-grid");
  const matrix = commandElement("section", "access-workbench-panel");
  const inspector = commandElement("section", "access-workbench-panel");
  accessWorkbench.append(heading, status, grid);
  try {
    const path = `/organizations/${encodeURIComponent(organization.id)}/projects`;
    const companies = await readRegistryList(path);
    if (!current()) return;
    matrix.append(commandElement("h3", "", "Your company access"));
    const inspectorHeading = commandElement("h3", "", "Access inspector");
    inspectorHeading.tabIndex = -1;
    inspector.append(inspectorHeading);
    const companyName = commandElement("p");
    const companyRole = commandElement("strong");
    const selection = commandElement("div");
    selection.setAttribute("aria-live", "polite");
    selection.append(companyName, companyRole);
    inspector.append(selection, commandElement("p", "", "Member lists, invitations and role changes are unavailable in this workspace."));
    if (companies.length) {
      const table = commandElement("table", "access-workbench-table");
      table.setAttribute("aria-label", "Your company access");
      const head = table.createTHead().insertRow();
      for (const label of ["Company workspace", "Effective access"]) {
        const cell = commandElement("th", "", label);
        cell.scope = "col";
        head.append(cell);
      }
      const rows = table.createTBody();
      const buttons = [];
      const select = company => {
        companyName.textContent = company.name;
        companyRole.textContent = company.role;
        for (const [entry, button] of buttons) button.setAttribute("aria-pressed", String(entry === company));
      };
      for (const company of companies) {
        const row = rows.insertRow();
        const button = commandElement("button", "plain-button", company.name);
        button.type = "button";
        button.addEventListener("click", () => {
          select(company);
          if (compactMission.matches) inspectorHeading.focus();
        });
        buttons.push([company, button]);
        row.insertCell().append(button);
        row.insertCell().textContent = company.role;
      }
      select(companies[0]);
      matrix.append(table);
    } else {
      companyName.textContent = organization.name;
      companyRole.textContent = organization.role;
      matrix.append(commandElement("p", "", "You have no registered company access in this organization."));
    }
    status.textContent = "";
    grid.append(matrix, inspector);
  } catch (error) {
    if (!current()) return;
    if (error.status === 401) {
      clearWorkspace();
      location.replace("/sign-in");
      return;
    }
    if (error.status === 403 || error.status === 404) {
      status.textContent = "Company access is unavailable in this organization.";
      return;
    }
    status.textContent = "Company access could not be read.";
    const retry = commandElement("button", "plain-button", "Retry company access");
    retry.type = "button";
    retry.addEventListener("click", async () => {
      const loading = loadWorkspaceAccess();
      const status = accessWorkbench.querySelector("[role=status]");
      if (status) {
        status.tabIndex = -1;
        status.focus();
      }
      await loading;
    });
    accessWorkbench.append(retry);
  }
}

developerRetry?.addEventListener("click", () => {
  developerStatus.tabIndex = -1;
  developerStatus.focus();
  void loadDeveloperReference();
});

function setMissionMenu(open, enabled = true) {
  if (!compactMission) return;
  const compact = enabled && compactMission.matches;
  missionMenu.hidden = !compact;
  missionMenu.setAttribute("aria-expanded", String(compact && open));
  missionNavigation.hidden = !enabled || (compact && !open);
}

function positionObservedAttention(prioritize) {
  if (!atlasReady) return;
  const overview = find("[data-mission-overview]");
  const bottom = commandReady ? commandActivity : missionAtlas;
  if (prioritize && overview.nextElementSibling !== missionAtlas) missionAtlas.before(overview);
  if (!prioritize && bottom.nextElementSibling !== overview) bottom.after(overview);
}

function clearObservedAttention(scope) {
  if (!missionObservation || (scope && scope !== attentionScope)) return;
  missionObservation.hidden = true;
  for (const field of missionObservation.querySelectorAll("strong, p:not(:has(time)), time")) field.replaceChildren();
  missionObservation.querySelector("time").removeAttribute("datetime");
  attentionScope = undefined;
  positionObservedAttention(false);
}

function reportObservedAttention(scope, result) {
  if (!missionObservation || result.state !== "unavailable") return;
  const observedAt = new Date(result.observedAt);
  if (!Number.isFinite(observedAt.getTime())) return;
  const detail = {
    backend_access_denied: "The workload reported that its configuration read was denied.",
    backend_record_invalid: "The workload reported that its configuration record failed validation."
  };
  const title = missionObservation.querySelector("[data-mission-observation-title]");
  const summary = missionObservation.querySelector("[data-mission-observation-summary]");
  const time = missionObservation.querySelector("[data-mission-observation-time]");
  title.textContent = scope.label;
  summary.textContent = Object.hasOwn(detail, result.incident?.reason)
    ? detail[result.incident.reason] : "The workload reported that it could not verify its configuration read.";
  time.dateTime = observedAt.toISOString();
  time.textContent = "Observed " + observedAt.toLocaleString();
  missionObservationLink.hidden = !scope.canReadReleases;
  attentionScope = scope;
  missionObservation.hidden = false;
  positionObservedAttention(true);
}

missionObservationLink?.addEventListener("click", event => {
  if (!attentionScope?.canReadReleases) {
    event.preventDefault();
    return;
  }
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  pendingReleaseEvidence = attentionScope;
});

function mountDnsWorkbench(panel, message, organization, project) {
  const heading = panel.querySelector("h2");
  const guidance = "Choose an application environment, then check its public DNS.";
  heading.textContent = "Connect a hostname";
  message.textContent = organization ? guidance : "Select an organization to set up a hostname.";
  if (!organization) return;
  const route = readCompanyRoute(location.hash);
  const requestedTarget = route?.section === "domains" && route.organization === organization.id && route.project === project?.id
    ? route.registeredTarget : null;

  const body = commandElement("div", "service-workbench dns-workbench");
  const scope = commandElement("div", "dns-scope");
  scope.setAttribute("role", "group");
  scope.setAttribute("aria-label", "Application environment");
  const results = commandElement("div", "dns-results");
  const status = commandElement("p", "dns-status");
  status.setAttribute("role", "status");
  body.append(scope);
  message.after(body);
  const root = `/organizations/${encodeURIComponent(organization.id)}/projects`;

  function input(label, control) {
    const wrapper = commandElement("label", "dns-label");
    wrapper.append(commandElement("span", "", label), control);
    return wrapper;
  }

  const projectInput = document.createElement("select");
  const appInput = document.createElement("select");
  const envInput = document.createElement("select");
  for (const control of [projectInput, appInput, envInput]) control.required = true;
  scope.append(input("Project", projectInput), input("Application", appInput), input("Environment", envInput));
  const setup = commandElement("section", "dns-setup");
  setup.hidden = true;
  const setupHeading = commandElement("h3", "", "Public DNS");
  const domainProvider = commandElement("form", "dns-provider-form");
  const hostname = document.createElement("input");
  hostname.required = true;
  hostname.maxLength = 254;
  hostname.inputMode = "url";
  hostname.autocapitalize = "none";
  hostname.spellcheck = false;
  hostname.placeholder = "www.example.com";
  const providerCheck = commandElement("button", "plain-button", "Check DNS");
  providerCheck.type = "submit";
  const providerStatus = commandElement("p", "dns-status");
  providerStatus.setAttribute("role", "status");
  const providerDetails = commandElement("div", "dns-provider-details");
  providerStatus.id = "public-dns-status";
  hostname.setAttribute("aria-describedby", providerStatus.id);
  domainProvider.append(input("Custom hostname", hostname), providerCheck, providerStatus, providerDetails);
  const tls = commandElement("div", "dns-https-next");
  const tlsStatus = commandElement("p", "dns-status");
  tlsStatus.setAttribute("role", "status");
  const tlsDetails = commandElement("div", "dns-tls-details");
  const checkHttps = commandElement("button", "mission-link", "Check HTTPS");
  checkHttps.type = "button";
  const deploymentLink = commandElement("a", "mission-link", "View deployments");
  tls.append(commandElement("h3", "", "HTTPS and routing"), tlsStatus, tlsDetails, checkHttps, deploymentLink);
  setup.append(setupHeading, domainProvider, tls);
  const records = commandElement("section", "dns-managed-records");
  records.hidden = true;
  records.append(commandElement("h3", "", "Connected DNS records"), status, results);
  scope.after(setup, records);

  function options(control, label, items = [], preferred) {
    control.replaceChildren(new Option(label, ""), ...items.map(item => new Option(item.name, item.id)));
    control.disabled = !items.length;
    if (items.some(item => item.id === preferred)) control.value = preferred;
  }

  options(projectInput, "Select a project");
  options(appInput, "Select an application");
  options(envInput, "Select an environment");
  let applications = [];
  let revision = 0;
  let providerRevision = 0;
  let currentProviderTarget = "";

  function clearProvider() {
    providerRevision++;
    providerCheck.disabled = false;
    providerStatus.textContent = "";
    providerDetails.replaceChildren();
  }

  async function lookupProvider() {
    if (!currentProviderTarget || !hostname.value || providerCheck.disabled) return;
    const expected = ++providerRevision;
    const requested = hostname.value;
    const target = currentProviderTarget;
    const current = () => body.isConnected && expected === providerRevision && target === currentProviderTarget;
    providerDetails.replaceChildren();
    providerStatus.textContent = "Checking name servers…";
    providerCheck.disabled = true;
    try {
      const result = await requestJson(target + "/dns-provider", "POST", { hostname: requested });
      if (!current()) return;
      const selected = result?.scope;
      if (selected?.organization !== organization.id || selected.project !== projectInput.value ||
          selected.application !== appInput.value || selected.environment !== envInput.value ||
          typeof result.zone !== "string" || !Array.isArray(result.nameservers) || !result.nameservers.length ||
          result.nameservers.length > 16 || !result.nameservers.every(name => typeof name === "string" && /^[a-z0-9.-]{1,253}$/.test(name))) {
        throw new Error("Unconfirmed DNS provider");
      }
      const namecheap = { basic: "BasicDNS", free: "FreeDNS", premium: "PremiumDNS", hosting: "hosting DNS" };
      const profile = result.provider === "namecheap" && Object.hasOwn(namecheap, result.profile) ? namecheap[result.profile] : null;
      providerStatus.textContent = profile ? `Namecheap ${profile} detected for ${result.zone}.`
        : `DNS provider for ${result.zone} could not be identified.`;
      const routing = result.routing;
      const record = routing?.state === "cname" && typeof routing.target === "string" && /^[a-z0-9.-]{1,253}$/.test(routing.target)
        ? `Public DNS points to ${routing.target}.`
        : routing?.state === "address" ? "Public address records were found."
          : routing?.state === "missing" ? "No public routing record was found." : "";
      if (record) providerDetails.append(commandElement("p", "dns-routing-observation", record));
      const names = commandElement("ul", "dns-provider-nameservers");
      names.setAttribute("aria-label", "Detected name servers");
      for (const server of result.nameservers) names.append(commandElement("li", "", server));
      providerDetails.append(names);
      if (profile) {
        providerDetails.append(commandElement("p", "", result.profile === "hosting"
          ? "Namecheap hosting DNS uses the cPanel Zone Editor."
          : "Namecheap manages this zone in Advanced DNS."));
      }
    } catch (error) {
      if (current()) {
        providerStatus.textContent = {
          invalid_domain_hostname: "Enter a hostname such as www.example.com.",
          not_found: "Public DNS checks are unavailable for this environment."
        }[error.code] ?? "DNS provider could not be verified. Try checking again.";
      }
    } finally {
      if (current()) providerCheck.disabled = false;
    }
  }

  hostname.addEventListener("input", clearProvider);
  hostname.addEventListener("change", () => void lookupProvider());
  domainProvider.addEventListener("submit", event => {
    event.preventDefault();
    void lookupProvider();
  });

  function report(error) {
    const messages = {
      dns_scope_unavailable: "No verified DNS zone is connected to this environment.",
      not_found: "Connected DNS record management is unavailable for this environment.",
      dns_read_only: "You don’t have permission to change records for this environment.",
      invalid_dns_record: "Check the record name, value and TTL.",
      dns_record_changed: "The record changed. Refresh the records before starting a new edit.",
      dns_change_pending: "A previous change to this record is awaiting readback.",
      dns_change_unconfirmed: "The provider did not confirm the change. Refresh to inspect the record. Changes to this record are blocked until it is reconciled.",
      dns_read_unavailable: "DNS records are temporarily unavailable.",
    };
    status.textContent = messages[error?.code] ?? "DNS records are unavailable in this environment.";
  }

  function renderRecords(result, url, isCurrent) {
    const titles = commandElement("div", "dns-zone-heading");
    titles.append(commandElement("strong", "", result.zone));
    const refresh = commandElement("button", "mission-link", "Refresh records");
    refresh.type = "button";
    refresh.addEventListener("click", loadRecords);
    titles.append(refresh);
    results.append(titles);
    if (result.mode === "external") {
      results.append(commandElement("p", "", "Manage these records at your current DNS provider."));
      return;
    }
    if (Array.isArray(result.nameservers) && result.nameservers.length === 4 &&
        result.nameservers.every(server => typeof server === "string" && /^[a-z0-9.-]{1,253}$/.test(server))) {
      const details = commandElement("details", "registry-editor dns-nameservers");
      const list = document.createElement("ul");
      for (const server of result.nameservers) {
        const item = document.createElement("li");
        item.append(commandElement("code", "", server));
        list.append(item);
      }
      details.append(commandElement("summary", "", "Assigned name servers"),
        commandElement("p", "", "Check delegation at your DNS provider against these values."), list);
      results.append(details);
    }
    if (!Array.isArray(result.records)) throw new Error("Invalid DNS inventory");

    const table = commandElement("table", "dns-table");
    const tableHead = document.createElement("thead").insertRow();
    for (const label of ["Name", "Type", "Value", "TTL", "Actions"]) {
      const th = commandElement("th", "", label);
      th.scope = "col";
      tableHead.append(th);
    }
    const rows = document.createElement("tbody");
    table.prepend(tableHead.parentElement);
    table.append(rows);
    const tableRegion = commandElement("div", "dns-table-region");
    tableRegion.append(table);
    results.append(tableRegion);
    if (!result.records.length) results.append(commandElement("p", "", "No DNS records yet."));

    let submitting = false;
    let needsRefresh = false;
    const form = document.createElement("form");
    form.className = "dns-form";
    const name = document.createElement("input");
    name.required = true;
    name.placeholder = "www";
    const type = document.createElement("select");
    type.append(...["A", "AAAA", "CNAME", "TXT"].map(value => new Option(value, value)));
    const values = document.createElement("textarea");
    values.required = true;
    values.rows = 2;
    values.placeholder = "One value per line";
    const ttl = document.createElement("input");
    ttl.type = "number";
    ttl.required = true;
    ttl.min = "60";
    ttl.max = "86400";
    ttl.value = "300";
    const save = commandElement("button", "mission-link", "Add record");
    save.type = "submit";
    const cancel = commandElement("button", "mission-link", "Cancel edit");
    cancel.type = "button";
    cancel.hidden = true;
    let editing;

    function clearEdit() {
      editing = undefined;
      form.reset();
      name.disabled = false;
      type.disabled = false;
      ttl.value = "300";
      save.textContent = "Add record";
      cancel.hidden = true;
    }

    async function submit(change) {
      if (submitting || needsRefresh || !isCurrent()) return;
      submitting = true;
      save.disabled = true;
      status.textContent = "Submitting DNS change…";
      try {
        const receipt = await requestJson(url, "POST", change);
        if (!isCurrent()) return;
        if (receipt?.state !== "pending" || typeof receipt.changeId !== "string") throw new Error("Unknown DNS change state");
        needsRefresh = true;
        status.textContent = "Change submitted. Refresh to reload the records.";
        clearEdit();
      } catch (error) {
        if (isCurrent()) {
          needsRefresh = error?.status !== 400;
          report(error);
        }
      } finally {
        submitting = false;
        if (isCurrent()) save.disabled = needsRefresh;
      }
    }

    form.addEventListener("submit", event => {
      event.preventDefault();
      void submit({ action: editing ? "edit" : "add", name: name.value, type: type.value,
        ...(editing && { expectedVersion: editing.version }), ttl: Number(ttl.value),
        values: values.value.split(/\r?\n/).filter(value => value.length) });
    });
    cancel.addEventListener("click", clearEdit);
    for (const record of result.records) {
      const row = rows.insertRow();
      for (const text of [record.name, record.type, record.values.join("\n"), String(record.ttl ?? "—")]) {
        row.append(commandElement("td", "", text));
      }
      const actions = row.insertCell();
      if (result.canWrite !== true || record.canEdit !== true) {
        actions.textContent = "Read only";
        continue;
      }
      const edit = commandElement("button", "mission-link", "Edit");
      const remove = commandElement("button", "mission-link", "Remove");
      edit.type = remove.type = "button";
      edit.addEventListener("click", () => {
        if (submitting || needsRefresh || !isCurrent()) return;
        editing = record;
        name.value = record.name;
        type.value = record.type;
        values.value = record.values.join("\n");
        ttl.value = String(record.ttl);
        name.disabled = type.disabled = true;
        save.textContent = "Save changes";
        cancel.hidden = false;
        values.focus();
      });
      remove.addEventListener("click", () => {
        if (!submitting && !needsRefresh && isCurrent() && window.confirm(`Remove the ${record.type} record set for ${record.name}?`)) {
          void submit({ action: "remove", name: record.name, type: record.type, expectedVersion: record.version });
        }
      });
      actions.append(edit, remove);
    }
    if (result.canWrite === true) {
      form.append(input("Record name", name), input("Type", type), input("Values", values), input("TTL (seconds)", ttl), save, cancel);
      results.append(form);
    }
  }

  async function loadHttpsStatus(target, current) {
    if (checkHttps.disabled || envInput.value !== "production" || !target) return;
    checkHttps.disabled = true;
    tlsDetails.replaceChildren();
    tlsStatus.textContent = "Checking certificate and routing…";
    try {
      const result = await requestJson(target + "/https-status", "GET");
      if (!current()) return;
      const selected = result?.scope;
      const hostname = result?.hostname;
      if (selected?.organization !== organization.id || selected.project !== projectInput.value ||
          selected.application !== appInput.value || selected.environment !== envInput.value ||
          typeof hostname !== "string" || !/^[a-z0-9.-]{1,253}$/.test(hostname)) {
        throw new Error("Unconfirmed HTTPS scope");
      }
      tlsStatus.textContent = hostname;
      const state = result.certificate?.state;
      const description = state === "issued" ? "Certificate issued" : state === "pending"
        ? "Waiting for DNS validation" : "Certificate status unavailable";
      tlsDetails.append(commandElement("p", "", description));
      const record = result.certificate?.validationRecord;
      if (state === "pending" && record?.type === "CNAME" && typeof record.name === "string" &&
          record.name.endsWith("." + hostname) && typeof record.value === "string" &&
          /^[a-z0-9_.-]{1,253}$/.test(record.name) && /^[a-z0-9_.-]{1,253}$/.test(record.value)) {
        const values = commandElement("dl", "dns-tls-record");
        values.append(commandElement("dt", "", "Type"), commandElement("dd", "", "CNAME"),
          commandElement("dt", "", "Name"), commandElement("dd", "", record.name),
          commandElement("dt", "", "Value"), commandElement("dd", "", record.value));
        tlsDetails.append(commandElement("p", "", "Add this validation record at your DNS provider."), values);
      }
      const routing = result.routing;
      if (routing?.state === "configured" && typeof routing.target === "string" && /^[a-z0-9]+\.cloudfront\.net$/.test(routing.target)) {
        const messages = {
          matched: "Public DNS points to this edge.",
          different_target: "The public CNAME points to a different target.",
          missing: "No public routing record was found.",
          address: "Public address records exist. Check your DNS provider to confirm where they route.",
          unknown: "Public DNS could not be verified. Check again."
        };
        if (Object.hasOwn(messages, routing.publicDns)) {
          tlsDetails.append(commandElement("p", "", messages[routing.publicDns]));
        }
        const values = commandElement("dl", "dns-tls-record");
        values.append(commandElement("dt", "", "Hostname"), commandElement("dd", "", hostname),
          commandElement("dt", "", "Edge target"), commandElement("dd", "", routing.target));
        tlsDetails.append(values);
      } else {
        tlsDetails.append(commandElement("p", "", routing?.state === "disabled"
          ? "The production edge is disabled." : "A routing target is pending."));
      }
    } catch (error) {
      if (current()) tlsStatus.textContent = error?.status === 404
        ? "HTTPS setup is unavailable for this environment." : "Certificate and routing status could not be verified.";
    } finally {
      if (current()) {
        checkHttps.disabled = false;
        checkHttps.textContent = "Check again";
      }
    }
  }

  checkHttps.addEventListener("click", () => {
    const expected = revision;
    void loadHttpsStatus(currentProviderTarget, () => body.isConnected && expected === revision);
  });

  async function loadRecords() {
    const expected = ++revision;
    results.replaceChildren();
    status.textContent = "";
    tlsDetails.replaceChildren();
    tlsStatus.textContent = "";
    const target = projectInput.value && appInput.value && envInput.value
      ? `/api/cloud/v1${root}/${encodeURIComponent(projectInput.value)}/applications/${encodeURIComponent(appInput.value)}/environments/${encodeURIComponent(envInput.value)}` : "";
    setup.hidden = records.hidden = !target;
    checkHttps.hidden = envInput.value !== "production";
    checkHttps.disabled = false;
    checkHttps.textContent = "Check HTTPS";
    if (target !== currentProviderTarget) {
      currentProviderTarget = target;
      hostname.value = "";
      clearProvider();
    }
    if (!target) return;
    const deployment = scopeNavigationHref("deployments", { organization: organization.id, project: projectInput.value });
    deploymentLink.href = `${deployment}?${new URLSearchParams({ application: appInput.value, environment: envInput.value })}`;
    tlsStatus.textContent = checkHttps.hidden
      ? "Select a production environment to check HTTPS."
      : "Check the certificate and routing for this environment.";
    const url = target + "/dns-records";
    const current = () => body.isConnected && expected === revision;
    status.textContent = "Loading DNS records…";
    try {
      const result = await requestJson(url, "GET");
      if (!current()) return;
      status.textContent = "";
      renderRecords(result, url, current);
    } catch (error) {
      if (current()) report(error);
    }
  }

  async function selectProject(target) {
    options(appInput, "Select an application");
    options(envInput, "Select an environment");
    void loadRecords();
    const expected = revision;
    if (!projectInput.value) return;
    try {
      const selected = await readRegistryList(`${root}/${encodeURIComponent(projectInput.value)}/applications`);
      if (!body.isConnected || expected !== revision) return;
      applications = selected;
      const registered = target && target.size === 2 && applications.find(app =>
        app.id === target.get("application") && app.environments.includes(target.get("environment")));
      const preferred = target ? registered?.id : applications.length === 1 ? applications[0].id : undefined;
      options(appInput, "Select an application", applications, preferred);
      if (appInput.value) selectApplication(registered ? target.get("environment") : undefined);
      else if (target) message.textContent = "That application or environment is unavailable in this company.";
    } catch (error) {
      if (body.isConnected && expected === revision) report(error);
    }
  }

  function selectApplication(preferred) {
    message.textContent = guidance;
    const environments = applications.find(app => app.id === appInput.value)?.environments ?? [];
    options(envInput, "Select an environment", environments.map(id => ({ id, name: id })),
      preferred ?? (environments.length === 1 ? environments[0] : undefined));
    void loadRecords();
  }

  projectInput.addEventListener("change", () => { message.textContent = guidance; void selectProject(); });
  appInput.addEventListener("change", () => selectApplication());
  envInput.addEventListener("change", loadRecords);
  void readRegistryList(root).then(projects => {
    if (!body.isConnected) return;
    const visible = project ? projects.filter(item => item.id === project.id) : projects;
    options(projectInput, "Select a project", visible, visible.length === 1 ? visible[0].id : undefined);
    if (project && visible.length) projectInput.disabled = true;
    if (projectInput.value) void selectProject(requestedTarget);
  }).catch(error => { if (body.isConnected) report(error); });
}

function showServiceView(route, organization, project, selection) {
  const panel = find("[data-mission-capability]");
  const message = find("[data-mission-capability-state]");
  const family = commercialReady && commercialFamilies.get(route);
  const unavailable = unavailablePages.get(route);
  panel.hidden = !unavailable && !family;
  const companySecurity = serviceWorkbenchReady && route === "security" && project;
  message.textContent = companySecurity ? "" : unavailable ?? "";
  if (!serviceWorkbenchReady) return;
  const heading = panel.querySelector("h2");
  const description = panel.querySelector(".service-workbench");
  description?.remove();
  if (family) return showCommercialFamily(panel, heading, message, family, organization, project, selection);
  if (route === "domains") return mountDnsWorkbench(panel, message, organization, project);
  const design = Object.hasOwn(serviceWorkbenches, route) ? serviceWorkbenches[route] : undefined;
  heading.textContent = companySecurity ? "Environment permissions" : design?.title ?? "Availability";
  if (!design) return;

  const body = commandElement("div", "service-workbench");
  if (organization) {
    const scope = commandElement("dl", "service-scope");
    scope.append(commandElement("dt", "", project ? "Company workspace" : "Organization"),
      commandElement("dd", "", project?.name ?? organization.name),
      commandElement("dt", "", "Your access"), commandElement("dd", "", project?.role ?? organization.role));
    if (companySecurity && selection?.environment) {
      scope.append(commandElement("dt", "", "Environment"),
        commandElement("dd", "", `${selection.application.name} / ${selection.environment}`));
    }
    body.append(scope);
  }
  const grid = commandElement("div", "access-workbench-grid");
  for (const [title, detail] of [design.evidence, design.controls]) {
    const section = commandElement("section", "access-workbench-panel");
    section.append(commandElement("h3", "", title), commandElement("p", "", detail));
    grid.append(section);
  }
  if (companySecurity && project.role === "owner") {
    const grants = commandElement("section", "access-workbench-panel agent-grants");
    grants.append(commandElement("h3", "", "Engineering Agent access"));
    if (selection?.environment) {
      const scope = { organization: organization.id, project: project.id,
        application: selection.application.id, environment: selection.environment };
      addRenewableAgentControls(grants, scope);
      addEngineeringGrantControls(grants, scope);
    } else {
      const environments = commandElement("a", "mission-link", "Choose a registered environment");
      environments.href = projectWorkspaceHash(organization.id, project.id, "environments");
      grants.append(environments);
    }
    grid.prepend(grants);
  }
  const [destination, text] = companySecurity ? ["organization", "Open organization access"] : design.destination;
  const link = commandElement("a", "mission-link service-next", text);
  const companyRoute = companySectionForRoute(destination);
  link.href = project && companyRoute
    ? scopeNavigationHref(destination, { organization: organization.id, project: project.id, section: route })
    : `#${destination}`;
  grid.lastElementChild.append(link);
  body.append(grid);
  message.after(body);
}

function renderMissionRoute(moveFocus = false) {
  if (!missionViewsReady || workspaceClosed) return;
  if (pendingCommercialRestore && pendingCommercialRestore !== location.hash) pendingCommercialRestore = undefined;
  resetDashboardInspector();
  const requested = location.hash.slice(1);
  const targetProject = projectWorkspaceRoute();
  const leavingProject = workspace.dataset.missionView === "project";
  const view = targetProject ? "project" : Object.hasOwn(missionViews, requested) ? requested : "overview";
  const routeRevision = ++missionRouteRevision;
  const releaseTarget = pendingReleaseEvidence;
  const atlasTarget = legacyAtlasNavigation;
  pendingReleaseEvidence = undefined;
  legacyAtlasNavigation = undefined;
  const [label, description] = targetProject ? [projectWorkspaceHeading(targetProject.section), ""] : missionViews[view];
  workspace.dataset.missionView = view;
  observabilityTarget = undefined;
  if (dashboard) dashboard.summary.hidden = !dashboard.summary.childElementCount || (view !== "overview" && targetProject?.section !== "overview");
  if (catalogReady) {
    workspace.dataset.companyView = targetProject?.section ?? "";
    companyDirectory.hidden = view !== "overview" || !find("[data-company-directory-list]").children.length;
    showServiceView(view, activeOrganization());
  }
  if (!targetProject && !leavingProject) dashboard?.presence.sync();
  if (commandReady) commandActivity.hidden = targetProject ? !["overview", "observability"].includes(targetProject.section) : !["overview", "observability"].includes(view);
  if (view !== "overview") resetAtlasInspector("Select a project to see its applications and environments.");
  else drawAtlasLinks();
  missionHeading.textContent = label;
  document.title = `${label} · PAIGE Cloud`;
  const intro = find("[data-mission-description]");
  intro.textContent = description;
  intro.hidden = !description;
  find("#projects-heading").textContent = targetProject
    ? (["overview", "preview-setup"].includes(targetProject.section) ? "Applications" : companySectionLabel(targetProject.section))
    : view === "overview" ? "Projects" : registryWorkbenchReady && view === "projects" ? "Company registry" : "Project scope";
  if (projectBack) projectBack.hidden = !targetProject;
  const accountLink = find("[data-mission-account]");
  if (accountLink) accountLink.href = "/account";
  for (const link of document.querySelectorAll("[data-mission-route]")) {
    const route = link.dataset.missionRoute;
    const section = catalogReady && companySectionForRoute(route);
    if (section) link.href = scopeNavigationHref(route, targetProject);
    const current = targetProject ? (catalogReady
      ? section === (targetProject.section === "preview-setup" ? "applications" : targetProject.section) : route === "projects") : route === view;
    if (current) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  showCommercialNavigation(view, targetProject);
  if (developerReady) {
    developerPage.hidden = view !== "developer";
    setDeveloperScope(null);
    if (view === "developer") void loadDeveloperReference();
    else {
      developerRevision++;
      developerOperations.replaceChildren();
    }
  }
  if (accessWorkbench) {
    if (view === "organization") void loadWorkspaceAccess();
    else accessWorkbench.replaceChildren();
  }
  if (moveFocus) {
    setMissionMenu(false);
    if ((registryWorkbenchReady && (["projects", "environments"].includes(view) ||
        ["applications", "environments"].includes(targetProject?.section))) ||
        (configurationWorkbenchReady && (view === "configuration" || targetProject?.section === "configuration")) ||
        (accessWorkbenchReady && ["organization", "developer"].includes(targetProject?.section ?? view)) ||
        (deliveryWorkbenchReady && ["repositories", "deployments"].includes(targetProject?.section ?? view)) ||
        (serviceWorkbenchReady && (unavailablePages.has(targetProject?.section ?? view) ||
          ["infrastructure", "observability"].includes(targetProject?.section ?? view)))) {
      missionHeading.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    } else {
      missionHeading.focus();
    }
  }
  if (targetProject || leavingProject) {
    if (targetProject && organizations.some(organization => organization.id === targetProject.organization)) {
      organizationControl.value = targetProject.organization;
    }
    void loadProjects(undefined, "", undefined, undefined, targetProject);
    return;
  }
  if (view === "deployments" && releaseTarget?.organization === organizationControl.value) {
    void loadProjects(releaseTarget.project, "", { ...releaseTarget, routeRevision });
  }
  if (view === "projects" && atlasTarget?.organization === organizationControl.value) {
    void loadProjects(atlasTarget.project, "", undefined, { ...atlasTarget, routeRevision });
  }
}

function isReleaseNavigationCurrent(target) {
  return target.routeRevision === missionRouteRevision && location.hash === "#deployments" &&
    target.organization === organizationControl.value;
}

function clearWorkspace() {
  if (!workspace) return;
  workspaceClosed = true;
  pendingDeliveryByScope.clear();
  deliveryRecoveryAccount = null;
  if (dashboard) {
    if (dashboard.switcher.open) dashboard.switcher.close();
    dashboard.presence.resetSession();
    dashboard.summary.replaceChildren();
    resetDashboardInspector();
  }
  pendingReleaseEvidence = undefined;
  legacyAtlasNavigation = undefined;
  previousProjectTrigger = undefined;
  resetProjectSetup();
  if (privatePreviewPanel) privatePreviewPanel.hidden = true;
  clearObservedAttention();
  paintAtlas();
  renderCompanyDirectory();
  showCompanyDashboard();
  if (catalogReady) {
    for (const button of document.querySelectorAll("[data-mission-command]")) button.hidden = true;
    if (commandDialog.open) commandDialog.close();
  }
  clearCommandActivity();
  showWorkspaceChoices();
  if (commandReady) commandScope.hidden = true;
  showEnvironmentChoices();
  setMissionMenu(false, false);
  projectRevision++;
  developerRevision++;
  projectList?.replaceChildren();
  developerOperations?.replaceChildren();
  accessWorkbench?.replaceChildren();
  if (serviceWorkbenchReady) showServiceView();
  organizationControl?.replaceChildren();
  const scope = find("[data-mission-scope]");
  if (scope) {
    scope.hidden = true;
    scope.textContent = "";
  }
  const projectLink = find("[data-project-link]");
  if (projectLink) projectLink.hidden = true;
  find("[data-account-content]").hidden = true;
}

if (workspace) {
  window.addEventListener("hashchange", () => {
    for (const review of workspace.querySelectorAll("[data-registration-review]")) {
      review.parentElement.querySelector("form").hidden = false;
      review.remove();
    }
    renderMissionRoute(true);
  });
  missionMenu?.addEventListener("click", () => setMissionMenu(missionNavigation.hidden));
  missionNavigation?.addEventListener("click", event => {
    const link = event.target.closest("[data-mission-route]");
    if (compactMission?.matches && link?.getAttribute("aria-current") === "page") {
      setMissionMenu(false);
      missionHeading.focus();
    }
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && compactMission?.matches && !missionNavigation.hidden &&
        (missionNavigation.contains(document.activeElement) || document.activeElement === missionMenu)) {
      setMissionMenu(false);
      missionMenu.focus();
    }
  });
  compactMission?.addEventListener("change", () => {
    if (workspaceClosed || find("[data-account-content]").hidden) return;
    if (dashboard) setDashboardMapView(compactMission.matches ? "list" : "atlas");
    const focusWouldBeHidden = compactMission.matches && missionNavigation.contains(document.activeElement);
    setMissionMenu(false);
    if (focusWouldBeHidden) missionMenu.focus();
  });
  const refreshWorkspace = () => {
    clearWorkspace();
    location.reload();
  };
  sessionUpdates?.addEventListener("message", event => {
    if (event.data === "changed" && !workspaceClosed) refreshWorkspace();
  });
  window.addEventListener("pageshow", event => {
    if (event.persisted) refreshWorkspace();
  });
}

async function readRegistryList(path) {
  const result = await requestJson(`/api/cloud/v1${path}`, "GET");
  if (!Array.isArray(result)) throw new Error("Invalid registry response");
  return result;
}

function hasPrivatePreview(app) {
  return app.kind === "application" && app.environments.includes("preview") &&
    app.privatePreview?.environment === "preview" &&
    app.privatePreview.blueprint === "hosted-private-preview-v1" &&
    Number.isFinite(Date.parse(app.privatePreview.registeredAt));
}

function openPrivatePreviewSetup(organization, project, registryPath, revision) {
  const panel = privatePreviewPanel;
  const findPreview = name => panel.querySelector(`[data-preview-${name}]`);
  const form = findPreview("form");
  const review = findPreview("review");
  const result = findPreview("result");
  const status = findPreview("status");
  const confirm = findPreview("confirm");
  const edit = findPreview("edit");
  const retry = findPreview("retry");
  const loadRetry = findPreview("load-retry");
  const progress = panel.querySelector("aside");
  const heading = panel.querySelector("h2");
  const route = location.hash;
  const path = `${registryPath}/${encodeURIComponent(project.id)}/applications`;
  const companyHome = projectWorkspaceHash(organization.id, project.id);
  const current = () => !workspaceClosed && revision === projectRevision && route === location.hash &&
    organization.id === organizationControl.value;
  let reviewed;

  function show(stage, moveFocus = true) {
    form.hidden = stage !== "form";
    review.hidden = stage !== "review";
    result.hidden = stage !== "result";
    progress.hidden = !["form", "review", "result"].includes(stage);
    findPreview("step").textContent = stage === "result" ? "Application registered" : "First application";
    heading.textContent = stage === "result" ? "Private Preview" : "Set up an application";
    if (moveFocus) (stage === "review" ? review.querySelector("h3") : stage === "result" ? result.querySelector("h3") : heading).focus();
  }

  function scope(section, app) {
    section.querySelector("[data-preview-organization]").textContent = organization.name;
    section.querySelector("[data-preview-project]").textContent = `${project.name} · ${project.id}`;
    section.querySelector("[data-preview-app]").textContent = `${app.name} · ${app.id}`;
  }

  function readError(error) {
    if (!current()) return;
    if (error?.status === 401) {
      clearWorkspace();
      location.replace("/sign-in");
      return;
    }
    if (error?.status === 403 || error?.status === 404) {
      findPreview("company").textContent = "";
      show("unavailable");
      status.textContent = "This setup is unavailable in your current scope.";
      return;
    }
    status.textContent = "The registry could not be checked. Try again.";
    if (form.hidden && review.hidden && result.hidden) loadRetry.hidden = false;
  }

  async function showResult(app) {
    scope(result, app);
    const registered = new Date(app.privatePreview.registeredAt);
    const time = findPreview("registered");
    time.dateTime = registered.toISOString();
    time.textContent = registered.toLocaleString();
    const source = findPreview("source");
    source.textContent = "Checking repository binding…";
    findPreview("deployment").textContent = app.releaseInventoryEnvironment === "preview"
      ? "Release evidence available" : "No deployment recorded";
    findPreview("runtime").textContent = app.inspectionEnvironment === "preview"
      ? "Workload inspection available" : "Not provisioned by setup";
    const openCompany = findPreview("open-company");
    openCompany.href = companyHome;
    const targetQuery = "?" + new URLSearchParams({ application: app.id, environment: "preview" });
    if (topologyReady) {
      let deployments = openCompany.parentElement.querySelector("[data-preview-deployments]");
      if (!deployments) {
        deployments = document.createElement("a");
        deployments.className = "mission-link";
        deployments.dataset.previewDeployments = "";
        deployments.textContent = "View deployments";
        openCompany.after(deployments);
      }
      deployments.href = projectWorkspaceHash(organization.id, project.id, "deployments") + targetQuery;
    }
    const next = findPreview("next");
    next.hidden = true;
    const repositoryReview = document.createElement("a");
    repositoryReview.className = "mission-link";
    repositoryReview.href = projectWorkspaceHash(organization.id, project.id, "repositories") + targetQuery;
    repositoryReview.textContent = "Review repository connection";
    next.replaceChildren(repositoryReview);
    status.textContent = "";
    show("result");
    try {
      const { binding } = await requestJson(`/api/cloud/v1${path}/${encodeURIComponent(app.id)}/environments/preview/repository-binding`, "GET");
      if (!current()) return;
      source.textContent = binding ? `${binding.repository} · ${binding.ref}` : "Not connected";
      next.hidden = Boolean(binding);
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) {
        readError(error);
        return;
      }
      source.textContent = "Binding could not be verified";
      if (![403, 404].includes(error.status)) return;
      try {
        const records = await readRegistryList(path);
        if (current() && !records.some(item => item.id === app.id && hasPrivatePreview(item))) readError(error);
      } catch (scopeError) {
        readError(scopeError);
      }
    }
  }

  async function checkRegistry(expected) {
    const records = await readRegistryList(path);
    if (!current()) return false;
    const app = records.find(item => hasPrivatePreview(item) && (!expected ||
      (item.id === expected.id && item.name === expected.name && item.sourceRepository == null)));
    if (app) {
      await showResult(app);
      return true;
    }
    if (!expected && records.length) {
      show("existing");
      status.textContent = "This company already has an application. Open its dashboard to review the registry.";
      return true;
    }
    return false;
  }

  form.reset();
  if (project.id === "paige-agent-ai") form.elements.name.value = "Solo";
  findPreview("company").textContent = `Owning company · ${project.name}`;
  panel.hidden = false;
  form.onsubmit = event => {
    event.preventDefault();
    if (!current() || form.hidden) return;
    const name = form.elements.name.value.trim();
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const environment = form.elements.environment.value;
    const blueprint = form.elements.blueprint.value;
    if (!id || name.length > 48) {
      status.textContent = "Enter a name of up to 48 characters containing a letter A–Z or a number.";
      form.elements.name.focus();
    } else if (environment !== "preview") {
      status.textContent = "Production is restricted. Choose Preview.";
      form.elements.environment.focus();
    } else if (blueprint !== "hosted-private-preview-v1") {
      status.textContent = "Internal service requires network and cost review. Choose Hosted private preview.";
      form.querySelector("[name=blueprint]:checked")?.focus();
    } else {
      reviewed = { id, name, kind: "application", environment, blueprint };
      scope(review, reviewed);
      status.textContent = "";
      retry.hidden = true;
      show("review");
    }
  };
  edit.onclick = () => {
    reviewed = undefined;
    status.textContent = "";
    show("form", false);
    form.elements.name.focus();
  };
  async function verifyRegistration(write) {
    if (!current() || !reviewed || confirm.disabled) return;
    const expected = reviewed;
    confirm.disabled = edit.disabled = retry.disabled = true;
    status.textContent = write ? "Registering application…" : "Checking the saved application…";
    try {
      if (write) {
        try {
          await requestJson(`/api/cloud/v1${path}`, "POST", expected);
        } catch (error) {
          if (error.status === 409) {
            if (current()) status.textContent = error.code === "registry_limit"
              ? "This workspace has reached its registration limit."
              : "That application ID has different details. Edit the name or open the existing record.";
            return;
          }
          if (error.status >= 400 && error.status < 500) throw error;
        }
      }
      if (!current()) return;
      status.textContent = "Checking the saved application…";
      const verified = await checkRegistry(expected);
      if (current() && !verified) {
        retry.hidden = false;
        status.textContent = "Registration could not be verified. Check the registry again or retry with the same details.";
      }
    } catch (error) {
      readError(error);
      if (current() && !review.hidden) retry.hidden = false;
    } finally {
      if (current()) {
        confirm.disabled = edit.disabled = retry.disabled = false;
        if (!review.hidden && document.activeElement === document.body) (retry.hidden ? confirm : retry).focus();
      }
    }
  }
  confirm.disabled = edit.disabled = retry.disabled = false;
  confirm.onclick = () => void verifyRegistration(true);
  retry.onclick = () => void verifyRegistration(false);
  function loadRegistry() {
    if (!current()) return;
    loadRetry.hidden = true;
    show("loading");
    status.textContent = "Checking the application registry…";
    void checkRegistry().then(found => {
      if (!current() || found) return;
      status.textContent = "";
      show("form");
    }).catch(readError);
  }
  loadRetry.onclick = loadRegistry;
  loadRegistry();
}

function activeOrganization() {
  return organizations.find(organization => organization.id === organizationControl?.value);
}

function resetEditor(editor, name = "") {
  if (!editor) return;
  editor.open = false;
  const form = editor.querySelector("form");
  editor.querySelector("[data-registration-review]")?.remove();
  form.hidden = false;
  form.reset();
  if (form.elements.name) form.elements.name.value = name;
  form.querySelector("[role='alert']").hidden = true;
}

function showApplicationRegistrationReview(editor, form, scope, values, save) {
  const route = location.hash;
  const routeRevision = missionRouteRevision;
  const review = document.createElement("section");
  review.dataset.registrationReview = "";
  review.className = "registry-registration-review";
  review.innerHTML = `
    <h3 tabindex="-1">Review registration</h3>
    <dl class="registry-registration-scope">
      <div><dt>Organization</dt><dd data-review-organization></dd></div>
      <div><dt>Company</dt><dd data-review-company></dd></div>
      <div><dt>Application</dt><dd data-review-application></dd></div>
      <div><dt>Environment</dt><dd data-review-environment></dd></div>
    </dl>
    <dl class="registry-registration-effects">
      <div><dt>Change</dt><dd>Register application and environment metadata</dd></div>
      <div><dt>Type</dt><dd data-review-kind></dd></div>
      <div><dt>Source repository</dt><dd data-review-source></dd></div>
      <div><dt>Infrastructure spend</dt><dd>$0 for registration</dd></div>
    </dl>
    <p>Source connection and runtime setup follow registration.</p>
    <div class="registry-actions">
      <button class="button button-dark" type="button" data-confirm-registration>Register application</button>
      <button class="plain-button" type="button" data-edit-registration>Edit application</button>
    </div>
    <p role="alert" hidden></p>`;
  review.querySelector("[data-review-organization]").textContent = scope.organization;
  review.querySelector("[data-review-company]").textContent = scope.company;
  review.querySelector("[data-review-application]").textContent = `${values.name} · ${values.id}`;
  review.querySelector("[data-review-environment]").textContent = values.environment;
  review.querySelector("[data-review-kind]").textContent = values.kind === "service" ? "Service" : "Application";
  review.querySelector("[data-review-source]").textContent = values.sourceRepository || "Unassigned";
  const confirm = review.querySelector("[data-confirm-registration]");
  const edit = review.querySelector("[data-edit-registration]");
  const closeReview = () => {
    review.remove();
    form.hidden = false;
  };
  edit.addEventListener("click", () => {
    closeReview();
    form.elements.name.focus();
  });
  confirm.addEventListener("click", () => {
    if (!editor.open || !review.isConnected || confirm.disabled || !scope.current() ||
        route !== location.hash || routeRevision !== missionRouteRevision) return;
    void save(values, confirm, edit, review.querySelector("[role='alert']"));
  });
  form.hidden = true;
  editor.append(review);
  review.querySelector("h3").focus();
}

function wireEditor(editor, operation, reviewScope) {
  const form = editor.querySelector("form");
  const detailsLabel = editor.querySelector("summary");
  const alert = form.querySelector("[role='alert']");
  const button = form.querySelector("button[type='submit']");
  const cancel = form.querySelector("[data-registry-cancel]");
  const labels = {
    registration_conflict: "That ID already has different details. Choose a different ID or review the existing record.",
    registry_limit: "This workspace has reached its registration limit."
  };

  cancel.addEventListener("click", () => {
    resetEditor(editor, form.elements.name?.defaultValue);
    detailsLabel.focus();
  });
  async function save(values, submit, exit, message) {
    const revision = projectRevision;
    const route = missionRouteRevision;
    const current = () => !workspaceClosed && revision === projectRevision && editor.isConnected;
    const visible = () => current() && (!reviewScope || route === missionRouteRevision);
    const buttonLabel = submit.textContent;
    submit.textContent = "Saving…";
    submit.disabled = exit.disabled = true;
    if (reviewScope) button.disabled = true;
    message.hidden = true;
    try {
      await operation(values, current, reviewScope ? visible : undefined);
    } catch (error) {
      if (!visible()) return;
      if (error.status === 401) {
        clearWorkspace();
        location.replace("/sign-in");
        return;
      }
      const denied = error.status === 403 || error.status === 404;
      const review = editor.querySelector("[data-registration-review]");
      const errorTarget = denied && review ? alert : message;
      if (denied && review) {
        review.remove();
        form.hidden = false;
      }
      errorTarget.textContent = labels[error.code] ?? (denied
        ? "You no longer have permission to save here. Reload to check your access."
        : error.status === 400 || error.status === 409
          ? error.message
          : "The save could not be confirmed. Try again with the same details or reload to check.");
      editor.open = true;
      errorTarget.hidden = false;
      if (denied && review) {
        errorTarget.tabIndex = -1;
        errorTarget.focus();
      }
    } finally {
      submit.textContent = buttonLabel;
      submit.disabled = exit.disabled = false;
      if (reviewScope) button.disabled = false;
    }
  }
  if (reviewScope) editor.addEventListener("toggle", () => {
    if (editor.open || !form.hidden) return;
    const review = editor.querySelector("[data-registration-review]");
    if (review?.querySelector("[data-confirm-registration]").disabled) return;
    review?.remove();
    form.hidden = false;
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (button.disabled || !editor.open || form.hidden) return;
    const values = Object.fromEntries(new FormData(form));
    for (const key of Object.keys(values)) values[key] = values[key].trim();
    if (reviewScope) {
      showApplicationRegistrationReview(editor, form, reviewScope, values, save);
      return;
    }
    void save(values, button, cancel, alert);
  });
}

if (projectEditor) wireEditor(projectEditor, async (values, current) => {
  const organization = activeOrganization();
  const path = `/organizations/${encodeURIComponent(organization.id)}/projects`;
  const project = await requestJson(`/api/cloud/v1${path}`, "POST", values);
  if (current()) await loadProjects(project.id, `Project saved: ${project.name}.`);
});

if (organizationEditor) wireEditor(organizationEditor, async ({ name }, current) => {
  const organization = activeOrganization();
  const result = await request(`/organizations/${encodeURIComponent(organization.id)}`, "PATCH", {
    expectedName: organization.name, name
  });
  if (!current()) return;
  renderOrganizations(organizations.map(item => item.id === result.id ? result : item), result.id);
  organizationEditor.querySelector("summary").focus();
  status.textContent = "Organization name saved.";
});

function workloadInspection(app, applicationsPath, revision, settings, attention) {
  const container = document.createElement("div");
  const trigger = document.createElement("button");
  const observation = document.createElement("p");
  const incident = document.createElement("p");
  const path = `${applicationsPath}/${encodeURIComponent(app.id)}/environments/${encodeURIComponent(app.inspectionEnvironment)}/inspection`;
  container.className = "workload-inspection";
  container.dataset.missionFeature = "observation";
  trigger.className = "plain-button";
  trigger.type = "button";
  trigger.textContent = `Check ${app.inspectionEnvironment} health`;
  observation.setAttribute("role", "status");
  incident.setAttribute("role", "status");
  container.append(trigger, observation, incident);
  settings?.connectInspection(denied => {
    trigger.hidden = denied;
    observation.textContent = denied ? "This workload is no longer available to inspect." : "";
    incident.textContent = "";
    if (denied) clearObservedAttention(attention);
    if (denied) clearCommandActivity(attention);
    else if (commandReady) {
      mapDeniedInspections.delete(environmentKey(attention.application, attention.environment));
      refreshEnvironmentEvidence(attention.application, attention.environment);
    }
  });

  trigger.addEventListener("click", async () => {
    const generation = settings?.inspectionGeneration();
    const isCurrent = () => revision === projectRevision && container.isConnected
      && (!settings || settings.acceptsInspection(generation));
    if (!isCurrent() || trigger.disabled) return;
    clearObservedAttention(attention);
    settings?.report(null, "Checking the running workload…");
    trigger.setAttribute("aria-disabled", "true");
    trigger.disabled = true;
    observation.textContent = "Checking the running workload…";
    incident.textContent = "";
    try {
      const result = await requestJson(`/api/cloud/v1${path}`, "POST");
      if (!isCurrent()) return;
      settings?.report(result);
      reportObservedAttention(attention, result);
      recordWorkloadCheck(attention, result);
      const time = document.createElement("time");
      time.dateTime = result.observedAt;
      time.textContent = new Intl.DateTimeFormat(undefined, {
        month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
        second: "2-digit", timeZoneName: "short"
      }).format(new Date(result.observedAt));
      const status = document.createElement("strong");
      status.textContent = result.state === "healthy" ? "Healthy" : "Needs attention";
      observation.replaceChildren(status, ` · Version ${result.release.version} · ${result.release.commit.slice(0, 8)} · `, time);
      if (result.consumedConfiguration) {
        observation.append(` · Observed configuration revision ${result.consumedConfiguration.revision}`);
      }
      if (result.incident?.reason === "backend_access_denied") {
        const plan = result.incident.plan;
        incident.textContent = plan?.operation === "restore_verified_alias" && plan.status === "review_required"
          ? `AWS denied the configuration read. Proposed recovery: restore verified version ${plan.target.version} (${plan.target.commit.slice(0, 8)}) through a reviewed deployment. Check health after recovery.`
          : "AWS denied the configuration read. Verify the workload’s data binding before changing it.";
      } else if (result.incident?.reason === "backend_record_invalid") {
        incident.textContent = "The configuration record failed validation. Review the release and its data binding.";
      } else if (result.incident) {
        incident.textContent = "The workload could not verify its configuration read. Review the runtime evidence.";
      }
    } catch (error) {
      if (!isCurrent()) return;
      if (error.status === 401) {
        clearWorkspace();
        location.replace("/sign-in");
      } else if (error.status === 404 || error.status === 403) {
        clearCommandActivity(attention);
        if (error.status === 404) settings?.invalidateScope();
        settings?.report(null, "Inspection is unavailable in your current scope.");
        observation.textContent = "This workload is no longer available to inspect.";
        trigger.hidden = true;
      } else if (error.status === 429) {
        settings?.report(null, "Inspection limit reached. No new observation was recorded.");
        observation.textContent = "Inspection limit reached. Try again in 30 seconds. Daily capacity resets at 00:00 UTC.";
      } else {
        settings?.report(null, "Consumption could not be verified.");
        observation.textContent = "Health could not be verified. Try again in 30 seconds.";
      }
    } finally {
      trigger.disabled = false;
      trigger.removeAttribute("aria-disabled");
    }
  });
  return container;
}

function workloadReleaseInventory(app, applicationsPath, projectGeneration, settings) {
  const panel = document.createElement("section");
  const trigger = document.createElement("button");
  const status = document.createElement("p");
  const versions = document.createElement("ol");
  const environment = app.releaseInventoryEnvironment;
  const path = `/api/cloud/v1${applicationsPath}/${encodeURIComponent(app.id)}/environments/${encodeURIComponent(environment)}/published-releases`;

  panel.dataset.missionFeature = "release-inventory";
  panel.className = "release-inventory";
  panel.setAttribute("aria-label", `Published versions for ${app.name} · ${environment}`);
  trigger.className = "plain-button";
  trigger.type = "button";
  trigger.textContent = "Check published versions";
  status.setAttribute("role", "status");
  versions.className = "published-versions";
  versions.setAttribute("role", "list");
  panel.append(trigger, status, versions);

  settings?.connectInspection(denied => {
    trigger.hidden = denied;
    versions.replaceChildren();
    status.textContent = denied ? "Published versions are unavailable in your current scope." : "";
  });

  trigger.addEventListener("click", async () => {
    const route = location.hash;
    const routeRevision = missionRouteRevision;
    const generation = settings?.inspectionGeneration();
    const scopeCurrent = () => !workspaceClosed && projectGeneration === projectRevision && panel.isConnected &&
      (!settings || settings.acceptsInspection(generation));
    const isCurrent = () => scopeCurrent() && route === location.hash && routeRevision === missionRouteRevision;
    if (!isCurrent() || trigger.disabled) return;
    trigger.disabled = true;
    versions.replaceChildren();
    status.textContent = "Checking published versions…";
    try {
      const inventory = await requestJson(path, "POST");
      if (!isCurrent()) return;
      const checkedAt = new Date(inventory.observedAt).toLocaleString();
      const aliasTarget = inventory.liveAliasVersion
        ? `Live alias pointed to version ${inventory.liveAliasVersion} at ${checkedAt}.`
        : `The live alias target could not be matched to this page at ${checkedAt}.`;
      status.textContent = inventory.completeness === "partial" ? `${aliasTarget} Showing part of the inventory.` : aliasTarget;
      for (const entry of inventory.versions) {
        const row = document.createElement("li");
        const version = document.createElement("strong");
        const pin = document.createElement("span");
        const modified = document.createElement("time");
        const checksum = document.createElement("code");
        version.textContent = `Version ${entry.version}${entry.version === inventory.liveAliasVersion ? " · Live alias target" : ""}`;
        pin.textContent = entry.pinnedRevision === null ? "No configuration pin" : `Pinned revision ${entry.pinnedRevision}`;
        modified.dateTime = entry.lastModified;
        modified.textContent = `Modified ${new Date(entry.lastModified).toLocaleString()}`;
        checksum.textContent = `SHA-256 ${entry.codeSha256}`;
        row.append(version, pin, modified, checksum);
        versions.append(row);
      }
    } catch (error) {
      if (!isCurrent()) return;
      if (error.status === 401) {
        clearWorkspace();
        location.replace("/sign-in");
      } else if (error.status === 404 || error.status === 403) {
        versions.replaceChildren();
        if (error.status === 404) settings?.invalidateScope();
        trigger.hidden = true;
        status.textContent = "Published versions are unavailable in your current scope.";
      } else {
        versions.replaceChildren();
        status.textContent = error.status === 429
          ? "Wait 30 seconds before checking this environment again."
          : "Published versions could not be verified. Try again.";
      }
    } finally {
      trigger.disabled = false;
      if (scopeCurrent() && !isCurrent()) status.textContent = "";
    }
  });
  return panel;
}

function environmentConfiguration(app, environment, applicationsPath, projectGeneration, canWrite, onComparison) {
  const details = document.createElement("details");
  const title = document.createElement("summary");
  const evidence = document.createElement("p");
  const runtime = document.createElement("p");
  const path = `/api/cloud/v1${applicationsPath}/${encodeURIComponent(app.id)}/environments/${encodeURIComponent(environment)}/configuration`;
  const bound = app.inspectionEnvironment === environment;
  const editor = canWrite && missionViewsReady
    ? find("#workload-configuration-editor")?.content.firstElementChild.cloneNode(true)
    : null;
  const submit = editor && editor.querySelector("button[type='submit']");
  const errorMessage = editor && editor.querySelector("[role='alert']");
  let saved = null;
  let observed = null;
  let runtimeMessage = bound ? "Run the environment health check to verify consumption." : "No inspection is bound to this environment.";
  let generation = 0;
  let inspectionGeneration = 0;
  let inspectionDenied = false;
  const inspectionListeners = new Set();

  title.textContent = `Configuration · ${environment}`;
  evidence.setAttribute("role", "status");
  runtime.setAttribute("role", "status");
  details.append(title, evidence, runtime);
  if (editor) details.append(editor);

  const scopeCurrent = () => projectGeneration === projectRevision && details.isConnected;
  const scopeRequestCurrent = request => scopeCurrent() && request === generation;
  const isCurrent = request => scopeRequestCurrent(request) && details.open;
  function renderRuntime() {
    const consumed = observed?.consumedConfiguration;
    onComparison?.(saved, observed);
    if (!consumed) {
      runtime.textContent = runtimeMessage;
      return;
    }
    const observationTime = new Date(observed.observedAt).toLocaleString();
    let comparison = "";
    if (saved) {
      comparison = consumed.revision === saved.revision
        ? " Matches the saved revision."
        : " Differs from the saved revision.";
    }
    runtime.textContent = `Consumed revision ${consumed.revision} at ${observationTime}.${comparison}`;
  }

  function report(result, message) {
    if (!scopeCurrent()) return;
    observed = result;
    runtimeMessage = message ?? (result?.state === "healthy"
      ? "The running release reported no consumed configuration revision."
      : "This inspection could not verify a consumed revision.");
    renderRuntime();
  }

  function denyScope() {
    saved = null;
    if (editor) {
      editor.elements.logLevel.value = "";
      editor.elements.requestTimeoutMs.value = "";
      editor.hidden = true;
    }
    recordMapSaved(null);
    inspectionDenied = true;
    inspectionGeneration++;
    for (const update of inspectionListeners) update(true);
    report(null, "No configuration evidence is available in your current scope.");
  }

  function recordMapSaved(result) {
    if (!commandReady || workspace.dataset.missionView !== "project" || mapProject?.revision !== projectGeneration) return;
    const key = environmentKey(app.id, environment);
    if (result?.configuration) mapSavedConfigurations.set(key, result.revision);
    else mapSavedConfigurations.delete(key);
    refreshEnvironmentEvidence(app.id, environment);
  }

  function showSaved(result) {
    if (inspectionDenied) {
      inspectionDenied = false;
      for (const update of inspectionListeners) update(false);
    }
    if (editor) {
      editor.elements.logLevel.value = result.configuration?.logLevel ?? "";
      editor.elements.requestTimeoutMs.value = result.configuration?.requestTimeoutMs ?? "";
      editor.hidden = false;
    }
    saved = result;
    recordMapSaved(result);
    evidence.textContent = result.configuration
      ? `Saved revision ${result.revision} · Log level ${result.configuration.logLevel} · Request timeout ${result.configuration.requestTimeoutMs} ms.`
      : "No configuration has been saved for this environment.";
    renderRuntime();
  }

  function signInAgain(error) {
    if (error.status !== 401) return false;
    clearWorkspace();
    location.replace("/sign-in");
    return true;
  }

  details.addEventListener("toggle", async () => {
    saved = null;
    if (editor) {
      editor.hidden = true;
      errorMessage.hidden = true;
    }
    if (!details.open) {
      renderRuntime();
      return;
    }
    const request = ++generation;
    recordMapSaved(null);
    evidence.textContent = "Reading saved configuration…";
    renderRuntime();
    try {
      const result = await requestJson(path, "GET");
      if (isCurrent(request)) showSaved(result);
    } catch (error) {
      if (!scopeRequestCurrent(request) || signInAgain(error)) return;
      const denied = error.status === 404 || error.status === 403;
      if (denied) denyScope();
      if (details.open) {
        evidence.textContent = denied
          ? "Configuration is unavailable in your current scope."
          : "Could not read configuration. Reopen this environment to retry.";
      }
    }
  });

  editor?.addEventListener("submit", async event => {
    event.preventDefault();
    if (!saved || submit.disabled || !scopeCurrent()) return;
    const request = generation;
    const values = {
      expectedRevision: saved.revision,
      logLevel: editor.elements.logLevel.value,
      requestTimeoutMs: editor.elements.requestTimeoutMs.valueAsNumber
    };
    submit.disabled = true;
    editor.elements.logLevel.disabled = editor.elements.requestTimeoutMs.disabled = true;
    errorMessage.hidden = true;
    submit.textContent = "Saving…";
    recordMapSaved(null);
    try {
      const result = await requestJson(path, "PUT", values);
      if (isCurrent(request)) showSaved(result);
    } catch (error) {
      if (!scopeRequestCurrent(request) || signInAgain(error)) return;
      const denied = error.status === 403 || error.status === 404;
      if (denied) denyScope();
      if (!details.open) return;
      if (denied || error.code === "configuration_changed") {
        editor.hidden = true;
        saved = null;
        if (error.code === "configuration_changed") {
          renderRuntime();
          evidence.textContent = "The saved revision changed. Reopen the environment to review it before saving again.";
        } else {
          evidence.textContent = "Configuration is unavailable in your current scope.";
        }
        title.focus();
        return;
      }
      if (error.code === "configuration_rate_limited" || error.code === "configuration_limit") {
        errorMessage.textContent = error.code === "configuration_rate_limited"
          ? "Wait one minute before saving another revision."
          : "This configuration has reached its revision limit.";
        errorMessage.hidden = false;
      } else {
        editor.hidden = true;
        saved = null;
        renderRuntime();
        evidence.textContent = "The save could not be confirmed. Reopen this environment to check the saved revision.";
        title.focus();
      }
    } finally {
      submit.disabled = false;
      editor.elements.logLevel.disabled = editor.elements.requestTimeoutMs.disabled = false;
      submit.textContent = "Save revision";
      if (scopeCurrent() && details.open && !isCurrent(request)) {
        details.open = false;
        title.focus();
      }
    }
  });
  renderRuntime();
  return {
    details, report,
    connectInspection(update) { inspectionListeners.add(update); },
    invalidateScope() {
      generation++;
      saved = null;
      if (editor) editor.hidden = true;
      evidence.textContent = "Configuration is unavailable in your current scope.";
      denyScope();
    },
    inspectionGeneration: () => inspectionGeneration,
    acceptsInspection: request => !inspectionDenied && request === inspectionGeneration
  };
}

function repositoryBindingPanel(app, applicationsPath, projectGeneration) {
  const panel = document.createElement("details");
  const title = document.createElement("summary");
  const status = document.createElement("p");
  const label = document.createElement("label");
  const picker = document.createElement("select");
  panel.className = "environment-settings";
  panel.dataset.missionFeature = catalogReady ? "repository" : "registry";
  title.textContent = "Repository binding";
  status.setAttribute("role", "status");
  label.className = "organization-picker";
  label.append("Environment ", picker);
  for (const environment of app.environments) picker.add(new Option(environment, environment));
  panel.append(title);
  if (catalogReady && app.sourceRepository) {
    const registration = document.createElement("p");
    registration.textContent = `Registered source · ${app.sourceRepository}`;
    panel.append(registration);
  }
  if (app.environments.length > 1) panel.append(label);
  panel.append(status);

  let generation = 0;
  async function read() {
    const request = ++generation;
    const environment = picker.value;
    const scopeCurrent = () => panel.isConnected && projectGeneration === projectRevision;
    const current = () => panel.open && request === generation && scopeCurrent();
    status.textContent = "";
    if (!environment || !current()) return;
    status.textContent = "Checking repository binding…";
    const path = `${applicationsPath}/${encodeURIComponent(app.id)}/environments/${encodeURIComponent(environment)}/repository-binding`;
    try {
      const { binding } = await requestJson(`/api/cloud/v1${path}`, "GET");
      if (!current()) return;
      status.textContent = binding
        ? `${environment} · ${binding.repository} · ${binding.ref} · GitHub ID ${binding.repositoryId}`
        : `${environment} has no recorded source binding.`;
    } catch (error) {
      if (error.status === 401 && scopeCurrent()) {
        clearWorkspace();
        location.replace("/sign-in");
        return;
      }
      if (!current()) return;
      status.textContent = error.status === 404 ? "Repository binding is unavailable in your current scope."
        : "Repository binding could not be checked. Close and reopen to retry.";
    }
  }
  panel.addEventListener("toggle", read);
  picker.addEventListener("change", read);
  return panel;
}

function setupRegisteredTargetPicker(records, application, environment, target, update) {
  const selected = target && target.getAll("application").length === 1 && target.getAll("environment").length === 1
    ? records.find(app => app.id === target.get("application") && app.environments.includes(target.get("environment")))
    : undefined;
  application.add(new Option("Select an application", ""));
  for (const app of records) application.add(new Option(`${app.name} · ${app.id}`, app.id));
  application.disabled = records.length === 0;

  function selectEnvironments(preferred) {
    const app = records.find(entry => entry.id === application.value);
    const environments = app?.environments ?? [];
    environment.replaceChildren(new Option("Select an environment", ""),
      ...environments.map(id => new Option(id, id)));
    environment.disabled = environments.length === 0;
    environment.value = preferred ?? (environments.length === 1 ? environments[0] : "");
  }

  application.addEventListener("change", () => { selectEnvironments(); void update(); });
  environment.addEventListener("change", update);
  application.value = selected?.id ?? (!target && records.length === 1 ? records[0].id : "");
  selectEnvironments(selected?.id ? target.get("environment") : undefined);
  return !target || Boolean(selected);
}

function repositoryReviewItem(records, applicationsPath, scope, revision) {
  const item = document.createElement("li");
  item.className = "repository-review-item";
  if (deliveryWorkbenchReady) item.classList.add("delivery-workbench");
  item.innerHTML = `
    <section class="repository-review" aria-label="Repository review">
      <div class="registered-target-picker">
        <label class="organization-picker">Application <select></select></label>
        <label class="organization-picker">Environment <select></select></label>
      </div>
      <p role="status"></p>
      <p data-repository-requirements hidden>Before connecting, verify a reviewed branch and a repository metadata read grant.</p>
      <dl class="registry-registration-effects" hidden>
        <div><dt>Repository</dt><dd></dd></div>
        <div><dt>GitHub ID</dt><dd></dd></div>
        <div><dt>Recorded ref</dt><dd></dd></div>
        <div><dt>Recorded at</dt><dd><time></time></dd></div>
      </dl>
      ${deliveryWorkbenchReady ? `<div class="delivery-scope-evidence" hidden>
        <section><h3>Permission boundary</h3><p>This readback uses the company, application and environment selected above. Provider permissions require separate verification.</p></section>
        <section><h3>Release history</h3><p>Review releases for this environment before making a source change.</p><a class="mission-link">Open deployments</a></section>
      </div>` : ""}
      <button type="button" class="plain-button" hidden>Retry binding check</button>
    </section>`;
  const [application, environment] = item.querySelectorAll("select");
  const status = item.querySelector("[role='status']");
  const requirements = item.querySelector("[data-repository-requirements]");
  const evidence = item.querySelector("dl");
  const [repository, identifier, ref] = evidence.querySelectorAll("dd");
  const recorded = evidence.querySelector("time");
  const scopeEvidence = item.querySelector(".delivery-scope-evidence");
  const retry = item.querySelector("button");
  const route = location.hash;
  let generation = 0;

  async function read() {
    const request = ++generation;
    const app = records.find(entry => entry.id === application.value);
    const environmentId = environment.value;
    const current = () => !workspaceClosed && item.isConnected && revision === projectRevision &&
      scope.organization === organizationControl.value && route === location.hash && request === generation;
    if (!current()) return;
    requirements.hidden = evidence.hidden = retry.hidden = true;
    if (scopeEvidence) {
      scopeEvidence.hidden = true;
      scopeEvidence.querySelector("a").removeAttribute("href");
    }
    repository.textContent = identifier.textContent = ref.textContent = recorded.textContent = "";
    recorded.removeAttribute("datetime");
    if (!app || !app.environments.includes(environmentId)) {
      status.textContent = !records.length ? "No applications are registered for this company."
        : app && !app.environments.length ? "This application has no registered environments."
        : "Choose an application and environment to check its binding.";
      return;
    }
    status.textContent = "Checking repository binding…";
    const path = `${applicationsPath}/${encodeURIComponent(app.id)}/environments/${encodeURIComponent(environmentId)}/repository-binding`;
    try {
      const { binding } = await requestJson(`/api/cloud/v1${path}`, "GET");
      if (!current()) return;
      if (binding === null) {
        status.textContent = "Not connected";
        requirements.hidden = false;
        return;
      }
      const date = typeof binding?.recordedAt === "string" ? new Date(binding.recordedAt) : null;
      if (!binding?.repository || !binding.repositoryId || !binding.ref || !Number.isFinite(date?.getTime())) {
        throw new Error("Invalid binding evidence");
      }
      repository.textContent = binding.repository;
      identifier.textContent = binding.repositoryId;
      ref.textContent = binding.ref;
      recorded.dateTime = date.toISOString();
      recorded.textContent = date.toLocaleString();
      evidence.hidden = false;
      if (scopeEvidence) {
        const target = new URLSearchParams({ application: app.id, environment: environmentId });
        scopeEvidence.querySelector("a").href = `${projectWorkspaceHash(scope.organization, scope.project, "deployments")}?${target}`;
        scopeEvidence.hidden = false;
      }
      status.textContent = "Recorded binding";
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) {
        clearWorkspace();
        location.replace("/sign-in");
        return;
      }
      const denied = [403, 404].includes(error.status);
      status.textContent = denied ? "Repository binding is unavailable in your current scope." : "Repository binding could not be checked.";
      retry.hidden = denied;
    }
  }

  retry.addEventListener("click", () => { environment.focus(); void read(); });
  if (!setupRegisteredTargetPicker(records, application, environment, scope.registeredTarget, read)) {
    status.textContent = "That application or environment is unavailable in this company.";
  }
  else queueMicrotask(read);
  return item;
}

function computeWorkbenchItem(records, applicationsPath, scope, revision, companyName) {
  const item = document.createElement("li");
  item.className = "compute-workbench";
  if (serviceWorkbenchReady) item.classList.add("live-operations-workbench");
  item.dataset.missionFeature = "observation";
  item.innerHTML = `
    <div class="compute-target">
      <div class="registered-target-picker">
        <label class="organization-picker">Application <select></select></label>
        <label class="organization-picker">Environment <select></select></label>
      </div>
      <button class="plain-button" type="button" data-compute-refresh hidden>Check workload</button>
    </div>
    <p class="compute-status" role="status"></p>
    <div class="compute-content" data-pane="workload" hidden>
      <div class="compute-mobile" role="group" aria-label="Compute panel">
        <button class="plain-button" type="button" data-compute-pane="workload" aria-pressed="true">Workload</button>
        <button class="plain-button" type="button" data-compute-pane="dependencies" aria-pressed="false">Dependencies</button>
        <button class="plain-button" type="button" data-compute-pane="utilization" aria-pressed="false">Utilization</button>
      </div>
      <section class="compute-pane compute-dependencies" aria-label="Dependencies">
        <div class="compute-pane-head">
          <h3>Dependencies</h3>
          <div role="group" aria-label="Dependency view">
            <button class="plain-button" type="button" data-compute-layout="graph">Graph</button>
            <button class="plain-button" type="button" data-compute-layout="list">List</button>
          </div>
        </div>
        <ol class="compute-path" aria-label="Workload dependency path">
          <li><button class="plain-button" type="button" data-compute-node="workload"><strong></strong><span></span></button></li>
          <li><span class="compute-edge">Reads ↓</span><button class="plain-button" type="button" data-compute-node="dependency"><strong>Versioned object</strong><span></span></button></li>
        </ol>
      </section>
      <section class="compute-pane compute-inspector" aria-label="Resource inspector">
        <div class="compute-pane-head">
          <h3></h3>
          <button class="plain-button" type="button" data-compute-chat>Ask PAIGE</button>
        </div>
        <dl class="compute-facts" data-compute-resource></dl>
        <div class="compute-actions">
          <button class="plain-button" type="button" data-compute-receipt>Source receipt</button>
          <button class="plain-button" type="button" data-compute-review>Review a change</button>
        </div>
      </section>
      <section class="compute-pane compute-utilization" aria-label="Utilization">
        <div class="compute-pane-head"><h3>Utilization</h3><button class="plain-button" type="button" data-compute-metrics>Metric receipt</button></div>
        <div class="compute-memory" hidden>
          <label>Reported maximum memory <meter min="0"></meter></label>
          <strong></strong>
        </div>
        <dl class="compute-facts" data-compute-utilization></dl>
      </section>
    </div>
    <dialog class="mission-command-dialog compute-dialog" aria-label="Compute evidence">
      <header><h2></h2><button class="plain-button" type="button" aria-label="Close compute evidence">Close</button></header>
      <div class="compute-dialog-body">
        <label data-compute-options>Change type
          <select><option>Scale</option><option>Rolling restart</option></select>
        </label>
        <dl class="compute-facts"></dl>
      </div>
    </dialog>`;
  const select = selector => item.querySelector(selector);
  const [application, environment] = item.querySelectorAll(".registered-target-picker select");
  const refresh = select("[data-compute-refresh]");
  const status = select("[role='status']");
  if (serviceWorkbenchReady) {
    const readback = commandElement("section", "access-workbench-panel compute-readback");
    readback.append(commandElement("h3", "", "Workload inspection"));
    status.before(readback);
    readback.append(status);
  }
  const content = select(".compute-content");
  const pathList = select(".compute-path");
  const nodes = [...item.querySelectorAll("[data-compute-node]")];
  const layouts = [...item.querySelectorAll("[data-compute-layout]")];
  const panes = [...item.querySelectorAll("[data-compute-pane]")];
  const dialog = select("dialog");
  const changeChoice = select("[data-compute-options] select");
  const close = dialog.querySelector("header button");
  const route = location.hash;
  const deniedTargets = new Set();
  let generation = 0, snapshot, selectedNode, dialogTrigger, dialogKind, expiry;
  const routeCurrent = () => !workspaceClosed && item.isConnected && revision === projectRevision &&
    scope.organization === organizationControl.value && route === location.hash;
  const target = () => ({ organization: scope.organization, project: scope.project,
    application: records.find(entry => entry.id === application.value), environment: environment.value });
  const targetLabel = () => [organizationControl.selectedOptions?.[0]?.textContent, companyName,
    target().application?.name, environment.value].filter(Boolean).join(" / ");
  const targetKey = ({ application: app, environment: id }) => JSON.stringify([app?.id, id]);
  const utc = date => new Date(date).toISOString().replace("T", " ").replace(/\.\d{3}Z$/, " UTC");
  const observedWorkload = () => snapshot.state === "healthy" ? "Check passed" : "Needs attention";
  const dependencyStatus = () => snapshot.state === "healthy" ? "Read verified" :
    snapshot.incident?.reason === "backend_access_denied" ? "Read denied" : "Read unverified";
  const workloadLabel = () => target().application.name;
  const resourceLabel = () => selectedNode === "workload" ? workloadLabel() : "Versioned object";
  const freshnessWindow = 120000;
  const expired = () => Date.now() - Date.parse(snapshot.observedAt) >= freshnessWindow;
  const facts = (element, rows) => renderEvidenceFacts(element, rows, "Unverified");

  function syncPresence(open = false) {
    if (!routeCurrent()) return;
    dashboard?.presence.compute(snapshot ? { ...target(), resource: selectedNode, label: resourceLabel() } : undefined, open);
  }

  function setLayout(layout) {
    pathList.dataset.layout = layout;
    layouts.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.computeLayout === layout)));
  }

  function paintSnapshot() {
    const onWorkload = selectedNode === "workload";
    const stale = expired();
    const invocation = snapshot.compute?.invocation;
    const verifiedMetrics = invocation?.source === "lambda_invocation_report" && Number.isFinite(invocation.durationMs) &&
      Number.isInteger(invocation.memoryLimitMb) && Number.isInteger(invocation.reportedMaxMemoryMb) &&
      invocation.reportedMaxMemoryMb > 0 && invocation.reportedMaxMemoryMb <= invocation.memoryLimitMb;
    status.textContent = `${stale ? "Stale observation" : observedWorkload()} · ${utc(snapshot.observedAt)}`;
    nodes[0].querySelector("strong").textContent = workloadLabel();
    nodes[0].querySelector("span").textContent = stale ? "Observation stale" : observedWorkload();
    nodes[1].querySelector("span").textContent = stale ? "Observation stale" : dependencyStatus();
    nodes[0].dataset.state = stale ? "stale" : snapshot.state;
    nodes[1].dataset.state = stale ? "stale" : snapshot.state;
    nodes.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.computeNode === selectedNode)));
    select(".compute-inspector h3").textContent = resourceLabel();
    facts(select("[data-compute-resource]"), [
      ["Scope", targetLabel()], ["Provider", onWorkload ? "AWS Lambda" : "Amazon S3"],
      [stale ? "Last observation" : "Observation", onWorkload ? observedWorkload() : dependencyStatus()],
      ...(stale ? [["Freshness", "Stale · Check the workload again for current evidence"]] : []),
      ...(onWorkload ? [
        ["Executed version", `v${snapshot.release.version} · ${snapshot.release.commit.slice(0, 8)}`],
        ["Consumed configuration", snapshot.consumedConfiguration ? `r${snapshot.consumedConfiguration.revision}` : "Unverified"],
        ["Capacity", "Serverless. Replica and readiness counts do not apply."]
      ] : [["Source", "Workload’s scoped object check"]])
    ]);
    select("[data-compute-review]").hidden = !onWorkload;
    const metric = select(".compute-memory");
    metric.hidden = !onWorkload || !verifiedMetrics;
    if (!metric.hidden) {
      const meter = metric.querySelector("meter");
      meter.max = invocation.memoryLimitMb;
      meter.value = invocation.reportedMaxMemoryMb;
      metric.querySelector("strong").textContent = `${invocation.reportedMaxMemoryMb} MB / ${invocation.memoryLimitMb} MB allocated`;
    }
    select("[data-compute-metrics]").hidden = !onWorkload;
    facts(select("[data-compute-utilization]"), onWorkload ? [
      ["Duration", verifiedMetrics ? `${invocation.durationMs} ms` : "Unobserved"],
      ["CPU", "Unobserved"], ["Coverage", verifiedMetrics ? "One AWS Lambda invocation report" : "Invocation measurements unavailable"],
      ...(stale ? [["Freshness", "Historical sample"]] : [])
    ] : [["Coverage", "Utilization measurements are unavailable for this dependency"]]);
    content.hidden = false;
  }

  function paintReceipt(kind) {
    const metric = kind === "metric";
    const hasReport = snapshot.compute?.invocation?.source === "lambda_invocation_report";
    facts(dialog.querySelector("dl"), [
      ["Scope", targetLabel()], ["Resource", resourceLabel()], ["Observed at", utc(snapshot.observedAt)],
      ["Freshness", expired() ? "Stale observation" : "Observation within the last two minutes"],
      ["Source", metric ? (hasReport ? "AWS Lambda invocation report" : "No verified invocation report") : "Verified workload response"],
      ...(metric ? [
        ["Measurements", hasReport ? "Allocated memory, reported maximum memory and duration. One invocation report." : "Unavailable"],
        ...(hasReport ? [["Memory coverage", "The reported maximum can include earlier invocations in the same execution environment."]] : []),
        ["CPU and history", "Unobserved"]
      ] : [["Response SHA-256", snapshot.evidence.sha256]])
    ]);
  }

  function showDialog(kind, trigger) {
    if (!snapshot || !routeCurrent()) return;
    dialogTrigger = trigger;
    dialogKind = kind;
    const review = kind === "review";
    select("[data-compute-options]").hidden = !review;
    dialog.querySelector("h2").textContent = review ? "Change review" : kind === "metric" ? "Metric receipt" : "Source receipt";
    if (review) {
      changeChoice.selectedIndex = 0;
      paintReview();
    } else paintReceipt(kind);
    dialog.showModal();
    close.focus();
  }

  function paintReview() {
    const restart = changeChoice.selectedIndex === 1;
    facts(dialog.querySelector("dl"), [
      ["Target", targetLabel()],
      ["Proposed action", restart ? "Rolling restart" : "Replica scaling"],
      ["Decision", "Held · Unsupported for this Lambda workload"],
      ["Current → Proposed", `Version ${snapshot.release.version} → unchanged`],
      ["Dependency", `Versioned object · ${expired() ? "Observation stale" : dependencyStatus()}`],
      ["Quota and estimated cost", "Unverified"],
      ["Verification", "Check the workload again to verify the executed version and dependency read."],
      ["Recovery", "No change has been made. Consult the reviewed deployment recovery path if health degrades."]
    ]);
  }

  function clearObservation() {
    clearTimeout(expiry);
    snapshot = undefined;
    if (dialog.open) dialog.close();
    content.hidden = true;
    for (const list of item.querySelectorAll("dl")) list.replaceChildren();
    for (const label of item.querySelectorAll(".compute-inspector h3, .compute-path button span, .compute-memory strong")) {
      label.textContent = "";
    }
    nodes[0].querySelector("strong").textContent = "";
    const meter = select(".compute-memory meter");
    meter.value = 0;
    meter.max = 1;
    syncPresence();
  }

  function updateTarget() {
    generation++;
    clearObservation();
    const selected = target();
    const app = selected.application;
    const valid = app?.environments.includes(selected.environment);
    const denied = deniedTargets.has(targetKey(selected));
    refresh.hidden = denied || !valid || app.inspectionEnvironment !== selected.environment;
    refresh.disabled = false;
    status.textContent = denied ? "This workload is unavailable in your current scope." : refresh.hidden ? !records.length ? "No applications are registered for this company."
      : valid ? "No workload inspection is bound to this application and environment."
      : "Choose an application and environment to inspect a workload." : "Check the workload to load current evidence.";
  }

  refresh.addEventListener("click", async () => {
    if (!routeCurrent() || refresh.hidden || refresh.disabled) return;
    const request = ++generation;
    const current = () => routeCurrent() && request === generation;
    const selected = target();
    clearObservation();
    refresh.disabled = true;
    status.textContent = "Checking workload and dependency…";
    try {
      const result = await requestJson(`/api/cloud/v1${applicationsPath}/${encodeURIComponent(selected.application.id)}/environments/${encodeURIComponent(selected.environment)}/inspection`, "POST");
      if (!current()) return;
      const { application: app, ...expected } = selected;
      if (result.schema !== "paige.cloud.workload.inspect.v1" ||
          !Object.entries({ ...expected, application: app.id }).every(([key, value]) => result.scope?.[key] === value) ||
          !["healthy", "unavailable"].includes(result.state) || !Number.isFinite(Date.parse(result.observedAt)) ||
          !/^[a-f0-9]{40}$/.test(result.release?.commit ?? "") || !/^[1-9]\d*$/.test(result.release?.version ?? "") ||
          !/^[a-f0-9]{64}$/.test(result.evidence?.sha256 ?? "")) throw new Error("Workload evidence is invalid");
      snapshot = result;
      selectedNode = "workload";
      paintSnapshot();
      syncPresence();
      recordWorkloadCheck({ ...expected, application: app.id, label: `${app.name} · ${selected.environment}` }, result);
      expiry = setTimeout(() => {
        if (!current() || snapshot !== result) return;
        paintSnapshot();
        if (dialog.open) {
          if (dialogKind === "review") paintReview();
          else paintReceipt(dialogKind);
        }
      }, Math.max(0, freshnessWindow - (Date.now() - Date.parse(result.observedAt))));
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) {
        clearWorkspace();
        location.replace("/sign-in");
      } else if ([403, 404].includes(error.status)) {
        deniedTargets.add(targetKey(selected));
        const revoked = { ...selected, application: selected.application.id };
        clearObservedAttention(revoked);
        clearCommandActivity(revoked);
        dashboard?.presence.denyCompute(selected);
        refresh.hidden = true;
        status.textContent = "This workload is unavailable in your current scope.";
      } else {
        status.textContent = error.status === 429 ? "Inspection limit reached. Try again in 30 seconds. Daily capacity resets at 00:00 UTC."
          : "Workload evidence could not be verified. Try again in 30 seconds.";
      }
    } finally {
      if (current()) refresh.disabled = false;
    }
  });

  layouts.forEach(button => button.addEventListener("click", () => setLayout(button.dataset.computeLayout)));
  panes.forEach(button => button.addEventListener("click", () => {
    content.dataset.pane = button.dataset.computePane;
    panes.forEach(choice => choice.setAttribute("aria-pressed", String(choice === button)));
  }));
  nodes.forEach(button => button.addEventListener("click", () => {
    selectedNode = button.dataset.computeNode;
    paintSnapshot();
    syncPresence();
  }));
  select("[data-compute-chat]").addEventListener("click", () => syncPresence(true));
  for (const [selector, kind] of [["[data-compute-review]", "review"], ["[data-compute-receipt]", "resource"], ["[data-compute-metrics]", "metric"]]) {
    select(selector).addEventListener("click", event => showDialog(kind, event.currentTarget));
  }
  changeChoice.addEventListener("change", paintReview);
  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => { if (routeCurrent() && snapshot) dialogTrigger?.focus(); });
  setLayout(matchMedia("(max-width: 760px)").matches ? "list" : "graph");
  if (setupRegisteredTargetPicker(records, application, environment, scope.registeredTarget, updateTarget)) updateTarget();
  else status.textContent = "That application or environment is unavailable in this company.";
  return item;
}

function observabilityWorkbenchItem(records, applicationsPath, scope, revision) {
  const item = commandElement("li", "live-operations-workbench");
  item.innerHTML = `
    <div class="registered-target-picker">
      <label class="organization-picker">Application <select></select></label>
      <label class="organization-picker">Environment <select></select></label>
    </div>
    <div class="access-workbench-grid">
      <section class="access-workbench-panel"><h3>Workload signals</h3><p role="status"></p><div data-live-signal-check></div></section>
      <section class="access-workbench-panel"><h3>Telemetry coverage</h3><p>Time-series metrics, logs and traces are unavailable in this workspace.</p></section>
    </div>`;
  const [application, environment] = item.querySelectorAll("select");
  const status = item.querySelector("[role=status]");
  const checks = item.querySelector("[data-live-signal-check]");
  const update = () => {
    checks.replaceChildren();
    const app = records.find(record => record.id === application.value);
    const target = environment.value;
    observabilityTarget = app?.environments.includes(target)
      ? { project: scope.project, application: app.id, environment: target } : undefined;
    clearObservedAttention();
    if (commandReady) filterCommandActivity();
    if (!app?.environments.includes(target)) {
      status.textContent = records.length ? "Choose a registered application and environment." : "No applications are registered for this company.";
      return;
    }
    if (app.inspectionEnvironment !== target) {
      status.textContent = "No workload inspection is bound to this application and environment.";
      return;
    }
    status.textContent = "";
    checks.append(workloadInspection(app, applicationsPath, revision, null, {
      organization: scope.organization, project: scope.project, application: app.id,
      environment: target, label: `${app.name} · ${target}`,
      canReadReleases: releaseInventoryReady && app.releaseInventoryEnvironment === target
    }));
  };
  if (setupRegisteredTargetPicker(records, application, environment, scope.registeredTarget, update)) update();
  else status.textContent = "That application or environment is unavailable in this company.";
  return item;
}

function deliveryRecoveryRecord() {
  try {
    const stored = JSON.parse(sessionStorage.getItem(deliveryRecoveryStorageKey));
    if (stored?.account === deliveryRecoveryAccount && stored.operations &&
        typeof stored.operations === "object" && !Array.isArray(stored.operations)) return stored.operations;
  } catch {
    // Setup still works with in-memory recovery when tab storage is unavailable.
  }
  return {};
}

function clearDeliveryRecovery() {
  try { sessionStorage.removeItem(deliveryRecoveryStorageKey); } catch { /* Tab storage may be unavailable. */ }
}

function initializeDeliveryRecovery(accountNumber) {
  pendingDeliveryByScope.clear();
  deliveryRecoveryAccount = typeof accountNumber === "string" && /^[1-9][0-9]{11}$/.test(accountNumber)
    ? accountNumber : null;
  try {
    const stored = JSON.parse(sessionStorage.getItem(deliveryRecoveryStorageKey));
    if (stored && stored.account !== deliveryRecoveryAccount) clearDeliveryRecovery();
  } catch { clearDeliveryRecovery(); }
}

function reconcileDeliveryRecovery(scopeKey, pending) {
  if (!deliveryRecoveryAccount) return;
  const stored = deliveryRecoveryRecord()[scopeKey];
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  const connection = stored?.connection;
  if (!pending.connection && connection && typeof connection.operationId === "string" && uuid.test(connection.operationId) &&
      typeof connection.repositoryId === "string" && /^[1-9][0-9]{0,19}$/.test(connection.repositoryId) && typeof connection.ref === "string" &&
      /^refs\/heads\/[A-Za-z0-9][A-Za-z0-9_/-]{0,119}$/.test(connection.ref) && !/\/\/|\/$|\/-/.test(connection.ref)) {
    const { operationId, repositoryId, ref } = connection;
    pending.connection = { action: "connect", operationId, repositoryId, ref };
  }
  const rollback = stored?.rollback;
  if (!pending.rollback && rollback &&
      [rollback.operationId, rollback.expectedOperation, rollback.targetOperationId].every(id => typeof id === "string" && uuid.test(id))) {
    const { operationId, expectedOperation, targetOperationId } = rollback;
    pending.rollback = { action: "rollback", operationId, expectedOperation, targetOperationId };
  }
  const websiteRollback = stored?.websiteRollback;
  if (!pending.websiteRollback && websiteRollback &&
      [websiteRollback.operationId, websiteRollback.expectedReleaseId, websiteRollback.targetReleaseId]
        .every(id => typeof id === "string" && uuid.test(id))) {
    const { operationId, expectedReleaseId, targetReleaseId } = websiteRollback;
    pending.websiteRollback = { operationId, expectedReleaseId, targetReleaseId };
  }
}

function saveDeliveryRecovery(scopeKey, pending) {
  if (!deliveryRecoveryAccount) return;
  const operations = deliveryRecoveryRecord();
  if (pending.connection || pending.rollback || pending.websiteRollback) operations[scopeKey] = pending;
  else delete operations[scopeKey];
  try {
    if (Object.keys(operations).length) {
      sessionStorage.setItem(deliveryRecoveryStorageKey, JSON.stringify({ account: deliveryRecoveryAccount, operations }));
    } else clearDeliveryRecovery();
  } catch { /* In-memory recovery remains available in this page. */ }
}

function deliverySetupPanel(app, applicationsPath, scope, isCurrent) {
  const panel = document.createElement("details");
  panel.className = "environment-settings guided-delivery-setup";
  panel.innerHTML = `
    <summary>Connect a repository</summary>
    <p role="status"></p>
    <p data-delivery-repository hidden></p>
    <button type="button" class="plain-button" data-delivery-authorize hidden>Authorize GitHub</button>
    <label class="organization-picker" data-delivery-ref hidden>Eligible branch <select></select></label>
    <button type="button" class="plain-button" data-delivery-connect hidden>Connect branch</button>
    <label data-delivery-workflow hidden>GitHub workflow <textarea rows="6" readonly></textarea></label>
    <button type="button" class="plain-button" data-delivery-copy hidden>Copy workflow</button>
    <a class="mission-link" data-delivery-pr hidden>Open GitHub review</a>
    <p data-delivery-release hidden></p>
    <a class="mission-link" data-delivery-open hidden>Open private Preview</a>
    <button type="button" class="plain-button" data-delivery-rollback hidden>Review rollback</button>
    <button type="button" class="plain-button" data-delivery-refresh hidden>Refresh status</button>`;
  const status = panel.querySelector("[role=status]");
  const repository = panel.querySelector("[data-delivery-repository]");
  const authorize = panel.querySelector("[data-delivery-authorize]");
  const branch = panel.querySelector("[data-delivery-ref]");
  const refs = branch.querySelector("select");
  const connect = panel.querySelector("[data-delivery-connect]");
  const workflow = panel.querySelector("[data-delivery-workflow]");
  const content = workflow.querySelector("textarea");
  const copy = panel.querySelector("[data-delivery-copy]");
  const pull = panel.querySelector("[data-delivery-pr]");
  const release = panel.querySelector("[data-delivery-release]");
  const open = panel.querySelector("[data-delivery-open]");
  const rollback = panel.querySelector("[data-delivery-rollback]");
  const refresh = panel.querySelector("[data-delivery-refresh]");
  const path = `/api/cloud/v1${applicationsPath}/${encodeURIComponent(app.id)}/environments/preview/delivery/setup`;
  const sameScope = value => value?.organization === scope.organization && value.project === scope.project &&
    value.application === app.id && value.environment === "preview";
  const current = () => panel.open && panel.isConnected && isCurrent();
  const scopeKey = JSON.stringify([scope.organization, scope.project, app.id, "preview"]);
  const pending = pendingDeliveryByScope.get(scopeKey) ?? {};
  pendingDeliveryByScope.set(scopeKey, pending);
  let check = 0;
  let state;
  let rollbackTarget;
  let rollbackConfirmed = false;
  let connectionRetryReady = false;
  const phases = {
    authorization_required: "Authorize the repository in GitHub once to start private Preview setup.",
    choose_ref: "Choose an authorized branch for this Preview.",
    workflow_required: "This connection uses GitHub Actions. Add its workflow to start deployments.",
    awaiting_build: "Waiting for the next eligible revision from GitHub.",
    building: "Building the approved revision.",
    checking: "Cloud is verifying the build and release.",
    serving: "Private Preview is serving the verified release.",
    failed: "Deployment could not finish. Refresh to check the release status.",
  };

  function validLink(value, host, matcher) {
    if (typeof value !== "string") return null;
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.username || url.password ||
          (host && url.hostname !== host) || (matcher && !matcher.test(url.pathname))) return null;
      return url;
    } catch { return null; }
  }

  function render(setup) {
    state = setup;
    const previousConnection = pending.connection;
    if (previousConnection && setup?.connection?.operationId === previousConnection.operationId &&
        setup.connection.repositoryId === previousConnection.repositoryId && setup.connection.ref === previousConnection.ref) {
      delete pending.connection;
      saveDeliveryRecovery(scopeKey, pending);
    }
    connectionRetryReady = false;
    rollbackTarget = null;
    rollbackConfirmed = false;
    for (const control of [repository, authorize, branch, connect, workflow, copy, pull, release, open, rollback]) {
      control.hidden = true;
    }
    for (const anchor of [open, pull]) anchor.removeAttribute("href");
    status.textContent = setup ? phases[setup.phase] : "Repository setup is unavailable for this Preview.";
    refresh.hidden = false;
    if (!setup) {
      content.value = "";
      return;
    }
    if (typeof setup.repository?.name === "string") {
      repository.textContent = setup.repository.name;
      repository.hidden = false;
    }
    authorize.hidden = !setup.actions?.authorize;
    const branches = Array.isArray(setup.eligibleRefs) ? setup.eligibleRefs.filter(
      ref => typeof ref === "string" && /^refs\/heads\/[A-Za-z0-9][A-Za-z0-9_/-]{0,119}$/.test(ref) && !/\/\/|\/$|\/-/.test(ref)) : [];
    refs.replaceChildren(...branches.map(ref => new Option(ref.slice("refs/heads/".length), ref)));
    branch.hidden = connect.hidden = !setup.actions?.connect || !branches.length ||
      !/^[1-9][0-9]{0,19}$/.test(setup.repository?.id ?? "");
    refs.disabled = Boolean(pending.connection);
    if (pending.connection) {
      authorize.hidden = true;
      connectionRetryReady = setup.phase === "choose_ref" && !connect.hidden && setup.repository.id === pending.connection.repositoryId &&
        branches.includes(pending.connection.ref);
      branch.hidden = connect.hidden = !connectionRetryReady;
      if (connectionRetryReady) refs.value = pending.connection.ref;
    }
    connect.disabled = performing;
    connect.textContent = pending.connection ? "Retry branch connection" : "Connect branch";
    if (setup.phase === "workflow_required" && typeof setup.workflow?.yaml === "string" && setup.workflow.yaml.length <= 16_384) {
      content.value = setup.workflow.yaml;
      workflow.hidden = copy.hidden = false;
      const review = validLink(setup.workflow.reviewUrl, "github.com", /^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/[1-9][0-9]*$/);
      if (review) {
        pull.href = review.href;
        pull.hidden = false;
      }
    } else {
      content.value = "";
    }
    const serving = setup.serving;
    const url = validLink(serving?.url);
    if (setup.phase === "serving" && /^[a-f0-9]{40}$/.test(serving?.commit ?? "")) {
      if (pending.rollback && serving.operationId === pending.rollback.operationId) {
        delete pending.rollback;
        saveDeliveryRecovery(scopeKey, pending);
      }
      release.textContent = `Deployed commit · ${serving.commit}`;
      release.hidden = false;
      if (url) {
        open.href = url.href;
        open.hidden = false;
      }
      const previous = setup.rollback;
      if (setup.actions?.rollback && previous &&
          /^[a-f0-9]{40}$/.test(previous.commit ?? "") && typeof previous.operationId === "string" &&
          typeof serving.operationId === "string") {
        const target = { commit: previous.commit, targetOperationId: previous.operationId, expectedOperation: serving.operationId };
        if (pending.rollback && (pending.rollback.expectedOperation !== target.expectedOperation ||
            pending.rollback.targetOperationId !== target.targetOperationId)) {
          status.textContent = "The earlier rollback is unconfirmed. Refresh before selecting another release.";
          return;
        }
        rollbackTarget = target;
        rollback.textContent = "Review rollback";
        rollback.hidden = false;
      }
    }
    if (pending.connection) status.textContent = connectionRetryReady
      ? "The branch connection is unconfirmed. Retry the same branch or refresh status."
      : "The branch connection is unconfirmed. Refresh to check for its recorded result.";
  }

  async function read() {
    if (!current()) return;
    const attempt = ++check;
    render(null);
    status.textContent = "Checking repository and deployment…";
    try {
      const setup = await requestJson(path, "GET");
      if (!current() || check !== attempt) return;
      if (!sameScope(setup?.scope) || setup.contract !== "paige.cloud.delivery.setup.v1" ||
          !Object.hasOwn(phases, setup.phase)) throw new Error("Invalid scoped delivery setup");
      reconcileDeliveryRecovery(scopeKey, pending);
      render(setup);
    } catch (error) {
      if (!current() || check !== attempt) return;
      if (error.status === 401) {
        clearWorkspace();
        location.replace("/sign-in");
        return;
      }
      render(null);
      if (![403, 404].includes(error.status)) status.textContent = "Deployment status could not be verified. Refresh to retry.";
    }
  }

  let performing = false;
  async function submit(intent) {
    if (!current() || performing) return;
    performing = true;
    const attempt = ++check;
    for (const button of [authorize, connect, rollback, refresh]) button.disabled = true;
    try {
      const result = await requestJson(path, "POST", intent);
      if (!current() || check !== attempt) return;
      if (intent.action === "authorize") {
        const url = validLink(result.authorizationUrl, "github.com", /^(?:\/apps\/[A-Za-z0-9_-]+\/installations\/new|\/login\/oauth\/authorize)$/);
        if (!sameScope(result.scope) || !url) throw new Error("Invalid GitHub authorization");
        location.assign(url.href);
        return;
      }
      await read();
    } catch (error) {
      if (!current() || check !== attempt) return;
      if (error.status === 401) {
        clearWorkspace();
        location.replace("/sign-in");
        return;
      }
      status.textContent = "The change could not be confirmed. Refresh status before trying again.";
    } finally {
      performing = false;
      for (const button of [authorize, connect, rollback, refresh]) button.disabled = false;
      if (pending.connection && !connectionRetryReady) connect.disabled = true;
    }
  }

  authorize.addEventListener("click", () => {
    if (!pending.connection) void submit({ action: "authorize" });
  });
  connect.addEventListener("click", () => {
    if (!current() || performing || !state?.actions?.connect || !refs.value) return;
    if (pending.connection && (!connectionRetryReady || pending.connection.ref !== refs.value)) return;
    pending.connection ??= { action: "connect", operationId: crypto.randomUUID(), repositoryId: state.repository.id, ref: refs.value };
    saveDeliveryRecovery(scopeKey, pending);
    connectionRetryReady = false;
    refs.disabled = true;
    void submit(pending.connection);
  });
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(content.value);
      if (current()) status.textContent = "Workflow copied.";
    } catch {
      if (current()) {
        content.focus();
        content.select();
        status.textContent = "Copy the selected workflow.";
      }
    }
  });
  rollback.addEventListener("click", () => {
    if (!rollbackTarget || !current()) return;
    if (!rollbackConfirmed) {
      rollbackConfirmed = true;
      rollback.textContent = `Confirm rollback to ${rollbackTarget.commit.slice(0, 12)}`;
      return;
    }
    const { expectedOperation, targetOperationId } = rollbackTarget;
    pending.rollback ??= { action: "rollback", operationId: crypto.randomUUID(), expectedOperation, targetOperationId };
    saveDeliveryRecovery(scopeKey, pending);
    void submit(pending.rollback);
  });
  panel.addEventListener("toggle", read);
  refresh.addEventListener("click", read);
  return panel;
}

function productionRepositoryPanel(app, applicationsPath, scope, isCurrent) {
  const panel = document.createElement("details");
  panel.className = "environment-settings guided-delivery-setup";
  panel.innerHTML = `
    <summary>Production repository</summary>
    <p role="status">Checking GitHub connection…</p>
    <button type="button" class="plain-button" data-authorize hidden>Connect GitHub</button>
    <label data-branch hidden>Branch <input type="text" spellcheck="false" autocomplete="off" maxlength="120"></label>
    <button type="button" class="plain-button" data-connect hidden>Connect repository</button>
    <button type="button" class="plain-button" data-refresh>Refresh status</button>
    <details data-source hidden>
      <summary>Change production repository</summary>
      <label>GitHub repository <input type="text" placeholder="owner/repository" spellcheck="false" autocomplete="off" maxlength="140"></label>
      <button type="button" class="plain-button" data-save-source>Use repository for production</button>
    </details>`;
  const message = panel.querySelector("[role=status]");
  const authorize = panel.querySelector("[data-authorize]");
  const branch = panel.querySelector("[data-branch]");
  const input = branch.querySelector("input");
  const connect = panel.querySelector("[data-connect]");
  const refresh = panel.querySelector("[data-refresh]");
  const sourcePicker = panel.querySelector("[data-source]");
  const sourceInput = sourcePicker.querySelector("input");
  const saveSource = panel.querySelector("[data-save-source]");
  const applicationPath = `/api/cloud/v1${applicationsPath}/${encodeURIComponent(app.id)}`;
  const delivery = `${applicationPath}/environments/production/delivery`;
  const repositoryName = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i;
  const current = () => panel.open && panel.isConnected && isCurrent();
  const sameScope = result => result?.scope?.organization === scope.organization &&
    result.scope.project === scope.project && result.scope.application === app.id && result.scope.environment === "production";
  let setup;
  let pending;
  let busy = false;

  function render(result) {
    if (!["authorization_required", "review_required", "connected"].includes(result.phase) ||
        !repositoryName.test(result.repository?.name ?? "")) throw new Error("Unexpected repository state.");
    setup = result;
    const needsAuthorization = result.phase === "authorization_required";
    const needsBranch = result.phase === "review_required";
    authorize.hidden = !needsAuthorization;
    branch.hidden = connect.hidden = !needsBranch;
    sourcePicker.hidden = !needsAuthorization && !needsBranch;
    if (result.phase === "connected") pending = undefined;
    message.textContent = result.phase === "connected"
      ? `${result.repository.name} is connected to ${result.connection.ref.slice("refs/heads/".length)}.`
      : needsBranch ? `Choose the production branch for ${result.repository.name}.`
        : `Connect GitHub to use ${result.repository.name} for production.`;
  }

  async function read() {
    const result = await requestJson(delivery + "/setup", "GET");
    if (!sameScope(result)) throw new Error("Production target changed.");
    if (current()) render(result);
  }

  async function perform(task, failure) {
    if (!current() || busy) return;
    busy = true;
    let focus;
    const controls = [authorize, input, connect, refresh, sourceInput, saveSource];
    for (const control of controls) control.disabled = true;
    try { focus = await task(); }
    catch (error) {
      if (current()) {
        if ([401, 403, 404].includes(error.status)) {
          for (const element of [authorize, branch, connect, sourcePicker]) element.hidden = true;
        }
        if (error.code === "connection_review_changed") {
          pending = undefined;
          connect.textContent = "Connect repository";
          message.textContent = "The repository or branch changed. Refresh status before reconnecting.";
          connect.hidden = branch.hidden = true;
          focus = refresh;
        } else {
          message.textContent = error.status === 401 ? "Sign in again to continue." : failure;
        }
      }
    } finally {
      busy = false;
      for (const control of controls) control.disabled = false;
      if (current()) focus?.focus();
    }
  }

  function refreshStatus() {
    return perform(read, "Production repository status is unavailable. Refresh to try again.");
  }
  panel.addEventListener("toggle", refreshStatus);
  refresh.addEventListener("click", refreshStatus);
  saveSource.addEventListener("click", () => perform(async () => {
    const name = sourceInput.value.trim();
    if (!repositoryName.test(name)) {
      message.textContent = "Enter a GitHub repository as owner/repository.";
      return sourceInput;
    }
    const previous = setup?.repository?.name;
    if (!previous || setup.phase === "connected") return;
    const result = await requestJson(applicationPath + "/source-repository", "PATCH", {
      environment: "production", expectedSourceRepository: previous, sourceRepository: name,
    });
    if (result?.id !== app.id || result.sourceRepository?.toLowerCase() !== name.toLowerCase()) {
      throw new Error("Repository update changed.");
    }
    if (current()) {
      pending = undefined;
      input.value = "";
      sourceInput.value = "";
      sourcePicker.open = false;
      await read();
      return authorize.hidden ? refresh : authorize;
    }
  }, "The production repository could not be changed. Refresh its status and try again."));
  authorize.addEventListener("click", () => perform(async () => {
    const response = await requestJson(delivery + "/setup", "POST", { action: "authorize" });
    if (!sameScope(response)) throw new Error("Production target changed.");
    const next = new URL(response.authorizationUrl);
    if (next.origin !== "https://github.com" || next.pathname !== "/login/oauth/authorize" || next.username || next.password) {
      throw new Error("Unexpected GitHub destination.");
    }
    if (current()) location.assign(next.href);
  }, "GitHub authorization could not start. Refresh to try again."));
  input.addEventListener("input", () => {
    pending = undefined;
    connect.textContent = "Connect repository";
  });
  connect.addEventListener("click", () => perform(async () => {
    const ref = "refs/heads/" + input.value.trim();
    if (!/^refs\/heads\/[A-Za-z0-9][A-Za-z0-9_/-]{0,119}$/.test(ref) || /\/\/|\/$|\/-/.test(ref)) {
      message.textContent = "Enter the branch name exactly as it appears in GitHub.";
      return input;
    }
    if (setup?.phase !== "review_required") return;
    if (!pending || pending.selected.ref !== ref || pending.selected.repositoryId !== setup.repository.id) {
      pending = { selected: { operationId: crypto.randomUUID(), repositoryId: setup.repository.id, ref } };
    }
    message.textContent = "Connecting the production branch…";
    connect.textContent = "Retry connection";
    if (!pending.reviewToken) {
      const evidence = await requestJson(delivery + "/connection-review", "POST", { action: "prepare", ...pending.selected });
      if (!sameScope(evidence) || evidence.ref !== ref || typeof evidence.repository !== "string" ||
          evidence.repository.toLowerCase() !== setup.repository.name.toLowerCase() ||
          !/^[a-f0-9]{40}$/.test(evidence.commit) || typeof evidence.reviewToken !== "string" || !evidence.reviewToken) {
        throw new Error("Production connection review changed.");
      }
      if (!current()) return;
      pending.reviewedCommit = evidence.commit;
      pending.reviewToken = evidence.reviewToken;
    }
    const { selected, reviewedCommit, reviewToken } = pending;
    const credentials = { ...selected, reviewedCommit, reviewToken };
    if (!pending.approved) {
      const approved = await requestJson(delivery + "/connection-review", "POST", { action: "approve", ...credentials });
      if (!sameScope(approved) || approved.operationId !== selected.operationId) throw new Error("Approval changed.");
      if (!current()) return;
      pending.approved = true;
    }
    const connected = await requestJson(delivery + "/connection-review", "POST", { action: "connect", ...credentials });
    if (!sameScope(connected) || connected.connection?.operationId !== selected.operationId) throw new Error("Connection changed.");
    if (current()) {
      await read();
      return refresh;
    }
  }, "Connection could not be confirmed. Check the branch and try again."));
  return panel;
}

const productionBuildStatus = new Map([
  ["queued", "Build queued"], ["building", "Build running"], ["built", "Build succeeded"],
  ["failed", "Build failed"], ["unconfirmed", "Build status unconfirmed"],
]);

function matchesProductionDeliveryScope(result, scope, application) {
  return result?.scope?.organization === scope.organization && result.scope.project === scope.project &&
    result.scope.application === application && result.scope.environment === "production";
}

function productionReleasePanel(app, applicationsPath, scope, isCurrent) {
  const panel = commandElement("section", "guided-delivery-setup production-release-status");
  panel.setAttribute("aria-label", "Release status");
  panel.innerHTML = `
    <h3>Release status</h3>
    <p role="status"></p>
    <dl hidden>
      <dt>Production branch</dt><dd data-branch></dd>
      <dt>Promotion</dt><dd data-mode></dd>
      <dt>Serving now</dt><dd data-live></dd>
      <dt>Latest candidate</dt><dd data-candidate></dd>
      <dt data-rollback-label hidden>Latest rollback</dt><dd data-rollback-receipt hidden></dd>
    </dl>
    <ul aria-label="Deployment checks" hidden></ul>
    <div class="production-release-actions">
      <button type="button" class="plain-button" data-refresh>Refresh status</button>
      <button type="button" class="plain-button" data-rollback hidden>Review rollback</button>
      <button type="button" class="plain-button" data-cancel hidden>Cancel</button>
    </div>`;
  const message = panel.querySelector("[role=status]");
  const facts = panel.querySelector("dl");
  const checks = panel.querySelector("ul");
  const refresh = panel.querySelector("[data-refresh]");
  const rollback = panel.querySelector("[data-rollback]");
  const cancel = panel.querySelector("[data-cancel]");
  const path = `/api/cloud/v1${applicationsPath}/${encodeURIComponent(app.id)}/environments/production/deployments/lifecycle`;
  const key = `${scope.organization}/${scope.project}/${app.id}/production`;
  const pending = pendingDeliveryByScope.get(key) ?? {};
  pendingDeliveryByScope.set(key, pending);
  reconcileDeliveryRecovery(key, pending);
  const current = () => panel.isConnected && isCurrent();
  const candidates = new Map([["building", "Building"], ["waiting_for_checks", "Waiting for checks"],
    ["checks_failed", "Checks failed"], ["awaiting_promotion", "Awaiting GitHub promotion"],
    ["promotion_paused", "Automatic promotion paused"], ["publishing", "Publishing"],
    ["failed", "Deployment failed"], ["unconfirmed", "Deployment unconfirmed"]]);
  const results = new Map([["pending", "Pending"], ["passed", "Passed"], ["failed", "Failed"]]);
  const sha = /^[a-f0-9]{40}$/;
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  const matches = (pattern, value) => typeof value === "string" && pattern.exec(value)?.[0] === value;
  let target;
  let confirmed = false;
  let busy = false;

  function clear() {
    facts.hidden = checks.hidden = rollback.hidden = cancel.hidden = true;
    checks.replaceChildren();
    target = undefined;
    confirmed = false;
  }

  function render(deployment) {
    const { ref, mode, paused, live, candidate, rollback: previous, lastRollback } = deployment;
    if (typeof ref !== "string" || !ref.startsWith("refs/heads/") || ref.length <= 11 || ref.length > 266 ||
        !["automatic", "manual"].includes(mode) || typeof paused !== "boolean" ||
        (live !== null && (!matches(uuid, live?.releaseId) || (live.workId !== null && !matches(uuid, live.workId)) ||
          !matches(sha, live.commit) ||
          !matches(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/, live.hostname))) ||
        (candidate !== null && (!matches(uuid, candidate?.workId) || !matches(sha, candidate.commit) ||
          !candidates.has(candidate.state) || !Array.isArray(candidate.checks) ||
          candidate.checks.some(check => !matches(/^[^\x00-\x1f\x7f]{1,160}$/, check?.name) || !results.has(check.status)))) ||
        (previous !== null && (!live || previous?.expectedReleaseId !== live.releaseId || !matches(uuid, previous.targetReleaseId) ||
          previous.targetReleaseId === live.releaseId || !matches(sha, previous.commit))) ||
        (lastRollback && (![lastRollback.operationId, lastRollback.workId, lastRollback.targetReleaseId].every(id => matches(uuid, id)) ||
          !matches(sha, lastRollback.commit) || !["unconfirmed", "restored", "failed"].includes(lastRollback.state)))) {
      throw new Error("Invalid release status");
    }

    panel.querySelector("[data-branch]").textContent = ref.slice(11);
    panel.querySelector("[data-mode]").textContent = paused ? "Paused after rollback" : mode === "automatic"
      ? "Automatic after checks" : "Promote from GitHub after checks";
    const serving = panel.querySelector("[data-live]");
    serving.textContent = "No verified live deployment";
    if (live) {
      const link = commandElement("a", "mission-link", live.hostname);
      link.href = `https://${live.hostname}/`;
      serving.replaceChildren(link, commandElement("code", "", live.commit));
    }
    const latest = panel.querySelector("[data-candidate]");
    latest.textContent = "No deployment candidate";
    if (candidate) latest.replaceChildren(candidates.get(candidate.state), commandElement("code", "", candidate.commit));
    const rollbackReceipt = panel.querySelector("[data-rollback-receipt]");
    const rollbackStates = { unconfirmed: "Awaiting confirmation", restored: "Restored", failed: "Failed" };
    panel.querySelector("[data-rollback-label]").hidden = rollbackReceipt.hidden = !lastRollback;
    rollbackReceipt.replaceChildren();
    if (lastRollback) rollbackReceipt.replaceChildren(rollbackStates[lastRollback.state], commandElement("code", "", lastRollback.commit));
    const checkRows = candidate?.checks ?? [];
    checks.replaceChildren(...checkRows.map(check => commandElement("li", "", `${check.name} · ${results.get(check.status)}`)));
    checks.hidden = checkRows.length === 0;
    facts.hidden = false;
    const priorRequest = pending.websiteRollback;
    if (priorRequest && lastRollback?.operationId === priorRequest.operationId &&
        lastRollback.targetReleaseId === priorRequest.targetReleaseId && lastRollback.state !== "unconfirmed") {
      delete pending.websiteRollback;
      saveDeliveryRecovery(key, pending);
    }
    if (pending.websiteRollback && (!previous || pending.websiteRollback.expectedReleaseId !== previous.expectedReleaseId ||
        pending.websiteRollback.targetReleaseId !== previous.targetReleaseId)) {
      message.textContent = "An earlier rollback could not be confirmed. Refresh before trying again.";
      return;
    }
    target = previous;
    rollback.hidden = !target;
    rollback.textContent = pending.websiteRollback ? "Retry same rollback" : "Review rollback";
    message.textContent = "";
  }

  function setBusy(value) {
    busy = value;
    panel.setAttribute("aria-busy", String(value));
    refresh.setAttribute("aria-disabled", String(value));
    rollback.disabled = cancel.disabled = value;
  }

  async function read() {
    if (!current() || busy) return;
    setBusy(true);
    clear();
    message.textContent = "Checking release status…";
    try {
      const result = await requestJson(path, "GET");
      if (!current()) return;
      if (!matchesProductionDeliveryScope(result, scope, app.id)) throw new Error("Deployment target changed");
      render(result.deployment);
    } catch (error) {
      if (current()) message.textContent = error.status === 401 ? "Sign in again to view release status."
        : [403, 404].includes(error.status) ? "Release status is unavailable for this environment."
          : "Release status could not be confirmed. Refresh to try again.";
    } finally { setBusy(false); }
  }

  refresh.addEventListener("click", read);
  cancel.addEventListener("click", () => {
    confirmed = false;
    cancel.hidden = true;
    rollback.textContent = "Review rollback";
    message.textContent = "";
    rollback.focus();
  });
  rollback.addEventListener("click", async () => {
    if (!current() || busy || !target) return;
    if (!confirmed && !pending.websiteRollback) {
      confirmed = true;
      cancel.hidden = false;
      rollback.textContent = `Confirm rollback to ${target.commit.slice(0, 12)}`;
      message.textContent = "This restores the previous release on your domain and pauses automatic promotion.";
      return;
    }
    pending.websiteRollback ??= { operationId: crypto.randomUUID(), expectedReleaseId: target.expectedReleaseId,
      targetReleaseId: target.targetReleaseId };
    const operation = pending.websiteRollback;
    saveDeliveryRecovery(key, pending);
    const focusInPanel = panel.contains(document.activeElement);
    setBusy(true);
    try {
      const result = await requestJson(path, "POST", operation);
      if (!current()) return;
      if (!matchesProductionDeliveryScope(result, scope, app.id) || result.operationId !== operation.operationId ||
          !matches(uuid, result.workId)) throw new Error("Rollback receipt changed");
      message.textContent = "Rollback requested. Refresh to confirm which release is serving.";
      rollback.hidden = cancel.hidden = true;
      if (focusInPanel) refresh.focus();
    } catch (error) {
      if (!current()) return;
      if ([401, 403, 404, 409].includes(error.status)) {
        if (error.status === 409) {
          delete pending.websiteRollback;
          saveDeliveryRecovery(key, pending);
        }
        clear();
        message.textContent = error.status === 401 ? "Sign in again to check rollback status." :
          "Rollback is unavailable for this release. Refresh status to continue.";
      } else {
        rollback.textContent = "Retry same rollback";
        cancel.hidden = true;
        message.textContent = "Rollback was unconfirmed. Retry the same request or refresh status.";
      }
    } finally { setBusy(false); }
  });
  queueMicrotask(read);
  return panel;
}

function productionSavedDeliveriesPanel(app, applicationsPath, scope, isCurrent) {
  const panel = document.createElement("details");
  panel.className = "environment-settings guided-delivery-setup";
  panel.innerHTML = `
    <summary>Saved deliveries</summary>
    <p role="status"></p>
    <ul aria-label="Saved production deliveries" hidden></ul>
    <button type="button" class="plain-button saved-deliveries-refresh">Refresh deliveries</button>`;
  const message = panel.querySelector("[role=status]");
  const list = panel.querySelector("ul");
  const refresh = panel.querySelector("button");
  const path = `/api/cloud/v1${applicationsPath}/${encodeURIComponent(app.id)}/environments/production/deployments/saved`;
  const current = () => panel.open && panel.isConnected && isCurrent();
  const identityFields = ["reviewId", "operationId", "workId"];
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  const commitSha = /^[a-f0-9]{40}$/;
  const matches = (pattern, value) => typeof value === "string" && pattern.exec(value)?.[0] === value;
  let generation = 0;

  function clear() {
    list.replaceChildren();
    list.hidden = true;
  }

  function renderDelivery(delivery) {
    const item = commandElement("li", "");
    const identity = commandElement("p", "");
    identity.append("Revision ", commandElement("code", "", delivery.commit),
      " · Work ", commandElement("code", "", delivery.workId));
    item.append(commandElement("strong", "", productionBuildStatus.get(delivery.state)), identity);
    return item;
  }

  async function read() {
    if (!current()) return;
    const version = ++generation;
    clear();
    message.textContent = "Checking saved deliveries…";
    try {
      const result = await requestJson(path, "GET");
      if (!current() || generation !== version) return;
      const deliveries = result?.deliveries;
      if (!matchesProductionDeliveryScope(result, scope, app.id) || !Array.isArray(deliveries) || deliveries.length > 8 ||
          deliveries.some(delivery => !identityFields.every(field => matches(uuid, delivery?.[field])) ||
            !matches(commitSha, delivery.commit) || delivery.commit === "0".repeat(40) ||
            !productionBuildStatus.has(delivery.state)) ||
          identityFields.some(field => new Set(deliveries.map(delivery => delivery[field])).size !== deliveries.length)) {
        throw new Error("Unexpected saved production deliveries.");
      }
      list.replaceChildren(...deliveries.map(renderDelivery));
      list.hidden = deliveries.length === 0;
      message.textContent = deliveries.length ? "" : "No saved production deliveries.";
    } catch (error) {
      if (!current() || generation !== version) return;
      message.textContent = error.status === 401 ? "Sign in again to view saved deliveries."
        : [403, 404].includes(error.status) ? "Saved deliveries are unavailable for this environment."
          : "Saved deliveries could not be confirmed. Refresh to try again.";
    }
  }

  panel.addEventListener("toggle", () => {
    if (panel.open) void read();
    else {
      generation++;
      clear();
      message.textContent = "";
    }
  });
  refresh.addEventListener("click", read);
  return panel;
}

function productionReviewsPanel(app, applicationsPath, scope, isCurrent) {
  const panel = document.createElement("details");
  panel.className = "environment-settings guided-delivery-setup";
  panel.innerHTML = `
    <summary>Reviewed revisions</summary>
    <p role="status"></p>
    <ul aria-label="Reviewed production revisions" hidden></ul>
    <button type="button" class="plain-button">Refresh reviews</button>`;
  const message = panel.querySelector("[role=status]");
  const list = panel.querySelector("ul");
  const refresh = panel.querySelector("button");
  const path = `/api/cloud/v1${applicationsPath}/${encodeURIComponent(app.id)}/environments/production/deployments`;
  const current = () => panel.open && panel.isConnected && isCurrent();
  const sameScope = result => matchesProductionDeliveryScope(result, scope, app.id);
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  const commitSha = /^[a-f0-9]{40}$/;
  const branchPrefix = "refs/heads/";
  const validText = (pattern, value) => typeof value === "string" && pattern.exec(value)?.[0] === value;
  let generation = 0;

  function clearReviews() {
    list.replaceChildren();
    list.hidden = true;
  }

  function handleReadFailure(error) {
    if ([401, 403, 404].includes(error.status)) clearReviews();
    message.textContent = error.status === 401 ? "Sign in again to view production reviews."
      : [403, 404].includes(error.status) ? "Production reviews are unavailable for this environment."
        : "Production reviews could not be confirmed. Refresh to try again.";
  }

  function renderReview(review, version) {
    const item = commandElement("li", "");
    const branch = review.ref.slice(branchPrefix.length);
    const source = commandElement("strong", "", `${review.repository} · ${branch}`);
    const revision = commandElement("p", "");
    revision.append(commandElement("code", "", review.commit));
    const status = commandElement("p", "");
    status.setAttribute("role", "status");
    const check = commandElement("button", "plain-button", "Check build status");
    check.type = "button";
    check.setAttribute("aria-label", `Check build status for ${branch}, ${review.commit.slice(0, 12)}`);
    let checking = false;

    check.addEventListener("click", async () => {
      if (!current() || generation !== version || checking) return;
      checking = true;
      status.textContent = "Checking build status…";
      try {
        const result = await requestJson(`${path}/${encodeURIComponent(review.reviewId)}`, "GET");
        if (!current() || generation !== version) return;
        const deployment = result?.deployment;
        if (!sameScope(result) || deployment?.reviewId !== review.reviewId || deployment.commit !== review.commit ||
            !validText(uuid, deployment.workId) || !validText(uuid, deployment.operationId) ||
            !productionBuildStatus.has(deployment.state)) throw new Error("Unexpected deployment status.");
        status.textContent = `${productionBuildStatus.get(deployment.state)} · Work ${deployment.workId}`;
      } catch (error) {
        if (!current() || generation !== version) return;
        if ([401, 403].includes(error.status)) {
          handleReadFailure(error);
          refresh.focus();
        } else if (error.status === 404) {
          await readReviews(review.reviewId);
        } else {
          status.textContent = "Build status could not be confirmed. Check again to retry.";
        }
      } finally {
        checking = false;
      }
    });
    item.append(source, revision, check, status);
    return item;
  }

  async function readReviews(checkedReviewId) {
    if (!current()) return;
    const version = ++generation;
    clearReviews();
    if (checkedReviewId) refresh.focus();
    message.textContent = "Checking production reviews…";
    try {
      const result = await requestJson(path, "GET");
      if (!current() || version !== generation) return;
      const reviews = result?.reviews;
      if (!sameScope(result) || !Array.isArray(reviews) || reviews.length > 8 ||
          reviews.some(review => !validText(uuid, review?.reviewId) ||
            !validText(/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i, review.repository) ||
            typeof review.ref !== "string" || !review.ref.startsWith(branchPrefix) ||
            review.ref.length === branchPrefix.length || new TextEncoder().encode(review.ref.slice(branchPrefix.length)).length > 255 ||
            !validText(commitSha, review.commit) || review.commit === "0".repeat(40)) ||
          new Set(reviews.map(review => review.reviewId)).size !== reviews.length) {
        throw new Error("Unexpected production reviews.");
      }
      list.replaceChildren(...reviews.map(review => renderReview(review, version)));
      list.hidden = reviews.length === 0;
      const checkedReview = reviews.some(review => review.reviewId === checkedReviewId);
      message.textContent = checkedReview ? "No build has been recorded for this revision."
        : reviews.length ? "GitHub revisions eligible for production delivery."
          : "No eligible production reviews.";
    } catch (error) {
      if (current() && version === generation) handleReadFailure(error);
    }
  }

  panel.addEventListener("toggle", () => {
    if (panel.open) void readReviews();
    else {
      generation++;
      clearReviews();
      message.textContent = "";
    }
  });
  refresh.addEventListener("click", () => void readReviews());
  return panel;
}

function deploymentEvidenceItem(records, applicationsPath, scope, revision) {
  const item = document.createElement("li");
  if (deliveryWorkbenchReady) item.classList.add("delivery-workbench");
  item.innerHTML = `
    <div class="registered-target-picker">
      <label class="organization-picker">Application <select></select></label>
      <label class="organization-picker">Environment <select></select></label>
    </div>
    <p class="deployment-scope-status" role="status"></p>
    <div data-guided-delivery></div>
    <div class="deployment-evidence" hidden>
      <section aria-label="Live alias and published versions">
        <h3>Live alias and published versions</h3>
        <div data-serving-release></div>
      </section>
      <section aria-label="Candidate release">
        <h3>Candidate release</h3>
        <p data-candidate-summary>Reviewed candidate evidence is unavailable in this view.</p>
      </section>
    </div>`;
  const [application, environment] = item.querySelectorAll("select");
  const status = item.querySelector("[role='status']");
  const evidence = item.querySelector(".deployment-evidence");
  const setup = item.querySelector("[data-guided-delivery]");
  const serving = item.querySelector("[data-serving-release]");
  const servingPane = serving.closest("section");
  const servingHeading = servingPane.querySelector("h3");
  const candidate = item.querySelector("[data-candidate-summary]");
  const candidatePane = candidate.closest("section");
  function update(openSetup) {
    const app = records.find(entry => entry.id === application.value);
    const target = environment.value;
    evidence.hidden = true;
    setup.replaceChildren();
    serving.replaceChildren();
    candidate.textContent = "Reviewed candidate evidence is unavailable in this view.";
    if (!app || !app.environments.includes(target)) {
      status.textContent = !records.length ? "No applications are registered for this company."
        : app && !app.environments.length ? "This application has no registered environments."
        : "Choose an application and environment to review release evidence.";
      return;
    }
    if (target === "preview") {
      const panel = deliverySetupPanel(app, applicationsPath, scope,
        () => !workspaceClosed && revision === projectRevision && application.value === app.id && environment.value === target);
      setup.append(panel);
      if (openSetup === true) panel.open = true;
    }
    if (target === "production") {
      const isCurrent = () => !workspaceClosed && revision === projectRevision && application.value === app.id && environment.value === target;
      const repository = productionRepositoryPanel(app, applicationsPath, scope, isCurrent);
      const domainsLink = commandElement("a", "mission-link", "Open Domains & Edge");
      domainsLink.href = `${scopeNavigationHref("domains", scope)}?${new URLSearchParams({ application: app.id, environment: target })}`;
      setup.append(repository, productionReleasePanel(app, applicationsPath, scope, isCurrent),
        productionSavedDeliveriesPanel(app, applicationsPath, scope, isCurrent),
        productionReviewsPanel(app, applicationsPath, scope, isCurrent), domainsLink);
      if (openSetup === true) repository.open = true;
    }
    if (target === "preview" && app.privatePreviewActions?.length) {
      status.textContent = "";
      const showCandidate = deliveryWorkbenchReady && app.privatePreviewActions.includes("metadata");
      serving.append(privatePreviewReleasePanel(app, applicationsPath, showCandidate ? candidate : null));
      evidence.hidden = false;
      servingHeading.textContent = deliveryWorkbenchReady ? "Serving readback · Private Preview" : "Private Preview";
      if (deliveryWorkbenchReady) servingPane.setAttribute("aria-label", servingHeading.textContent);
      candidatePane.hidden = !showCandidate;
      return;
    }
    servingHeading.textContent = deliveryWorkbenchReady ? "Serving readback" : "Live alias and published versions";
    if (deliveryWorkbenchReady) servingPane.setAttribute("aria-label", servingHeading.textContent);
    candidatePane.hidden = false;
    if (!releaseInventoryReady || app.releaseInventoryEnvironment !== target) {
      status.textContent = target === "production" ? ""
        : "No deployment evidence for this application and environment.";
      return;
    }
    status.textContent = "";
    serving.append(workloadReleaseInventory(app, applicationsPath, revision));
    evidence.hidden = false;
  }
  if (setupRegisteredTargetPicker(records, application, environment, scope.registeredTarget, update)) update(Boolean(scope.registeredTarget));
  else status.textContent = "That application or environment is unavailable in this company.";
  return item;
}

function configurationWorkbenchItem(records, applicationsPath, scope, revision, canWrite) {
  const item = commandElement("li", "configuration-workbench");
  item.innerHTML = `
    <div class="registered-target-picker">
      <label class="organization-picker">Application <select></select></label>
      <label class="organization-picker">Environment <select></select></label>
    </div>
    <p role="status" data-configuration-message></p>
    <section class="configuration-comparison" hidden aria-label="Configuration revisions">
      <header><h3>Configuration revisions</h3><p data-configuration-scope></p></header>
      <div class="configuration-revisions">
        <article><h4>Consumed</h4><strong data-configuration-consumed></strong><p data-configuration-observed></p></article>
        <article><h4>Saved</h4><strong data-configuration-saved></strong><p>Latest stored revision</p></article>
      </div>
      <table>
        <caption>Non-secret settings</caption>
        <thead><tr><th scope="col">Setting</th><th scope="col">Consumed</th><th scope="col">Saved</th></tr></thead>
        <tbody>
          <tr><th scope="row">Log level</th><td data-configuration-live="log"></td><td data-configuration-value="log"></td></tr>
          <tr><th scope="row">Request timeout</th><td data-configuration-live="timeout"></td><td data-configuration-value="timeout"></td></tr>
        </tbody>
      </table>
      <p>Saving stores a revision. A serving release consumes the revision it was configured to use.</p>
      <div data-configuration-controls></div>
    </section>`;
  const [application, environment] = item.querySelectorAll("select");
  const comparison = item.querySelector(".configuration-comparison");
  const message = item.querySelector("[data-configuration-message]");
  const controls = item.querySelector("[data-configuration-controls]");
  const write = (selector, value) => { item.querySelector(selector).textContent = value; };
  let targetGeneration = 0;
  function update() {
    const app = records.find(record => record.id === application.value);
    const target = environment.value;
    const generation = ++targetGeneration;
    comparison.hidden = true;
    controls.replaceChildren();
    if (!app?.environments.includes(target)) {
      message.textContent = records.length ? "Choose a registered application and environment." : "No applications are registered for this company.";
      return;
    }
    message.textContent = "";
    write("[data-configuration-scope]", `${app.name} / ${target}`);
    const compare = (saved, observed) => {
      if (saved) message.textContent = "";
      const consumed = observed?.consumedConfiguration;
      const desired = saved?.configuration;
      write("[data-configuration-consumed]", consumed ? `r${consumed.revision}` : "Unverified");
      write("[data-configuration-observed]", consumed
        ? `Release v${observed.release.version} · ${new Date(observed.observedAt).toLocaleString()}`
        : app.inspectionEnvironment === target ? "Check the running workload for a receipt." : "No workload inspection is bound.");
      write("[data-configuration-saved]", desired ? `r${saved.revision}` : saved ? "None saved" : "Unavailable");
      write("[data-configuration-value='log']", desired?.logLevel ?? "—");
      write("[data-configuration-value='timeout']", desired ? `${desired.requestTimeoutMs} ms` : "—");
      write("[data-configuration-live='log']", "—");
      write("[data-configuration-live='timeout']", "—");
      const receipt = ++comparisonReceipt;
      if (saved && Number.isInteger(consumed?.revision) && consumed.revision > 0) {
        const path = `/api/cloud/v1${applicationsPath}/${encodeURIComponent(app.id)}/environments/${encodeURIComponent(target)}/configuration/revisions/${encodeURIComponent(consumed.revision)}`;
        const current = () => item.isConnected && projectRevision === revision && generation === targetGeneration && receipt === comparisonReceipt;
        void requestJson(path, "GET").then(record => {
          if (!current()) return;
          if (record.revision !== consumed.revision || !record.configuration) {
            write("[data-configuration-observed]", "Observed revision. Its settings could not be verified.");
            return;
          }
          write("[data-configuration-live='log']", record.configuration.logLevel);
          write("[data-configuration-live='timeout']", `${record.configuration.requestTimeoutMs} ms`);
        }).catch(error => {
          if (!current()) return;
          if (error.status === 401) {
            clearWorkspace();
            location.replace("/sign-in");
          } else if (error.status === 403 || error.status === 404) {
            settings.invalidateScope();
            message.textContent = "Could not read the consumed revision. Reopen Configuration to check access and read saved settings again.";
          } else {
            write("[data-configuration-observed]", "Observed revision. Its settings could not be verified.");
          }
        });
      }
    };
    let comparisonReceipt = 0;
    const settings = environmentConfiguration(app, target, applicationsPath, revision, canWrite, compare);
    controls.append(settings.details);
    if (app.inspectionEnvironment === target) {
      controls.append(workloadInspection(app, applicationsPath, revision, settings, {
        organization: scope.organization, project: scope.project, application: app.id,
        environment: target, label: `${app.name} · ${target}`, canReadReleases: false
      }));
    }
    comparison.hidden = false;
    settings.details.open = true;
  }
  const selectTarget = () => {
    if (!application.value || !environment.value) {
      update();
      return;
    }
    const parameters = new URLSearchParams({ application: application.value, environment: environment.value });
    location.hash = `${projectWorkspaceHash(scope.organization, scope.project, scope.section)}?${parameters}`;
  };
  const query = scope.registeredTarget;
  const exactQuery = query && [...query.keys()].some(key => key !== "application" && key !== "environment")
    ? new URLSearchParams() : query;
  if (setupRegisteredTargetPicker(records, application, environment, exactQuery, selectTarget)) update();
  else message.textContent = "That application or environment is unavailable in this company.";
  return item;
}

function privatePreviewReleasePanel(app, applicationsPath, candidateSummary) {
  const panel = document.createElement("div");
  const path = `/api/cloud/v1${applicationsPath}/${encodeURIComponent(app.id)}/environments/preview/private-preview`;
  const info = document.createElement("p");
  info.setAttribute("role", "status");
  panel.className = "release-inventory";
  panel.append(info);
  const active = action => app.privatePreviewActions.includes(action);
  if (active("content")) {
    const link = document.createElement("a");
    link.className = "mission-link";
    link.href = path + "/content";
    link.textContent = "Open private Preview";
    const access = document.createElement("small");
    access.textContent = "Reviewers must sign in with a granted PAIGE Cloud account before opening this link.";
    panel.append(link, access);
  }
  if (!active("metadata")) return panel;

  const form = document.createElement("form");
  form.className = "preview-release-form";
  form.innerHTML = `<label>Reviewed HTML file <input type="file" accept="text/html,.html"></label>
    <button class="plain-button" type="button">Review release</button>
    <button class="plain-button" type="button">Submit a build</button>
    <fieldset>
      <legend>Submitted builds</legend>
      <label>Build <select data-submitted-builds></select></label>
      <p data-submission-details aria-live="polite"></p>
      <a class="mission-link" data-review-content target="_blank" rel="noopener noreferrer" hidden>Review exact HTML source</a>
      <button class="plain-button" type="button">Approve artifact</button>
      <button class="plain-button" type="button">Reject artifact</button>
      <button class="plain-button" type="button">Review approved release</button>
    </fieldset>
    <label>Rollback target <select></select></label>
    <button class="plain-button" type="button">Review rollback</button>
    <button class="plain-button" type="button">Verify serving</button>
    <button class="plain-button" type="submit" hidden>Confirm Preview change</button>`;
  const [publishButton, intakeButton, approveButton, rejectButton, approvedButton, rollbackButton, verifyButton, submit] = form.querySelectorAll("button");
  const file = form.querySelector("input");
  const [builds, prior] = form.querySelectorAll("select");
  const submissionDetails = form.querySelector("[data-submission-details]");
  const artifactLink = form.querySelector("[data-review-content]");
  const submissionsPanel = form.querySelector("fieldset");
  file.parentElement.hidden = !active("publish") && !active("submit");
  if (active("submit")) file.parentElement.firstChild.textContent = "Preview build (HTML) ";
  publishButton.hidden = !active("publish");
  intakeButton.hidden = !active("submit");
  verifyButton.hidden = !active("content");
  prior.parentElement.hidden = rollbackButton.hidden = !active("rollback");
  panel.append(form);

  let snapshot;
  let pending;
  let reviewGeneration = 0;
  let busy = false;
  const selectedBuild = () => snapshot?.submissions?.find(item => item.id === builds.value);
  function updateControls() {
    const selected = selectedBuild();
    const canInspect = active("review") && ["pending", "approved"].includes(selected?.status);
    const canDecide = canInspect && selected.status === "pending";
    submissionsPanel.hidden = !snapshot?.submissions?.length && !active("submit") && !active("review");
    artifactLink.hidden = !canInspect;
    if (canInspect) artifactLink.href = `${path}/review/${encodeURIComponent(selected.id)}`;
    else artifactLink.removeAttribute("href");
    approveButton.hidden = rejectButton.hidden = !canDecide;
    approvedButton.hidden = !active("publish-reviewed") || selected?.status !== "approved";
    publishButton.disabled = intakeButton.disabled = !snapshot || busy;
    approveButton.disabled = rejectButton.disabled = approvedButton.disabled = busy;
    rollbackButton.disabled = !snapshot || !prior.options.length || busy;
    verifyButton.disabled = !snapshot?.serving || busy;
    file.disabled = prior.disabled = builds.disabled = submit.disabled = busy;
    submissionDetails.textContent = selected ?
      `${{ pending: "Review requested", approved: "Artifact approved", rejected: "Review rejected", expired: "Review expired" }[selected.status]}. SHA-256 ${selected.digest}. ${selected.bytes} bytes. ${selected.decision ? `Reviewer ${selected.decision.reviewer}. ` : ""}Review expires ${new Date(selected.expiresAt).toLocaleString()}.` : "No submitted builds.";
    if (candidateSummary) candidateSummary.textContent = !snapshot ? "Candidate release evidence is unavailable."
      : selected ? `Selected build · ${selected.status} · ${selected.digest.slice(0, 16)}…`
        : "No submitted builds for this Preview.";
  }
  function clearReview() {
    reviewGeneration++;
    pending = undefined;
    submit.hidden = true;
  }
  async function refresh() {
    const previousBuild = builds.value;
    clearReview();
    snapshot = undefined;
    builds.replaceChildren();
    prior.replaceChildren();
    updateControls();
    info.textContent = "Checking the private Preview…";
    try {
      const result = await requestJson(path, "GET");
      if (!panel.isConnected) return;
      snapshot = result;
      info.textContent = result.serving ? `Serving ${result.serving.digest}${result.approval ? ` · Artifact approval ${result.approval.submissionId}` : ""}` : "No release is serving yet.";
      prior.replaceChildren(...(result.previous ?? []).map(digest => new Option(`${digest.slice(0, 20)}…`, digest)));
      const submissions = [...(result.submissions ?? [])].reverse();
      builds.replaceChildren(...submissions.map(item => new Option(`${item.digest.slice(0, 16)}… · ${item.status}`, item.id)));
      if (submissions.some(item => item.id === previousBuild)) builds.value = previousBuild;
      updateControls();
    } catch (error) {
      if (panel.isConnected) info.textContent = error.status === 401 ? "Sign in to continue." : "Preview state is unavailable in this scope.";
    }
  }
  function review(intent, label) {
    if (!snapshot || !panel.isConnected || busy) return;
    reviewGeneration++;
    pending = intent;
    info.textContent = `${label} for ${app.name} · Preview. SHA-256 ${intent.digest}.`;
    submit.textContent = `Confirm ${label.toLowerCase()}`;
    submit.hidden = false;
    submit.focus();
  }
  function reviewRelease(action, digest, artifact) {
    review({ action, digest, operationId: crypto.randomUUID(), expectedOperation: snapshot?.operation ?? null, ...artifact },
      action === "publish" ? "Publish build" : "Roll back");
  }
  file.addEventListener("change", clearReview);
  prior.addEventListener("change", clearReview);
  builds.addEventListener("change", () => { clearReview(); updateControls(); });
  async function selectFile(forIntake) {
    clearReview();
    const generation = reviewGeneration;
    const input = file.files[0];
    if (!input || input.size < 1 || input.size > 256 * 1024) {
      info.textContent = "Select one HTML file up to 256 KB.";
      return;
    }
    try {
      const bytes = new Uint8Array(await input.arrayBuffer());
      const checksum = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      const digest = Array.from(checksum, byte => byte.toString(16).padStart(2, "0")).join("");
      const html = btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(""));
      if (generation !== reviewGeneration) return;
      if (forIntake) review({ action: "submit", submissionId: crypto.randomUUID(), digest, html }, "Submit for review");
      else reviewRelease("publish", digest, { html });
    } catch {
      if (panel.isConnected && generation === reviewGeneration) info.textContent = "The selected file could not be verified.";
    }
  }
  publishButton.addEventListener("click", () => void selectFile(false));
  intakeButton.addEventListener("click", () => void selectFile(true));
  approveButton.addEventListener("click", () => {
    const build = selectedBuild();
    if (build?.status === "pending") review({ action: "review", submissionId: build.id, digest: build.digest, decision: "approved" }, "Approve artifact");
  });
  rejectButton.addEventListener("click", () => {
    const build = selectedBuild();
    if (build?.status === "pending") review({ action: "review", submissionId: build.id, digest: build.digest, decision: "rejected" }, "Reject artifact");
  });
  approvedButton.addEventListener("click", () => {
    const build = selectedBuild();
    if (build?.status === "approved") reviewRelease("publish", build.digest, { submissionId: build.id });
  });
  rollbackButton.addEventListener("click", () => { clearReview(); if (prior.value) reviewRelease("rollback", prior.value); });
  verifyButton.addEventListener("click", async () => {
    clearReview();
    busy = true;
    updateControls();
    info.textContent = "Verifying the bytes served by this Preview…";
    const expected = snapshot?.serving?.digest;
    try {
      const response = await fetch(path + "/content", { cache: "no-store", redirect: "error" });
      if ([401, 403, 404].includes(response.status)) {
        if (panel.isConnected) await refresh();
        return;
      }
      if (!response.ok) throw new Error("Preview verification unavailable");
      const checksum = new Uint8Array(await crypto.subtle.digest("SHA-256", await response.arrayBuffer()));
      const digest = Array.from(checksum, byte => byte.toString(16).padStart(2, "0")).join("");
      if (panel.isConnected) info.textContent = digest === expected && response.headers.get("x-paige-preview-sha256") === expected
        ? `Verified serving bytes. SHA-256 ${digest}.` : "The serving bytes differ from this release record. Reload to check the current release.";
    } catch {
      if (panel.isConnected) info.textContent = "Serving verification is unavailable. Your release record is unchanged.";
    } finally {
      busy = false;
      if (panel.isConnected) updateControls();
    }
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (!pending || busy) return;
    const action = pending.action;
    let completed = false;
    busy = true;
    updateControls();
    try {
      const result = await requestJson(path, "POST", pending);
      completed = true;
      if (panel.isConnected) {
        await refresh();
        if (result.submission && snapshot) {
          builds.value = result.submission.id;
          updateControls();
          info.textContent = submissionDetails.textContent;
        }
      }
    } catch (error) {
      if (!panel.isConnected) return;
      if (["preview_operation_limit", "preview_submission_limit"].includes(error.code)) {
        clearReview();
        info.textContent = "This Preview has reached its release limit. Check its release history before requesting more capacity.";
      } else if (error.code === "preview_approval_required") {
        await refresh();
        info.textContent = "This build needs a current artifact approval. Check the submitted build and request a new review if it expired.";
      } else if (error.status === 409) {
        await refresh();
        info.textContent = "The Preview changed. Review the current release before trying again.";
      } else if ([401, 403, 404].includes(error.status)) {
        await refresh();
        if (panel.isConnected && snapshot) info.textContent = "This change is unavailable in your current scope.";
      } else if (error.status >= 400 && error.status < 500) {
        clearReview();
        info.textContent = error.status === 400 ? "This file does not match the reviewed artifact." : "This change is unavailable in your current scope.";
      } else {
        info.textContent = "The result could not be confirmed. Retry this same operation to reconcile it.";
      }
    } finally {
      busy = false;
      if (panel.isConnected) {
        updateControls();
        if (completed) {
          const next = action === "submit" || action === "review" ? builds : !verifyButton.hidden ? verifyButton : prior;
          if (!next.disabled) next.focus();
        }
      }
    }
  });
  queueMicrotask(() => { if (panel.isConnected) void refresh(); });
  return panel;
}

function registryWorkbenchItem(records, project, scope, renderApplication, preferredApplication, applicationEditor) {
  const item = commandElement("li", "registry-workbench");
  const environmentsView = scope.section === "environments";
  const header = commandElement("header", "registry-workbench-header");
  const scopeLabel = commandElement("small", "", `${activeOrganization()?.name ?? ""} / ${project.name}`);
  const identity = commandElement("div");
  identity.append(scopeLabel, commandElement("h2", "", environmentsView ? "Environment inventory" : `${project.name} registry`));
  const status = commandElement("span", "registry-workbench-state", project.role === "owner" ? "Live registry" : "Read-only registry");
  header.append(identity, status);
  item.append(header);
  const openEditor = (title, editor) => {
    const button = commandElement("button", "button button-dark registry-workbench-link", title);
    button.type = "button";
    button.addEventListener("click", () => {
      editor.open = true;
      editor.querySelector("input")?.focus();
    });
    return button;
  };
  if (!environmentsView && applicationEditor) header.append(openEditor("Register application", applicationEditor));
  const query = scope.registeredTarget;
  const requested = query?.get("application");
  const requestedEnvironment = query?.get("environment");
  const invalidQuery = query && (!requested || query.getAll("application").length !== 1 ||
    query.getAll("environment").length > 1 || (query.has("environment") && !requestedEnvironment) ||
    [...query.keys()].some(key => key !== "application" && key !== "environment"));
  if (!records.length) {
    const empty = commandElement("section", "registry-workbench-empty");
    empty.append(commandElement("h3", "", query ? "Application unavailable" : "No applications registered"),
      commandElement("p", "", environmentsView ? "Register an application before adding environments." : "Registered applications and their environments will appear here."));
    item.append(empty);
    return item;
  }

  const makePanel = (title, className = "") => {
    const panel = commandElement("section", `registry-workbench-panel ${className}`);
    const heading = commandElement("h3", "", title);
    panel.append(heading);
    return { panel, heading };
  };
  const grid = commandElement("div", `registry-workbench-grid${environmentsView ? " registry-workbench-environments" : ""}`);
  const toolbar = commandElement("div", "registry-workbench-toolbar");
  const inventory = makePanel("Applications");
  const targets = makePanel(environmentsView ? "Registered environments" : "Environments & dependencies");
  const inspector = makePanel(environmentsView ? "Environment inspector" : "Application inspector");
  const choices = commandElement("div", "registry-workbench-choices");
  const appSelect = environmentsView ? commandElement("select", "registry-workbench-app-select") : undefined;
  const targetBody = commandElement("div", "registry-workbench-body registry-workbench-targets");
  const inspectorBody = commandElement("div", "registry-workbench-body");
  const link = (title, section, app, environment) => {
    const result = commandElement("a", "mission-link registry-workbench-link", title);
    const query = new URLSearchParams({ application: app.id });
    if (environment) query.set("environment", environment);
    const target = projectWorkspaceHash(scope.organization, project.id, section);
    result.href = section === "repositories" && !environment ? target : `${target}?${query}`;
    return result;
  };
  let selected = invalidQuery ? undefined : query ? records.find(app => app.id === requested)
    : (records.find(app => app.id === preferredApplication) ?? records[0]);
  let environment = selected?.environments.includes(requestedEnvironment) ? requestedEnvironment : undefined;
  const appButtons = new Map();
  const selectTarget = (app, target) => {
    const parameters = new URLSearchParams({ application: app.id });
    if (target) parameters.set("environment", target);
    location.hash = `${projectWorkspaceHash(scope.organization, project.id, scope.section)}?${parameters}`;
  };

  const fact = (facts, label, value) => {
    facts.append(commandElement("dt", "", label), commandElement("dd", "", value));
  };
  const openSelection = (app, target, unavailableTarget = false) => {
    selected = app;
    environment = target;
    for (const [id, button] of appButtons) button.setAttribute("aria-pressed", String(id === selected?.id));
    targetBody.replaceChildren();
    inspectorBody.replaceChildren();
    if (!selected) {
      targetBody.append(commandElement("p", "", "This application is unavailable in the current registry. Select an application to continue."));
      return;
    }
    for (const id of selected.environments) {
      const targetCard = commandElement("div", "registry-workbench-environment");
      const row = commandElement("div", "registry-workbench-environment-head");
      const targetName = commandElement("strong", "", id);
      row.append(targetName, commandElement("small", "", "Registered"));
      targetCard.append(row);
      if (environmentsView) {
        const select = link(`Inspect ${id}`, "environments", app, id);
        if (id === environment) select.setAttribute("aria-current", "location");
        targetCard.append(select);
      } else {
        targetCard.append(link("Open environment", "environments", selected, id));
      }
      targetBody.append(targetCard);
    }
    if (!selected.environments.length) targetBody.append(commandElement("p", "", "No environments registered for this application."));
    if (unavailableTarget) inspectorBody.append(commandElement("p", "", "This environment is unavailable. Select a registered environment to continue."));
    if (unavailableTarget) return;
    const selectedName = commandElement("strong", "registry-workbench-selected", environmentsView && environment ? environment : selected.name);
    selectedName.dataset.registrySelected = selected.id;
    const facts = commandElement("dl", "registry-workbench-facts");
    fact(facts, "Application ID", selected.id);
    fact(facts, "Project access", project.role);
    fact(facts, "Registered repository", selected.sourceRepository || "None recorded");
    if (environment) fact(facts, "Workload inspection", selected.inspectionEnvironment === environment ? "Available on demand" : "No inspection binding recorded");
    inspectorBody.append(selectedName, facts);
    if (!environmentsView) {
      const actions = commandElement("div", "registry-workbench-actions");
      const singleEnvironment = selected.environments.length === 1 ? selected.environments[0] : undefined;
      actions.append(link("Repository connections", "repositories", selected, singleEnvironment), link("Environments", "environments", selected));
      inspectorBody.append(actions);
    }
    if (environmentsView && !unavailableTarget) {
      const operational = commandElement("ul", "registry-workbench-operations");
      operational.setAttribute("aria-label", "Environment configuration and registration");
      const record = renderApplication(selected, environment);
      const environmentEditor = record.querySelector("[data-company-environment-editor]");
      if (environmentEditor) toolbar.append(openEditor("Add environment", environmentEditor));
      operational.append(record);
      inspectorBody.append(operational);
    }
  };

  for (const app of records) {
    if (appSelect) {
      const option = commandElement("option", "", app.name);
      option.value = app.id;
      appSelect.append(option);
      continue;
    }
    const button = commandElement("button", "registry-workbench-choice");
    button.append(commandElement("strong", "", app.name), commandElement("small", "", `${app.environments.length} ${app.environments.length === 1 ? "environment" : "environments"}`));
    button.addEventListener("click", () => selectTarget(app));
    appButtons.set(app.id, button);
    choices.append(button);
  }
  if (appSelect) {
    const label = commandElement("label", "", "Application");
    label.append(appSelect);
    appSelect.value = selected?.id ?? "";
    appSelect.addEventListener("change", () => {
      const app = records.find(record => record.id === appSelect.value);
      if (app) selectTarget(app, app.environments[0]);
    });
    toolbar.append(label);
    item.append(toolbar);
  } else {
    inventory.panel.append(choices);
    grid.append(inventory.panel);
  }
  targets.panel.append(targetBody);
  inspector.panel.append(inspectorBody);
  grid.append(targets.panel, inspector.panel);
  item.append(grid);
  openSelection(selected, environment ?? (environmentsView && !query?.has("environment") ? selected?.environments[0] : undefined),
    Boolean(requestedEnvironment && !environment));
  return item;
}

function renderProject(project, registryPath, revision, pendingRelease, focused = false) {
  const row = document.createElement("li");
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  const name = document.createElement("strong");
  const role = document.createElement("span");
  const message = document.createElement("p");
  const apps = document.createElement("ul");
  const retry = document.createElement("button");
  const applicationsPath = `${registryPath}/${encodeURIComponent(project.id)}/applications`;
  const scope = focused ? projectWorkspaceRoute() : null;
  const route = location.hash;
  name.textContent = project.name;
  role.textContent = `${project.id} · ${project.role}`;
  message.setAttribute("role", "status");
  summary.append(name, role);
  details.append(summary, message, apps);
  row.append(details);
  if (focused) {
    summary.hidden = true;
    details.open = true;
    retry.type = "button";
    retry.className = "plain-button";
    retry.textContent = "Retry applications";
    retry.hidden = true;
    retry.addEventListener("click", () => void loadApplications());
    details.append(retry);
  } else if (focusedProjectsReady) {
    const open = document.createElement("a");
    open.href = projectWorkspaceHash(organizationControl.value, project.id);
    open.className = "mission-link project-workspace-link";
    open.dataset.projectOpen = project.id;
    open.textContent = "Open workspace";
    open.setAttribute("aria-label", `Open ${project.name} workspace`);
    open.addEventListener("click", event => {
      if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
        rememberProjectTrigger(organizationControl.value, project.id);
      }
    });
    if (registryWorkbenchReady) {
      const destinations = [["applications", "Open registry"], ["environments", "Open environments"]];
      if (configurationWorkbenchReady) destinations.push(["configuration", "Open configuration"]);
      for (const [section, label] of destinations) {
        const destination = commandElement("a", `mission-link registry-directory-link registry-directory-${section}`, label);
        destination.href = projectWorkspaceHash(organizationControl.value, project.id, section);
        destination.setAttribute("aria-label", `${label} for ${project.name}`);
        row.prepend(destination);
      }
    }
    row.prepend(open);
  }
  function renderApplication(app, selectedEnvironment) {
    const item = document.createElement("li");
    if (focused && commandReady) item.dataset.applicationRecord = app.id;
    const label = document.createElement("strong");
    const targets = document.createElement("span");
    label.textContent = app.name;
    targets.textContent = `${app.id} · Environments: ${app.environments.join(", ")}`;
    item.append(label, targets);
    if (app.sourceRepository) {
      const source = document.createElement("p");
      source.dataset.missionFeature = "registry";
      source.textContent = `Registered repository · ${app.sourceRepository}`;
      item.append(source);
    }
    if (app.sourceRepository || (focused && catalogReady && app.environments.length)) {
      item.append(repositoryBindingPanel(app, applicationsPath, revision));
    }
    const configuration = document.createElement("div");
    configuration.className = "environment-settings";
    configuration.dataset.missionFeature = "configuration";
    const shownEnvironments = typeof selectedEnvironment === "string" ? [selectedEnvironment] : app.environments;
    const settings = new Map(shownEnvironments.map(environment => [
      environment, environmentConfiguration(app, environment, applicationsPath, revision, project.role === "owner")
    ]));
    configuration.append(...Array.from(settings.values(), result => result.details));
    item.append(configuration);
    if (app.inspectionEnvironment && settings.has(app.inspectionEnvironment)) {
      item.append(workloadInspection(app, applicationsPath, revision, settings.get(app.inspectionEnvironment), {
        organization: organizationControl.value,
        project: project.id,
        application: app.id,
        environment: app.inspectionEnvironment,
        label: app.name + " · " + app.inspectionEnvironment,
        canReadReleases: releaseInventoryReady && app.releaseInventoryEnvironment === app.inspectionEnvironment
      }));
    } else if (missionHeading) {
      const unavailable = document.createElement("p");
      unavailable.dataset.missionFeature = "observation";
      unavailable.textContent = "No workload inspection is bound to this application.";
      item.append(unavailable);
    }
    if (releaseInventoryReady && app.releaseInventoryEnvironment && settings.has(app.releaseInventoryEnvironment)) {
      item.append(workloadReleaseInventory(app, applicationsPath, revision, settings.get(app.releaseInventoryEnvironment)));
    }
    const template = find("#environment-editor");
    if (template && project.role === "owner") {
      const editor = template.content.firstElementChild.cloneNode(true);
      editor.dataset.missionFeature = "registry";
      editor.dataset.companyEnvironmentEditor = "";
      editor.querySelector("[data-application-label]").textContent = `for ${app.name}`;
      wireEditor(editor, async ({ environment }, current) => {
        const { id, name, kind, sourceRepository } = app;
        await saveApplication({ id, name, kind, sourceRepository: sourceRepository ?? "", environment }, current);
      });
      item.append(editor);
    }
    return item;
  }

  async function saveApplication(values, current, focusCurrent) {
    const saved = await requestJson(`/api/cloud/v1${applicationsPath}`, "POST", values);
    if (!current()) return;
    await loadApplications(`Application saved: ${saved.name}. Environment: ${values.environment}.`,
      saved.id, undefined, focusCurrent);
  }

  const template = find("#application-editor");
  const registrationOrganization = activeOrganization();
  const applicationEditor = template && registrationOrganization && project.role === "owner"
    ? template.content.firstElementChild.cloneNode(true) : null;
  if (applicationEditor) {
    applicationEditor.hidden = true;
    applicationEditor.dataset.missionFeature = "registry";
    applicationEditor.querySelector("button[type='submit']").textContent = "Review registration";
    if (registryWorkbenchReady && scope?.section === "applications") {
      applicationEditor.querySelector("summary").textContent = "Register application";
    }
    wireEditor(applicationEditor, saveApplication, {
      organization: registrationOrganization.name,
      company: `${project.name} · ${project.id}`,
      current: () => !workspaceClosed && revision === projectRevision &&
        organizationControl.value === registrationOrganization.id
    });
    details.append(applicationEditor);
  }

  let applicationRevision = 0;
  async function loadApplications(announcement = "", appId, releaseTarget, focusCurrent = () => true) {
    if (revision !== projectRevision || (focused && route !== location.hash)) return;
    const read = ++applicationRevision;
    const stillCurrent = () => revision === projectRevision && read === applicationRevision &&
      (!focused || route === location.hash);
    if (applicationEditor) applicationEditor.hidden = true;
    if (attentionScope?.project === project.id) clearObservedAttention();
    if (focused) retry.hidden = true;
    if (focused && commandReady) {
      mapProject = undefined;
      showEnvironmentChoices();
      clearCommandActivity();
      paintAtlas(activeOrganization(), [], registryPath, revision, project);
      atlasStatus.textContent = "Loading applications…";
    }
    apps.replaceChildren();
    message.textContent = "Loading applications…";
    try {
      const records = await readRegistryList(applicationsPath);
      if (!stillCurrent()) return;
      const reviewingRepository = scope?.section === "repositories";
      const reviewingDeployments = scope?.section === "deployments";
      const inspectingCompute = scope?.section === "infrastructure";
      const observingWorkload = serviceWorkbenchReady && scope?.section === "observability";
      const comparingConfiguration = configurationWorkbenchReady && scope?.section === "configuration";
      const registryWorkbench = registryWorkbenchReady && ["applications", "environments"].includes(scope?.section);
      const items = reviewingRepository
        ? [repositoryReviewItem(records, applicationsPath, scope, revision)]
        : reviewingDeployments
          ? [deploymentEvidenceItem(records, applicationsPath, scope, revision)]
          : inspectingCompute
            ? [computeWorkbenchItem(records, applicationsPath, scope, revision, project.name)]
            : observingWorkload
              ? [observabilityWorkbenchItem(records, applicationsPath, scope, revision)]
              : comparingConfiguration
                ? [configurationWorkbenchItem(records, applicationsPath, scope, revision, project.role === "owner")]
                : registryWorkbench
                  ? [registryWorkbenchItem(records, project, scope, renderApplication, appId, applicationEditor)]
                  : records.map(renderApplication);
      apps.replaceChildren(...items);
      if (commandReady && privatePreviewPanel && scope?.section === "overview" && project.role === "owner" && scope.project === project.id) {
        const configured = records.some(hasPrivatePreview);
        if (!records.length || configured) {
          commandSetup.dataset.previewTarget = projectWorkspaceHash(scope.organization, project.id, "preview-setup");
          commandSetup.textContent = railSetup.textContent = configured ? "View Private Preview" : "Set up first application";
          commandSetup.hidden = false;
        }
      }
      if (focused && commandReady) {
        mapProject = { organization: activeOrganization(), path: registryPath, revision, project, applications: records };
        showEnvironmentChoices(records);
        const selection = commercialReady && scope?.section === "overview" && environmentTarget();
        if (selection) paintEnvironmentAtlas(selection);
        else paintAtlas(mapProject.organization, [], registryPath, revision, project, records);
        if (commercialReady && scope?.registeredTarget) {
          const admitted = Boolean(commercialSelection(scope.registeredTarget, records)) &&
            (!commercialPairSections.has(scope.section) || scope.registeredTarget.has("environment"));
          if (admitted) rememberCommercialRoute(scope);
          settleCommercialRestore(admitted);
        }
        if (catalogReady) {
          const environments = records.reduce((total, app) => total + app.environments.length, 0);
          companyStatus.textContent = commercialReady && scope?.section === "overview" && scope.registeredTarget &&
            (!scope.registeredTarget.has("environment") || !commercialSelection(scope.registeredTarget, records))
            ? "The linked application or environment is unavailable. Select an authorized environment." : dashboard && focused.section === "overview" ? "" : records.length ? `${records.length} registered ${records.length === 1 ? "application" : "applications"} · ${environments} registered ${environments === 1 ? "environment" : "environments"}`
            : "No applications or environments registered for this company.";
        }
      }
      resetEditor(applicationEditor);
      if (applicationEditor) applicationEditor.hidden = false;
      message.textContent = announcement || (items.length || records.length ? "" : "No applications registered.");
      if (releaseTarget && details.open && isReleaseNavigationCurrent(releaseTarget)) {
        const index = records.findIndex(app => app.id === releaseTarget.application &&
          app.releaseInventoryEnvironment === releaseTarget.environment);
        const control = items[index]?.querySelector('[data-mission-feature="release-inventory"] button');
        if (!control || control.hidden) {
          message.textContent = "Release evidence is unavailable in your current scope.";
        } else if (document.activeElement === missionHeading) {
          control.focus();
        }
      }
      const selectedRecord = registryWorkbench && appId ? items[0]?.querySelector("[data-registry-selected]") : undefined;
      const target = registryWorkbench ? (selectedRecord?.dataset.registrySelected === appId ? selectedRecord : undefined)
        : items[records.findIndex(app => app.id === appId)]?.querySelector("strong");
      if (target && details.open && focusCurrent()) {
        target.tabIndex = -1;
        target.focus();
      }
    } catch (error) {
      if (!stillCurrent()) return;
      apps.replaceChildren();
      if (error.status === 401) {
        clearWorkspace();
        location.replace("/sign-in");
      } else {
        const denied = error.status === 403 || error.status === 404;
        if (focused && denied) {
          resetProjectSetup();
          showCompanyDashboard();
          if (commandReady) {
            [...activeProject.options].find(option => option.value === project.id)?.remove();
            activeProject.value = "";
            activeProject.disabled = activeProject.options.length < 2;
            dashboard?.presence.denyProject(focused.organization, project.id);
            refreshDashboardScope();
            resetDashboardInspector();
            clearCommandActivity();
            showEnvironmentChoices();
            paintAtlas();
            commandSetup.hidden = true;
          }
          settleCommercialRestore(false);
          missionHeading.textContent = "Company dashboard";
          document.title = "Company dashboard · PAIGE Cloud";
          projectList.replaceChildren();
          projectStatus.textContent = "This project is unavailable in your account.";
          return;
        }
        message.textContent = denied ? "This project is no longer available to you."
          : focused ? "Applications could not be loaded."
          : `${announcement ? announcement + " " : ""}Applications are unavailable. Close and reopen the project to reload the list.`;
        if (focused) retry.hidden = denied;
        if (focused && commandReady) atlasStatus.textContent = message.textContent;
        if (focused && catalogReady) companyStatus.textContent = message.textContent;
        if (focused && topologyReady) {
          find("[data-atlas-count]").textContent = "Inventory unavailable";
          atlasRetry.hidden = false;
          atlasRetry.onclick = () => void loadApplications();
          mapLegend.textContent = "Registry read failed";
        }
      }
    }
  }
  details.addEventListener("toggle", () => {
    const releaseTarget = pendingRelease;
    pendingRelease = undefined;
    if (details.open) void loadApplications("", undefined, releaseTarget);
  });
  return row;
}

function showMissionScope(organization, message, action = "") {
  const overview = find("[data-mission-overview]");
  const scope = find("[data-mission-scope]");
  const attention = find("[data-mission-attention]");
  if (!scope || !attention) return;
  scope.hidden = !organization;
  scope.textContent = organization?.name ?? "";
  attention.textContent = message;
  const link = find("[data-mission-action]");
  link.hidden = !action;
  if (action) {
    link.href = organization ? "#projects" : "#organization";
    link.textContent = action;
  }
  const projectLink = find("[data-mission-projects]");
  projectLink.hidden = true;
  find("[data-mission-coverage]").textContent = organization
    ? "Select a project to view its registered environments and available workload checks."
    : "An organization is required to register projects and environments.";
  if (overview) overview.hidden = false;
}

async function loadProjects(openProject, announcement = "", releaseTarget, atlasTarget, focused = projectWorkspaceRoute()) {
  const revision = ++projectRevision;
  const route = location.hash;
  mapProject = undefined;
  clearObservedAttention();
  clearCommandActivity();
  showWorkspaceChoices();
  showEnvironmentChoices();
  showCompanyDashboard();
  if (privatePreviewPanel) privatePreviewPanel.hidden = true;
  if (commandReady) {
    commandSetup.hidden = true;
    commandSetup.textContent = "Set up an app";
    delete commandSetup.dataset.previewTarget;
  }
  if (catalogReady) railSetup.textContent = "Choose a project";
  const focusWasInSetup = setupPanel?.contains(document.activeElement);
  if (focused) {
    const heading = projectWorkspaceHeading(focused.section);
    missionHeading.textContent = heading;
    document.title = `${heading} · PAIGE Cloud`;
    if (focusWasInSetup) missionHeading.focus();
  }
  resetProjectSetup();
  const organization = organizationControl.value;
  const selected = activeOrganization();
  renderCompanyDirectory();
  paintAtlas(focused && catalogReady ? undefined : selected);
  resetEditor(projectEditor);
  resetEditor(organizationEditor, selected?.name);
  if (organizationEditor) {
    organizationEditor.hidden = selected?.role !== "owner";
    organizationEditor.querySelector("input").defaultValue = selected?.name ?? "";
  }
  if (projectEditor) projectEditor.hidden = true;
  projectList.replaceChildren();
  projectRetry.hidden = true;
  find("#projects").hidden = !organization && !focused;
  find("[data-project-link]").hidden = !organization;
  showMissionScope(selected, selected ? "Checking projects in this organization…" : "Create an organization to get started.",
    selected ? "" : "Set up organization");
  if (focused && focused.organization !== organization) {
    settleCommercialRestore(false);
    if (commandReady) paintAtlas();
    projectStatus.textContent = "This project is unavailable in your account.";
    return;
  }
  if (!organization) return;
  const path = `/organizations/${encodeURIComponent(organization)}/projects`;
  projectStatus.textContent = "Loading projects…";
  try {
    const projects = await readRegistryList(path);
    if (revision !== projectRevision || (focused && route !== location.hash)) return;
    dashboard?.presence.acceptRegistry(organization, projects);
    showWorkspaceChoices(projects, focused?.project);
    renderCompanyDirectory(projects);
    if (focused) {
      const project = projects.find(entry => entry.id === focused.project);
      if (!project) {
        settleCommercialRestore(false);
        if (commandReady) paintAtlas();
        projectStatus.textContent = "This project is unavailable in your account.";
        return;
      }
      const heading = projectWorkspaceHeading(focused.section, project.name);
      missionHeading.textContent = heading;
      if (topologyReady) find("[data-mission-scope]").textContent = `${selected.name} / ${project.name}`;
      document.title = focused.section === "overview" ? `${project.name} · PAIGE Cloud` : `${heading} · ${project.name} · PAIGE Cloud`;
      const accountLink = find("[data-mission-account]");
      if (accountLink) accountLink.href = scopeNavigationHref("account", focused);
      showCompanyDashboard(focused, "Checking registered applications and environments…");
      projectStatus.textContent = "";
      if (commercialReady && !focused.registeredTarget && focused.section !== "preview-setup") {
        rememberCommercialRoute(focused);
        settleCommercialRestore(true);
      }
      if (commercialReady && (commercialFamilies.has(focused.section) ||
          (serviceWorkbenchReady && focused.section === "security"))) {
        let selection;
        if (focused.registeredTarget) {
          const apps = await readRegistryList(path + "/" + encodeURIComponent(project.id) + "/applications");
          if (revision !== projectRevision || route !== location.hash) return;
          selection = commercialSelection(focused.registeredTarget, apps);
          if (!selection) {
            companyStatus.textContent = "This application or environment is unavailable in the current project.";
            find("#projects").hidden = true;
            settleCommercialRestore(false);
            return;
          }
          rememberCommercialRoute(focused);
          settleCommercialRestore(true);
        }
        showServiceView(focused.section, selected, project, selection);
        companyStatus.textContent = "";
        find("#projects").hidden = true;
        return;
      }
      if (focused.section === "developer") {
        companyStatus.textContent = "";
        find("#projects").hidden = true;
        setDeveloperScope(focused);
        developerPage.hidden = false;
        void loadDeveloperReference();
        return;
      }
      if (focused.section === "preview-setup") {
        companyStatus.textContent = "";
        if (project.role !== "owner") {
          projectStatus.textContent = "Only a company owner can set up its first application.";
          return;
        }
        openPrivatePreviewSetup(selected, project, path, revision);
        return;
      }
      const unavailable = topologyReady && unavailablePages.get(focused.section);
      if (unavailable) {
        showServiceView(focused.section, selected, project);
        companyStatus.textContent = "";
        return;
      }
      if (commandReady) paintAtlas(selected, [], path, revision, project);
      projectList.replaceChildren(renderProject(project, path, revision, undefined, true));
      if (project.role === "owner" && focused.section === "overview") openProjectSetup(project, selected, path);
      if (commandReady) commandSetup.hidden = setupPanel.hidden;
      if (catalogReady && !setupPanel.hidden) railSetup.textContent = "Set up an app";
      return;
    }
    const rows = projects.map(project => renderProject(project, path, revision,
      project.id === openProject ? releaseTarget : undefined));
    projectList.replaceChildren(...rows);
    paintAtlas(selected, projects, path, revision);
    restoreProjectTrigger();
    if (atlasReady && announcement) atlasStatus.textContent = announcement;
    projectStatus.textContent = announcement || (projects.length ? "" : "No projects are available in this organization.");
    showMissionScope(selected, projects.length
      ? "Workload checks run on demand. Open Infrastructure to check an environment."
      : "There are no projects available in this organization.",
    projects.length ? "" : "Open projects");
    const healthCoverage = find("[data-mission-coverage]");
    if (healthCoverage && projects.length) {
      healthCoverage.textContent = `${projects.length} ${projects.length === 1 ? "project" : "projects"} accessible in this organization. Environment and health evidence is scoped to each application.`;
      find("[data-mission-projects]").hidden = false;
    }
    if (projectEditor && selected?.role === "owner") {
      projectEditor.querySelector("[data-project-scope]").textContent = `Organization: ${selected.name}`;
      projectEditor.hidden = false;
    }
    const target = rows[projects.findIndex(project => project.id === openProject)]?.querySelector("details");
    if (releaseTarget && !isReleaseNavigationCurrent(releaseTarget)) return;
    if (atlasTarget && (atlasTarget.routeRevision !== missionRouteRevision || location.hash !== "#projects" ||
        atlasTarget.organization !== organizationControl.value)) return;
    if (target) {
      target.open = true;
      if (!releaseTarget && (!atlasTarget || document.activeElement === missionHeading)) target.querySelector("summary").focus();
    } else if (releaseTarget) {
      projectStatus.textContent = "Release evidence is unavailable in your current scope.";
    }
  } catch (error) {
    if (revision !== projectRevision || (focused && route !== location.hash)) return;
    if (error.status === 401) {
      clearWorkspace();
      location.replace("/sign-in");
    } else {
      const denied = error.status === 403 || error.status === 404;
      if (denied) {
        dashboard?.presence.denyOrganization(organization);
        settleCommercialRestore(false);
      }
      if (denied && commandReady) paintAtlas();
      projectStatus.textContent = denied ? "This organization is no longer available to you."
        : `${announcement ? announcement + " " : ""}Projects are temporarily unavailable.`;
      projectRetry.hidden = denied;
      if (atlasReady) atlasStatus.textContent = "Projects are unavailable for this organization.";
      showMissionScope(selected, denied
        ? "This organization is no longer available to you."
        : "The project registry could not be reached. Retry from Projects.", denied ? "" : "Open projects");
      const coverage = find("[data-mission-coverage]");
      if (coverage) coverage.textContent = "Environment coverage is unavailable for this organization.";
    }
  }
}

function renderOrganizations(records, selectedId) {
  if (workspaceClosed) return;
  organizations = records;
  const organizationList = find("[data-organizations]");
  find('[data-account-form="organization"]').hidden = organizations.length > 0;
  // The authenticated HTML and static script can be cached and rolled back independently.
  organizationList.hidden = Boolean(organizationControl);
  if (!organizationControl) {
    organizationList.replaceChildren(...organizations.map(organization => {
      const item = document.createElement("li");
      const label = document.createElement("strong");
      const role = document.createElement("span");
      label.textContent = organization.name;
      role.textContent = organization.role;
      item.append(label, role);
      return item;
    }));
    return;
  }
  organizationControl.replaceChildren(...organizations.map(organization =>
    new Option(organization.name, organization.id)));
  if (selectedId) organizationControl.value = selectedId;
  find("[data-organization-picker]").hidden = !organizations.length;
  if (!find("[data-account-content]").hidden && workspace.dataset.missionView === "organization") void loadWorkspaceAccess();
  if (!projectWorkspaceRoute()) void loadProjects();
}

organizationControl?.addEventListener("change", () => {
  dashboard?.presence.sync();
  resetDashboardInspector();
  if (workspace.dataset.missionView === "organization") void loadWorkspaceAccess();
  if (serviceWorkbenchReady && unavailablePages.has(workspace.dataset.missionView)) {
    showServiceView(workspace.dataset.missionView, activeOrganization());
  }
  if (projectWorkspaceRoute()) {
    ++projectRevision;
    previousProjectTrigger = undefined;
    resetProjectSetup();
    if (commandReady) {
      showWorkspaceChoices();
      showEnvironmentChoices();
      showCompanyDashboard();
      renderCompanyDirectory();
      clearCommandActivity();
      clearObservedAttention();
      paintAtlas();
      commandSetup.hidden = true;
    }
    projectList.replaceChildren();
    missionHeading.textContent = "Mission Control";
    projectStatus.textContent = "Switching organization…";
    location.hash = commandReady ? "overview" : "projects";
  } else {
    void loadProjects();
  }
});
projectRetry?.addEventListener("click", () => {
  const heading = find("#projects-heading");
  heading.tabIndex = -1;
  heading.focus();
  void loadProjects();
});

async function showWorkspace() {
  const account = await readAccount();
  if (!account || workspaceClosed) return;
  initializeDeliveryRecovery(account.number);
  find("[data-account-number]").textContent = account.number;
  find("[data-account-email]").textContent = account.email;
  if (commercialReady) {
    commercialAccount = account.number;
    const saved = commercialPreference();
    const last = !location.hash && saved.restore && companyReturn(saved.last);
    if (last && last.section !== "preview-setup" && account.organizations.some(organization => organization.id === last.organization)) {
      pendingCommercialRestore = saved.last;
      history.replaceState(null, "", saved.last);
    }
  }
  renderOrganizations(account.organizations);
  if (developerReady) developerLink.dataset.missionRoute = "developer";
  renderMissionRoute();
  if (missionViewsReady) {
    for (const link of document.querySelectorAll("[data-mission-route]:not([data-project-link])")) link.hidden = false;
  }
  find("[data-account-content]").hidden = false;
  if (commandReady) commandScope.hidden = false;
  setMissionMenu(false);
  status.textContent = "";
}

find('[data-account-form="organization"]')?.addEventListener("submit", event => {
  event.preventDefault();
  const name = event.currentTarget.elements.name.value;
  run(event.submitter, async () => {
    const organization = await request("/organizations", "POST", { name });
    renderOrganizations([organization]);
    status.textContent = "Organization created.";
    find("#organizations-heading").tabIndex = -1;
    find("#organizations-heading").focus();
  });
});

async function showProfile() {
  document.title = "Account settings · PAIGE Cloud";
  find("[data-account-heading]").textContent = "Account settings";
  status.textContent = "Checking your account…";
  const account = await readAccount();
  if (!account) return;
  find("[data-profile-email]").textContent = account.email;
  profile.elements.displayName.value = account.displayName ?? "";
  if (getComputedStyle(document.body).getPropertyValue("--account-sessions-workbench").trim() === "1") {
    document.title = "Account & sessions · PAIGE Cloud";
    find("[data-account-heading]").textContent = "Account & sessions";
    find(".account-entry").classList.add("account-session-page");
    const grid = commandElement("div", "account-profile-grid");
    const identity = commandElement("section", "profile-workbench-panel");
    const sessions = commandElement("section", "profile-workbench-panel");
    const accountNumber = commandElement("dl", "profile-workbench-facts");
    accountNumber.append(commandElement("dt", "", "Account number"), commandElement("dd", "", account.number));
    identity.append(commandElement("h2", "", "Profile"), accountNumber);
    sessions.append(commandElement("h2", "", "Current session"),
      commandElement("p", "", "You’re signed in on this browser."),
      commandElement("p", "", "Other sessions and security methods can’t be managed from this page."),
      profile.querySelector("[data-sign-out]"));
    profile.before(grid);
    identity.append(profile);
    grid.append(identity, sessions);
  }
  profile.hidden = false;
  const workspaceLink = find("[data-workspace-link]");
  function updateWorkspaceLink() {
    const options = new URLSearchParams(location.hash.slice(1));
    const hash = options.size === 1 ? options.get("return") : null;
    const origin = companyReturn(hash, true);
    const scoped = origin && account.organizations.some(organization => organization.id === origin.organization);
    workspaceLink.href = scoped ? `/mission-control${hash}` : "/mission-control";
    workspaceLink.textContent = scoped ? "Return to project workspace" : "Back to Mission Control";
  }
  updateWorkspaceLink();
  addEventListener("hashchange", updateWorkspaceLink);
  workspaceLink.hidden = false;
  status.textContent = "";
}

profile?.addEventListener("submit", event => {
  event.preventDefault();
  run(event.submitter, async () => {
    const value = await request("/account", "PATCH", { displayName: profile.elements.displayName.value });
    profile.elements.displayName.value = value.displayName ?? "";
    status.textContent = "Changes saved.";
  });
});

for (const button of document.querySelectorAll("[data-sign-out]")) {
  button.addEventListener("click", () => run(button, async () => {
    await request("/sign-out", "POST");
    clearDeliveryRecovery();
    clearWorkspace();
    sessionUpdates?.postMessage("changed");
    location.replace("/sign-in");
  }));
}

if (workspace) showWorkspace().catch(showError);
else if (location.pathname === "/account") showProfile().catch(showError);
else {
  showScreen(location.pathname);
  addEventListener("popstate", () => showScreen(location.pathname));
}
