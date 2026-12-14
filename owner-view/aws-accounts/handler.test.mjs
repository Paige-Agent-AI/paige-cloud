import assert from "node:assert/strict";
import test from "node:test";
import { createAccountHandler } from "./handler.mjs";
import { createHash, createHmac } from "node:crypto";
import { createGitHubDeliveryAuthorization, githubDeliverySetupPath, githubDeliveryCallbackPath } from "./github-delivery-authorization.mjs";
import { createGitHubRepositoryInstallationRecords } from "./github-repository-installation-records.mjs";
import { createGitHubDeploymentEvents, githubDeploymentWebhookPath } from "./github-deployment-events.mjs";
import { createRecoveringGitHubDeploymentPorts } from "./github-deployment-aws.mjs";
import { createProductionDeploymentClient, createProductionDeploymentWorker } from "./production-deployment-worker.mjs";

const origin = "https://cloud.example.test";
const allowedEmails = ["a@example.test", "b@example.test"];
const tokens = ["access.a.test", "access.b.test"];
const ids = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"];
const cookie = token => "__Host-paige_cloud_session=" + token;
const authError = name => Object.assign(new Error("private provider diagnostic"), { name });
const password = "synthetic-passphrase-for-tests";
const defaultEdgeKey = "test-only-default-edge-key-with-thirty-two-characters";

function event(method, route, { token, body, from = origin, network = "192.0.2.8" } = {}) {
  return {
    rawPath: "/api/cloud/auth" + route,
    requestContext: { http: { method } },
    headers: { origin: from, "content-type": "application/json", "x-paige-cloud-edge": defaultEdgeKey,
      "x-paige-viewer-ip": network },
    cookies: token ? [cookie(token)] : [],
    body: body === undefined ? undefined : JSON.stringify(body)
  };
}

function fixture(overrides = {}) {
  const calls = [];
  const active = new Map();
  const registered = new Map();
  const verified = new Set();
  for (const [i, email] of allowedEmails.entries()) {
    active.set(tokens[i], { issuer: "test-issuer", subject: String(i), email });
  }
  const store = new Map();
  const recordLookups = [];
  const identity = {
    async signUp(email) {
      calls.push(["signUp", email]);
      registered.set(email, true);
    },
    async confirmSignUp(email, code) {
      if (!registered.has(email) || code !== "123456" || verified.has(email)) throw authError("CodeMismatchException");
      verified.add(email);
    },
    async resendCode(email) { calls.push(["resendCode", email]); },
    async signIn(email) {
      if (!verified.has(email)) throw authError("UserNotConfirmedException");
      return { token: tokens[allowedEmails.indexOf(email)], lifetimeSeconds: 900 };
    },
    async verify(token) { return active.get(token) ?? null; },
    async signOut(token) { active.delete(token); },
    async startRecovery(email) { calls.push(["startRecovery", email]); },
    async finishRecovery(email, code) {
      if (code !== "654321") throw authError("ExpiredCodeException");
      calls.push(["finishRecovery", email]);
    },
    ...overrides.identity
  };
  const records = {
    async reserveAccountEmail() { return true; },
    async recordIdentity(user) {
      const actor = "actor-" + user.subject;
      if (!store.has(actor)) store.set(actor, { email: user.email, displayName: null, organizations: [] });
      return actor;
    },
    async findIdentity(user) {
      recordLookups.push(user.subject);
      const actor = "actor-" + user.subject;
      return store.has(actor) ? actor : null;
    },
    async accountDetails(actor) { return store.get(actor); },
    async updateDisplayName(actor, displayName) {
      const account = store.get(actor);
      account.displayName = displayName;
      return account;
    },
    async onboardOrganization(actor, name) {
      const organization = { id: ids[Number(actor.slice(-1))], role: "owner", name };
      store.get(actor).organizations.push(organization);
      return organization;
    },
    async organizationDetails(actor, id) { return store.get(actor).organizations.find(org => org.id === id); },
    ...overrides.records
  };
  const handle = createAccountHandler({ origin, evaluatorEmails: allowedEmails, identity, records, edgeKey: defaultEdgeKey, ...overrides.config });
  const request = (method, route, options) => handle(event(method, route, options));
  async function register(email) {
    assert.equal((await request("POST", "/sign-up", { body: { email, password } })).statusCode, 202);
    assert.equal((await request("POST", "/verify-email", { body: { email, code: "123456", password } })).statusCode, 204);
    return request("POST", "/sign-in", { body: { email, password } });
  }
  return { handle, request, register, calls, recordLookups };
}

test("authenticator continuation only opens a session after provider verification", async () => {
  const signIns = [];
  const { request } = fixture({ identity: {
    async signIn(email, enteredPassword, code) {
      signIns.push({ email, enteredPassword, code });
      if (!code) return { challenge: "authenticator_code" };
      if (code !== "123456") throw authError("CodeMismatchException");
      return { token: tokens[0], lifetimeSeconds: 900 };
    }
  } });
  const email = allowedEmails[0];
  const submit = (code, options) => request("POST", "/sign-in", {
    body: { email, password, ...(code === undefined ? {} : { code }) }, ...options
  });
  const started = await submit();
  assert.equal(started.statusCode, 409);
  assert.deepEqual(JSON.parse(started.body), { error: "authenticator_required" });
  assert.equal(started.cookies, undefined);
  assert.equal((await request("GET", "/account")).statusCode, 401);
  assert.equal((await submit("123456", { from: "https://untrusted.example.test" })).statusCode, 403);
  assert.equal((await submit("invalid")).statusCode, 400);
  assert.equal(signIns.length, 1);
  assert.deepEqual(JSON.parse((await submit("000000")).body), { error: "invalid_code" });
  const completed = await submit("123456");
  assert.equal(completed.statusCode, 204);
  assert.match(completed.cookies[0], /HttpOnly/);
  assert.equal((await request("GET", "/account", { token: tokens[0] })).statusCode, 200);
  assert.deepEqual(signIns.map(entry => entry.code), [undefined, "000000", "123456"]);
});

test("authenticator validation denies a verified token for a different account", async () => {
  const { request } = fixture({ identity: {
    async signIn() { return { token: tokens[1], lifetimeSeconds: 900 }; }
  } });
  const response = await request("POST", "/sign-in", { body: { email: allowedEmails[0], password, code: "123456" } });
  assert.equal(response.statusCode, 503);
  assert.equal(response.cookies, undefined);
});

test("a registered production application uses the existing signup and host-only session flow", async () => {
  const app = "https://shop.customer.com";
  const other = "https://other.customer.com";
  const reads = [];
  const { handle, calls } = fixture({ config: { enrollmentMode: "public", hostedAccountOrigins: [app],
    async readHostedApplication(selection) {
      reads.push(selection);
      return { statusCode: 200, headers: { "cache-control": "private, no-store" }, body: "fixture app" };
    }
  } });
  const email = allowedEmails[0];
  const send = async (method, route, options) => {
    const e = event(method, route, { from: app, ...options });
    e.headers["x-paige-cloud-hosted-origin"] = app;
    return handle(e);
  };
  const readApp = (path, token) => {
    const e = event("GET", "/session", { token });
    e.rawPath = path;
    e.headers["x-paige-cloud-hosted-origin"] = app;
    return handle(e);
  };

  assert.equal((await send("GET", "/session")).statusCode, 401);
  assert.equal((await readApp("/app/new")).headers.location, "/sign-in");
  assert.equal((await readApp("/app/assets/main.js")).statusCode, 401);
  assert.deepEqual(reads, []);
  assert.equal((await send("POST", "/sign-up", { from: other, body: { email } })).statusCode, 403);
  assert.equal(calls.length, 0);
  assert.equal((await send("POST", "/sign-up", { body: { email } })).statusCode, 202);
  assert.equal((await send("POST", "/verify-email", { body: { email, code: "000000", password } })).statusCode, 400);
  assert.equal((await send("POST", "/verify-email", { body: { email, code: "123456", password } })).statusCode, 204);
  const session = await send("POST", "/sign-in", { body: { email, password } });
  assert.equal(session.statusCode, 204);
  assert.match(session.cookies[0], /^__Host-paige_cloud_session=[^;]+; Path=\/; Secure; HttpOnly; SameSite=Lax;/);
  assert.doesNotMatch(session.cookies[0], /Domain=/i);
  const ready = await send("GET", "/session", { token: tokens[0] });
  assert.equal(ready.statusCode, 204);
  assert.equal(ready.body, "");
  assert.equal(ready.headers["cache-control"], "no-store");
  assert.equal((await readApp("/app/new", tokens[0])).body, "fixture app");
  assert.equal((await readApp("/app/assets/main.js", tokens[0])).statusCode, 200);
  assert.equal((await readApp("/app/assets/../account", tokens[0])).statusCode, 404);
  assert.deepEqual(reads, [
    { origin: app, actor: "actor-0", path: "/app/index.html", method: "GET" },
    { origin: app, actor: "actor-0", path: "/app/assets/main.js", method: "GET" },
  ]);
  assert.equal((await send("GET", "/account", { token: tokens[0] })).statusCode, 404);
  assert.equal((await send("POST", "/organizations", { token: tokens[0], body: { name: "Outside the app" } })).statusCode, 404);
  assert.equal((await send("POST", "/sign-out", { token: tokens[0] })).statusCode, 204);
  assert.equal((await send("GET", "/session", { token: tokens[0] })).statusCode, 401);
  assert.equal((await readApp("/app/assets/main.js", tokens[0])).statusCode, 401);
  assert.equal((await handle(event("GET", "/session"))).statusCode, 404);

  const copied = event("POST", "/sign-up", { from: other, body: { email } });
  copied.headers["x-paige-cloud-hosted-origin"] = other;
  assert.equal((await handle(copied)).statusCode, 404);
  copied.headers["x-paige-cloud-hosted-origin"] = app;
  copied.headers["x-paige-cloud-edge"] = "wrong";
  assert.equal((await handle(copied)).statusCode, 403);
  assert.deepEqual(calls, [["signUp", email]]);
});

test("the production Conversation subject uses the incumbent Accounts session and current application access", async () => {
  const app = "https://shop.customer.com";
  const apiId = "a123456789";
  const account = "123456789012";
  const functionArn = "arn:aws:lambda:us-east-2:" + account + ":function:accounts";
  const authority = { apiId, origin: app, functionArn, edgeKey: "test-only-conversation-edge-credential",
    scope: { organization: ids[0], project: "project", application: "app", environment: "production" } };
  let eligible = false;
  const { handle } = fixture({
    config: { hostedAccountOrigins: [app], productionConversation: authority },
    records: { async findIdentity() { return ids[1]; },
      async registryApplications(actor, org, project) {
        assert.deepEqual([actor, org, project], [ids[1], ids[0], "project"]);
        return eligible ? [{ id: "app", environments: ["production"] }] : [];
      } },
  });
  const path = "/api/ask/v1/commands";
  const request = { type: "REQUEST", version: "2.0", rawPath: path, routeKey: "POST " + path,
    routeArn: "arn:aws:execute-api:us-east-2:" + account + ":" + apiId + "/$default/POST" + path,
    requestContext: { apiId, domainName: apiId + ".execute-api.us-east-2.amazonaws.com", stage: "$default",
      routeKey: "POST " + path, http: { method: "POST" } },
    headers: { origin: app, "x-paige-cloud-hosted-origin": app, "x-paige-cloud-conversation-edge": authority.edgeKey },
    cookies: [cookie(tokens[0])] };
  const execution = { functionVersion: "2", invokedFunctionArn: functionArn + ":2" };
  assert.deepEqual(await handle(request, execution), { isAuthorized: false });
  eligible = true;
  const releaseScope = ids[0] + "/project/app/production";
  assert.deepEqual(await handle(request, execution), { isAuthorized: true, context: {
    productionScope: releaseScope, productionActor: ids[1],
    productionBrowserScope: createHmac("sha256", authority.edgeKey)
      .update(JSON.stringify(["paige-cloud.conversation.browser-scope.v1", app, releaseScope, ids[1]])).digest("hex"),
    productionSession: createHash("sha256").update(tokens[0]).digest("hex"),
  } });
  assert.deepEqual(await handle({ ...request, cookies: [] }, execution), { isAuthorized: false });
});

test("public enrollment and recovery use email ownership and scoped accounts regardless of network", async () => {
  const email = "new-owner@example.test";
  const token = "public.owner.token";
  const reservations = [];
  let created = false;
  let verified = false;
  let active = false;
  let confirmationCalls = 0;
  const { request, handle } = fixture({
    config: { enrollmentMode: "public", evaluatorEmails: [], consoleHtml: "<main>Mission Control</main>" },
    identity: {
      async signUp(address, proposedPassword) {
        assert.equal(address, email);
        assert.equal(proposedPassword, undefined);
        if (created) throw authError("UsernameExistsException");
        created = true;
      },
      async confirmSignUp(address, code, chosenPassword) {
        confirmationCalls++;
        if (address !== email) throw authError("UserNotFoundException");
        if (verified) throw authError("NotAuthorizedException");
        if (code !== "123456") throw authError("CodeMismatchException");
        assert.equal(chosenPassword, password);
        verified = true;
      },
      async signIn() {
        if (!verified) throw authError("UserNotConfirmedException");
        active = true;
        return { token, lifetimeSeconds: 1800 };
      },
      async verify(value) {
        return active && value === token ? { issuer: "test-issuer", subject: "0", email } : null;
      },
      async startRecovery(address) {
        if (address !== email) throw authError("UserNotFoundException");
      },
      async finishRecovery(address, code) {
        if (address !== email || code !== "654321") throw authError("CodeMismatchException");
        active = false;
      }
    },
    records: { async reserveAccountEmail(...args) { reservations.push(args); return true; } }
  });
  const enroll = network => request("POST", "/sign-up", { body: { email, password }, network });
  const first = await enroll("203.0.113.9");
  assert.equal(first.statusCode, 202);
  assert.deepEqual(first, await enroll("2001:db8::9"));
  assert.equal((await request("POST", "/sign-in", { body: { email, password } })).statusCode, 403);
  const confirm = (address, code) => request("POST", "/verify-email", { body: { email: address, code, password } });
  for (const invalidPassword of ["a".repeat(257), "passphrase with spaces"]) {
    const denied = await request("POST", "/verify-email", { body: { email, code: "123456", password: invalidPassword } });
    assert.equal(denied.statusCode, 400);
    assert.equal(JSON.parse(denied.body).error, "invalid_password");
  }
  assert.equal(confirmationCalls, 0);
  assert.deepEqual(await confirm("unknown@example.test", "123456"), await confirm(email, "111111"));
  assert.equal((await confirm(email, "123456")).statusCode, 204);
  assert.equal((await confirm(email, "123456")).statusCode, 400);
  assert.equal((await request("POST", "/sign-in", { body: { email, password }, network: "2001:db8::11" })).statusCode, 204);
  const mission = value => handle({ ...event("GET", "", { token: value }), rawPath: "/mission-control" });
  assert.equal((await mission(token)).statusCode, 200);
  assert.equal((await request("GET", "/organizations/" + ids[1], { token })).statusCode, 404);
  const recover = address => request("POST", "/recover", { body: { email: address }, network: "2001:db8::11" });
  assert.deepEqual(await recover(email), await recover("unknown@example.test"));
  const reset = await request("POST", "/reset-password", { body: { email, code: "654321", password } });
  assert.equal(reset.statusCode, 204);
  assert.match(reset.cookies[0], /Max-Age=0/);
  assert.equal((await mission(token)).statusCode, 303);
  assert.notEqual(reservations[0][1], reservations[1][1]);
  assert.equal(reservations[0][2], reservations[1][2]);
  assert.ok(reservations.every(([, network, recipient]) => /^[a-f0-9]{64}$/.test(network) && /^[a-f0-9]{64}$/.test(recipient)));
});

test("email admission and same-origin controls run before contacting the provider", async () => {
  const { request, calls } = fixture({ config: { enrollmentMode: "public" },
    records: { async reserveAccountEmail() { return false; } } });
  const recipient = { email: "someone@example.test" };
  const body = { ...recipient, password };
  assert.equal((await request("POST", "/sign-up", { body, from: "https://different.example.test" })).statusCode, 403);
  assert.equal((await request("POST", "/sign-up", { body, network: "invalid" })).statusCode, 403);
  assert.equal((await request("POST", "/sign-up", { body })).statusCode, 429);
  assert.equal((await request("POST", "/recover", { body: recipient })).statusCode, 429);
  assert.equal(calls.length, 0);
});

test("the evaluator-mode account package also reserves email before provider contact", async () => {
  const { request, calls } = fixture({ records: { async reserveAccountEmail() { return false; } } });
  const email = allowedEmails[0];
  assert.equal((await request("POST", "/sign-up", { body: { email, password } })).statusCode, 429);
  assert.equal((await request("POST", "/resend-code", { body: { email } })).statusCode, 429);
  assert.equal((await request("POST", "/recover", { body: { email } })).statusCode, 429);
  assert.equal(calls.length, 0);
});

test("evaluator mode uses the same email-first password boundary during the network transition", async () => {
  const sent = [];
  const verified = [];
  const email = allowedEmails[0];
  const { request } = fixture({ identity: {
    async signUp(...args) { sent.push(args); },
    async confirmSignUp(...args) { verified.push(args); }
  } });
  assert.equal((await request("POST", "/sign-up", { body: { email, password } })).statusCode, 202);
  assert.deepEqual(sent, [[email]]);
  assert.equal((await request("POST", "/verify-email", { body: { email, code: "123456" } })).statusCode, 400);
  assert.equal(verified.length, 0);
  assert.equal((await request("POST", "/verify-email", { body: { email, code: "123456", password } })).statusCode, 204);
  assert.deepEqual(verified, [[email, "123456", password]]);
});

test("pausing enrollment keeps verification and recovery available to existing accounts", async () => {
  const { request, calls } = fixture({ config: { enrollmentMode: "members" },
    records: { async reserveAccountEmail() { return true; } } });
  const recipient = { email: "already-enrolled@example.test" };
  assert.equal((await request("POST", "/sign-up", { body: { ...recipient, password } })).statusCode, 403);
  assert.equal((await request("POST", "/sign-up", { body: { email: allowedEmails[0], password } })).statusCode, 403);
  assert.equal((await request("POST", "/resend-code", { body: recipient })).statusCode, 202);
  assert.equal((await request("POST", "/recover", { body: recipient })).statusCode, 202);
  assert.deepEqual(calls, [["resendCode", recipient.email], ["startRecovery", recipient.email]]);
});

test("ordinary account requests do not depend on the recipient domain or a configured pilot list", async () => {
  const { request, calls } = fixture({ config: { enrollmentMode: "public", evaluatorEmails: [] } });
  const recipients = ["member+cloud@gmail.com", "admin@nonprofit.org", "engineer@team.example.co.uk"];
  for (const email of recipients) {
    assert.equal((await request("POST", "/sign-up", { body: { email } })).statusCode, 202);
    assert.equal((await request("POST", "/recover", { body: { email } })).statusCode, 202);
  }
  assert.deepEqual(calls, recipients.flatMap(email => [["signUp", email], ["startRecovery", email]]));
});

test("organization name updates derive the actor and enforce same-origin, scope and stale writes", async () => {
  const changes = [];
  const { request, register } = fixture({ records: {
    async renameOrganization(...args) {
      changes.push(args);
      const [actor, organization, expectedName, name] = args;
      if (actor !== "actor-0" || organization !== ids[0]) return null;
      if (expectedName !== "Original") return { error: "organization_changed" };
      return { id: organization, name, role: "owner" };
    }
  } });
  for (const email of allowedEmails) await register(email);
  const route = "/organizations/" + ids[0];
  const body = { name: "Updated", expectedName: "Original" };
  assert.equal((await request("PATCH", route, { body })).statusCode, 401);
  assert.equal((await request("PATCH", route, { token: tokens[0], body, from: "https://different.example.test" })).statusCode, 403);
  assert.equal((await request("PATCH", route, { token: tokens[0], body: { ...body, actor: "actor-1" } })).statusCode, 400);
  assert.equal(changes.length, 0);
  assert.equal((await request("PATCH", route, { token: tokens[1], body })).statusCode, 404);
  const stale = await request("PATCH", route, { token: tokens[0], body: { ...body, expectedName: "Stale" } });
  assert.equal(stale.statusCode, 409);
  const result = await request("PATCH", route, { token: tokens[0], body });
  assert.equal(result.statusCode, 200);
  assert.deepEqual(JSON.parse(result.body), { id: ids[0], name: "Updated", role: "owner" });
  assert.deepEqual(changes.at(-1), ["actor-0", ids[0], "Original", "Updated"]);
});

test("workload configuration uses current session, exact scope, bounded values and same-origin writes", async () => {
  const calls = [];
  const { handle, register } = fixture({ records: {
    async readWorkloadConfiguration(actor, scope, revision) {
      calls.push({ actor, scope, revision });
      return actor === "actor-0" && scope.organization === ids[0] ? { revision: 0, configuration: null } : null;
    },
    async saveWorkloadConfiguration(actor, scope, body) {
      calls.push({ actor, scope, body });
      if (actor !== "actor-0" || scope.organization !== ids[0]) return null;
      return { error: body.expectedRevision === 33 ? "configuration_rate_limited" : "configuration_changed" };
    },
  } });
  for (const email of allowedEmails) await register(email);
  const path = `/api/cloud/v1/organizations/${ids[0]}/projects/project/applications/app/environments/development/configuration`;
  const request = (method, options, suffix = "") =>
    handle({ ...event(method, "", options), rawPath: path + suffix });
  const body = { expectedRevision: 0, logLevel: "info", requestTimeoutMs: 2500 };
  assert.equal((await request("GET")).statusCode, 401);
  assert.equal((await request("PUT", { token: tokens[0], body, from: "https://foreign.example.test" })).statusCode, 403);
  for (const invalid of [{ requestTimeoutMs: 1.5 }, { expectedRevision: 2147483648 }, { logLevel: "debug" },
    { destination: "secret" }, { requestTimeoutMs: 30001 }]) {
    assert.equal((await request("PUT", { token: tokens[0], body: { ...body, ...invalid } })).statusCode, 400);
  }
  assert.equal((await request("GET", { token: tokens[0] }, "/revisions/2147483648")).statusCode, 404);
  assert.equal((await request("PUT", { token: tokens[0], body }, "/revisions/1")).statusCode, 404);
  assert.equal(calls.length, 0);
  assert.equal((await request("GET", { token: tokens[1] })).statusCode, 404);
  const empty = await request("GET", { token: tokens[0] });
  assert.equal(empty.statusCode, 200);
  assert.equal(empty.headers["cache-control"], "no-store");
  assert.deepEqual(JSON.parse(empty.body), { revision: 0, configuration: null });
  assert.equal((await request("GET", { token: tokens[0] }, "/revisions/1")).statusCode, 200);
  assert.equal(calls.at(-1).revision, "1");
  const conflict = await request("PUT", { token: tokens[0], body });
  assert.equal(conflict.statusCode, 409);
  assert.equal(JSON.parse(conflict.body).error, "configuration_changed");
  assert.deepEqual(calls.at(-1), {
    actor: "actor-0", scope: { organization: ids[0], project: "project", application: "app", environment: "development" }, body
  });
  assert.equal((await request("GET", { token: tokens[0] }, "/revisions/33")).statusCode, 200);
  assert.equal(calls.at(-1).revision, "33");
  const limited = await request("PUT", { token: tokens[0], body: { ...body, expectedRevision: 33 } });
  assert.equal(limited.statusCode, 429);
  assert.equal(JSON.parse(limited.body).error, "configuration_rate_limited");
});

test("source repository replacement keeps the registered application and uses the signed-in owner", async () => {
  const writes = [];
  const productionWrites = [];
  const { handle, register } = fixture({ records: {
    async registryReplaceUnboundRepository(actor, organization, project, app, expected, repository) {
      writes.push({ actor, organization, project, app, expected, repository });
      if (actor !== "actor-0" || organization !== ids[0]) return null;
      if (expected !== "Paige-Agent-AI/ask-paige") return { error: "repository_changed" };
      return { id: app, sourceRepository: repository, privateFields: "withheld" };
    },
    async registryReplaceUnboundProductionRepository(actor, organization, project, app, expected, repository) {
      productionWrites.push({ actor, organization, project, app, expected, repository });
      if (actor !== "actor-0" || organization !== ids[0]) return null;
      if (expected !== "Paige-Agent-AI/ask-paige-preview-private") return { error: "repository_changed" };
      return { id: app, sourceRepository: repository };
    }
  } });
  for (const email of allowedEmails) await register(email);
  const path = "/api/cloud/v1/organizations/" + ids[0] + "/projects/ask-paige/applications/ask-paige/source-repository";
  const body = { expectedSourceRepository: "Paige-Agent-AI/ask-paige",
    sourceRepository: "Paige-Agent-AI/ask-paige-preview-private" };
  const replace = (opts = {}) => handle({ ...event("PATCH", "", { body, ...opts }), rawPath: path });
  assert.equal((await replace()).statusCode, 401);
  assert.equal((await replace({ token: tokens[0], from: "https://different.example.test" })).statusCode, 403);
  assert.equal((await replace({ token: tokens[0], body: { ...body, actor: "actor-1" } })).statusCode, 400);
  assert.equal(writes.length, 0);
  assert.equal((await replace({ token: tokens[1] })).statusCode, 404);
  assert.equal((await replace({ token: tokens[0], body: { ...body, expectedSourceRepository: null } })).statusCode, 409);
  const saved = await replace({ token: tokens[0] });
  assert.equal(saved.statusCode, 200);
  assert.deepEqual(JSON.parse(saved.body), { id: "ask-paige", sourceRepository: body.sourceRepository });
  assert.deepEqual(writes.at(-1), { actor: "actor-0", organization: ids[0], project: "ask-paige",
    app: "ask-paige", expected: body.expectedSourceRepository, repository: body.sourceRepository });
  const scoped = { environment: "production", expectedSourceRepository: body.sourceRepository,
    sourceRepository: body.expectedSourceRepository };
  const ordinaryWrites = writes.length;
  assert.equal((await replace({ token: tokens[0], body: { ...scoped, environment: "preview" } })).statusCode, 400);
  assert.equal((await replace({ token: tokens[0], body: scoped, from: "https://different.example.test" })).statusCode, 403);
  assert.equal(productionWrites.length, 0);
  assert.equal((await replace({ token: tokens[1], body: scoped })).statusCode, 404);
  assert.equal((await replace({ token: tokens[0], body: { ...scoped, expectedSourceRepository: null } })).statusCode, 409);
  const production = await replace({ token: tokens[0], body: scoped });
  assert.equal(production.statusCode, 200);
  assert.deepEqual(JSON.parse(production.body), { id: "ask-paige", sourceRepository: scoped.sourceRepository });
  assert.deepEqual(productionWrites.at(-1), { actor: "actor-0", organization: ids[0], project: "ask-paige",
    app: "ask-paige", expected: scoped.expectedSourceRepository, repository: scoped.sourceRepository });
  assert.equal(writes.length, ordinaryWrites);
});

test("evaluator registration requires confirmation and keeps provider tokens out of the response body", async () => {
  const { request, register, calls } = fixture();
  const stranger = await request("POST", "/sign-up", { body: { email: "unlisted@example.test", password } });
  assert.equal(stranger.statusCode, 403);
  assert.equal(calls.length, 0);

  const preVerification = await request("POST", "/sign-in", { body: { email: allowedEmails[0], password } });
  assert.equal(preVerification.statusCode, 403);
  assert.equal(preVerification.cookies, undefined);

  const response = await register(allowedEmails[0]);
  assert.equal(response.statusCode, 204);
  assert.equal(response.body, "");
  assert.equal(response.headers["content-type"], undefined);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.deepEqual(response.cookies, [
    cookie(tokens[0]) + "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=900"
  ]);
  const replay = await request("POST", "/verify-email", { body: { email: allowedEmails[0], code: "123456", password } });
  assert.equal(replay.statusCode, 400);
});

test("onboarding and account management derive the actor from the current credential", async () => {
  const { request, register } = fixture();
  for (const email of allowedEmails) assert.equal((await register(email)).statusCode, 204);
  for (const [i, token] of tokens.entries()) {
    const result = await request("POST", "/organizations", { token, body: { name: "Organization " + i } });
    assert.equal(result.statusCode, 200);
    assert.equal(JSON.parse(result.body).id, ids[i]);
  }
  for (const [i, token] of tokens.entries()) {
    const own = await request("GET", "/organizations/" + ids[i], { token });
    const foreign = await request("GET", "/organizations/" + ids[1 - i], { token });
    assert.equal(own.statusCode, 200);
    assert.equal(foreign.statusCode, 404);
    assert.equal(foreign.body, '{"error":"not_found"}');
  }
  const invalid = await request("PATCH", "/account", {
    token: tokens[0], body: { displayName: "Other", actor: "actor-1" }
  });
  assert.equal(invalid.statusCode, 400);
  assert.equal((await request("PATCH", "/account", {
    token: tokens[0], body: { displayName: "Updated" }
  })).statusCode, 200);
  assert.equal(JSON.parse((await request("GET", "/account", { token: tokens[0] })).body).displayName, "Updated");
  assert.equal(JSON.parse((await request("GET", "/account", { token: tokens[1] })).body).displayName, null);
});

test("sign-in retries once when a newly issued token is rejected and only sets a verified cookie", async () => {
  const oldToken = "provider.rejected.token";
  const newToken = "provider.accepted.token";
  const email = allowedEmails[0];
  let attempts = 0;
  let writes = 0;
  const { request } = fixture({
    identity: {
      async signIn() {
        attempts += 1;
        return { token: attempts === 1 ? oldToken : newToken, lifetimeSeconds: 900 };
      },
      async verify(token) {
        return token === newToken ? { issuer: "test-issuer", subject: "0", email } : null;
      }
    },
    records: {
      async recordIdentity() { writes += 1; return "actor-0"; }
    }
  });
  const response = await request("POST", "/sign-in", { body: { email, password } });
  assert.equal(attempts, 2);
  assert.equal(writes, 1);
  assert.equal(response.statusCode, 204);
  assert.match(response.cookies[0], /^__Host-paige_cloud_session=provider\.accepted\.token;/);
});

test("persistent token rejection issues no cookie and records no account", async () => {
  let attempts = 0;
  const { request } = fixture({
    identity: {
      async signIn() { attempts += 1; return { token: tokens[0], lifetimeSeconds: 900 }; },
      async verify() { return null; }
    },
    records: {
      async recordIdentity() { assert.fail("Rejected tokens must not write identity records"); }
    }
  });
  const response = await request("POST", "/sign-in", { body: { email: allowedEmails[0], password } });
  assert.equal(attempts, 2);
  assert.equal(response.statusCode, 503);
  assert.equal(response.cookies, undefined);
});

test("credentials rejected by the provider are not retried", async () => {
  let attempts = 0;
  const { request } = fixture({
    identity: {
      async signIn() { attempts += 1; throw authError("NotAuthorizedException"); }
    }
  });
  const response = await request("POST", "/sign-in", { body: { email: allowedEmails[0], password } });
  assert.equal(attempts, 1);
  assert.equal(response.statusCode, 401);
  assert.equal(response.cookies, undefined);
});

test("invalid, unavailable, and signed-out sessions fail closed before account reads", async () => {
  const { request, register, recordLookups } = fixture();
  await register(allowedEmails[0]);
  assert.equal((await request("GET", "/account")).statusCode, 401);
  assert.equal((await request("GET", "/account", { token: "expired.token.test" })).statusCode, 401);
  assert.equal((await request("GET", "/account", { token: "malformed" })).statusCode, 401);
  assert.equal(recordLookups.length, 0);
  assert.equal((await request("POST", "/sign-out", { token: tokens[0], from: "https://other.example.test" })).statusCode, 403);
  assert.equal((await request("GET", "/account", { token: tokens[0] })).statusCode, 200);
  const signedOut = await request("POST", "/sign-out", { token: tokens[0] });
  assert.equal(signedOut.statusCode, 204);
  assert.match(signedOut.cookies[0], /Max-Age=0/);
  assert.equal((await request("GET", "/account", { token: tokens[0] })).statusCode, 401);
  assert.equal(recordLookups.length, 1);
});

test("account recovery suppresses unlisted addresses and validates reset confirmation", async () => {
  const { request, calls } = fixture();
  const admitted = await request("POST", "/recover", { body: { email: allowedEmails[0] } });
  const omitted = await request("POST", "/recover", { body: { email: "other@example.test" } });
  assert.deepEqual(admitted, omitted);
  assert.equal(admitted.headers["content-type"], undefined);
  assert.deepEqual(calls, [["startRecovery", allowedEmails[0]]]);
  const expired = await request("POST", "/reset-password", {
    body: { email: allowedEmails[0], code: "111111", password }
  });
  assert.equal(expired.statusCode, 400);
  assert.equal(expired.body, '{"error":"expired_code"}');
  const success = await request("POST", "/reset-password", {
    body: { email: allowedEmails[0], code: "654321", password }
  });
  assert.equal(success.statusCode, 204);
});

test("the private edge and session gate protect the console before returning its document", async () => {
  const edgeKey = "test-only-secret-with-thirty-two-characters";
  const consoleHtml = "<main>Workspace</main>";
  const { handle } = fixture({ config: { edgeKey, consoleHtml } });
  const page = event("GET", "/account");
  page.rawPath = "/mission-control";
  delete page.headers["x-paige-cloud-edge"];
  assert.equal((await handle(page)).statusCode, 403);
  page.headers["x-paige-cloud-edge"] = edgeKey.toUpperCase();
  assert.equal((await handle(page)).statusCode, 403);

  async function request(method, route, options) {
    const candidate = event(method, route, options);
    candidate.headers["x-paige-cloud-edge"] = edgeKey;
    return handle(candidate);
  }
  page.headers["x-paige-cloud-edge"] = edgeKey;
  const signedOut = await handle(page);
  assert.equal(signedOut.statusCode, 303);
  assert.equal(signedOut.headers.location, "/sign-in");
  const email = allowedEmails[0];
  await request("POST", "/sign-up", { body: { email, password } });
  await request("POST", "/verify-email", { body: { email, code: "123456", password } });
  await request("POST", "/sign-in", { body: { email, password } });
  page.cookies = [cookie(tokens[0])];
  const signedIn = await handle(page);
  assert.equal(signedIn.statusCode, 200);
  assert.equal(signedIn.body, consoleHtml);
  assert.equal(signedIn.headers["cache-control"], "no-store");
  await request("POST", "/sign-out", { token: tokens[0] });
  assert.equal((await handle(page)).statusCode, 303);
});

test("upstream failures neither disclose diagnostics nor issue a cookie or report revocation", async () => {
  const failed = fixture({ records: { async recordIdentity() { throw new Error("opaque internal error"); } } });
  const response = await failed.register(allowedEmails[0]);
  assert.equal(response.statusCode, 503);
  assert.equal(response.body, '{"error":"account_service_unavailable"}');
  assert.equal(response.cookies, undefined);
  const unrevoked = fixture({ identity: { async signOut() { throw new Error("service unavailable"); } } });
  await unrevoked.register(allowedEmails[0]);
  const unsuccessful = await unrevoked.request("POST", "/sign-out", { token: tokens[0] });
  assert.equal(unsuccessful.statusCode, 503);
  assert.equal(unsuccessful.cookies, undefined);
});

test("the versioned registry derives its actor from the session and validates inputs before writing", async () => {
  const writes = [];
  const { handle, register } = fixture({ records: {
    async registryProjects(actor, organization) { return actor === "actor-0" && organization === ids[0] ? [] : null; },
    async registryCreateProject(...args) { writes.push(args); return { id: args[2] }; },
    async registryRegisterApplication(...args) { writes.push(args); return { error: "registration_conflict" }; }
  } });
  await register(allowedEmails[0]);
  const base = "/api/cloud/v1/organizations/" + ids[0] + "/projects";
  const request = (method, rawPath, options) => handle({ ...event(method, "", options), rawPath });
  assert.equal((await request("GET", base)).statusCode, 401);
  assert.deepEqual(JSON.parse((await request("GET", base, { token: tokens[0] })).body), []);
  assert.equal((await request("POST", base, { token: tokens[0], from: "https://other.example.test",
    body: { id: "workspace", name: "Workspace" } })).statusCode, 403);
  assert.equal((await request("POST", base, { token: tokens[0],
    body: { id: "workspace", name: "Workspace", actor: "someone else" } })).statusCode, 400);
  assert.equal((await request("POST", base, { token: tokens[0],
    body: { id: "workspace", name: "Workspace" } })).statusCode, 200);
  const appPath = base + "/workspace/applications";
  const app = { id: "second-app", name: "Second app", kind: "application", environment: "development" };
  assert.equal((await request("POST", appPath, { token: tokens[0],
    body: { ...app, sourceRepository: "https://example.test/token" } })).statusCode, 400);
  assert.equal((await request("POST", appPath, { token: tokens[0],
    body: { ...app, sourceRepository: "example/source" } })).statusCode, 409);
  assert.deepEqual(writes, [
    ["actor-0", ids[0], "workspace", "Workspace"],
    ["actor-0", ids[0], "workspace", { id: "second-app", name: "Second app", kind: "application",
      repository: "example/source", environment: "development" }]
  ]);
});

test("private Preview registration uses the existing scoped registry and rejects connection and production fields", async () => {
  const writes = [];
  const { handle, register } = fixture({ records: {
    async registryRegisterPrivatePreview(actor, org, project, app) {
      writes.push({ actor, org, project, app });
      if (org !== ids[0]) return null;
      return { id: app.id, privatePreview: { blueprint: "hosted-private-preview-v1", environment: "preview" } };
    }
  } });
  await register(allowedEmails[0]);
  const path = org => `/api/cloud/v1/organizations/${org}/projects/company/applications`;
  const preview = { id: "solo", name: "Solo", kind: "application",
    environment: "preview", blueprint: "hosted-private-preview-v1" };
  const post = (body, options = {}, org = ids[0]) => handle({
    ...event("POST", "", { token: tokens[0], body, ...options }), rawPath: path(org)
  });
  assert.equal((await post(preview, { token: undefined })).statusCode, 401);
  assert.equal((await post(preview, { from: "https://other.example.test" })).statusCode, 403);
  for (const invalid of [{ environment: "production" }, { blueprint: "internal" },
    { kind: "service" }, { sourceRepository: "owner/repo" }, { actor: "other" }]) {
    assert.equal((await post({ ...preview, ...invalid })).statusCode, 400);
  }
  assert.equal(writes.length, 0);
  assert.equal((await post(preview, {}, "f7a0b9ec-2fce-475b-840e-825ea9978a80")).statusCode, 404);
  const result = await post(preview);
  assert.equal(result.statusCode, 200);
  assert.equal(result.headers["cache-control"], "no-store");
  assert.deepEqual(writes.at(-1), { actor: "actor-0", org: ids[0], project: "company",
    app: { id: "solo", name: "Solo", kind: "application", repository: "", environment: "preview" } });
  assert.equal(JSON.parse(result.body).privatePreview.blueprint, "hosted-private-preview-v1");
});

test("only a signed-in customer can prepare exact repository source for review", async () => {
  const received = [];
  const { handle, register } = fixture({ config: {
    sourceAdmissionPreparation: {
      async prepare(request) {
        received.push(request);
        return { status: 200, result: {
          state: "source_intent_prepared",
          operationId: request.operationId,
          sourceCommit: request.sourceCommit,
          artifactSha256: "c".repeat(64),
          intentSha256: "d".repeat(64)
        }};
      }
    }
  }});
  await register(allowedEmails[0]);
  const scope = { organization: ids[0], project: "project", application: "app", environment: "preview" };
  const base = "/api/cloud/v1/organizations/" + scope.organization + "/projects/project/applications/app/environments/preview";
  const route = base + "/source-admission/prepare";
  const body = { operationId: ids[1], sourceCommit: "b".repeat(40) };
  const request = (options = {}, headers = {}, method = "POST", rawPath = route) => {
    const outgoing = event(method, "", { token: tokens[0], body, ...options });
    return handle({ ...outgoing, rawPath, headers: { ...outgoing.headers, ...headers } });
  };
  assert.equal((await request({ token: undefined })).statusCode, 401);
  assert.equal((await request({}, { "x-paige-engineering-agent": "read-only-fixture" })).statusCode, 401);
  assert.equal((await request({ from: "https://foreign.example.test" })).statusCode, 403);
  assert.equal((await request({ body: { ...body, bindingId: ids[0] } })).statusCode, 400);
  assert.equal((await request({ body: { ...body, sourceCommit: "main" } })).statusCode, 400);
  assert.equal((await request({}, {}, "GET")).statusCode, 404);
  assert.equal((await request({}, {}, "POST", route + "/revisions/1")).statusCode, 404);
  assert.equal((await request({}, {}, "POST", route + "/" + ids[1])).statusCode, 404);
  assert.equal(received.length, 0);
  const response = await request();
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.deepEqual(JSON.parse(response.body), {
    state: "source_intent_prepared", ...body, artifactSha256: "c".repeat(64), intentSha256: "d".repeat(64)
  });
  assert.deepEqual({ actor: received[0].actor, scope: received[0].scope, operationId: received[0].operationId },
    { actor: "actor-0", scope, operationId: ids[1] });
  const capabilities = JSON.parse((await request({}, {}, "GET", "/api/cloud/v1/developer/capabilities")).body);
  assert.ok(capabilities.operations.some(operation => operation.id === "source-admission.prepare"));
  assert.equal(capabilities.onboarding.delivery.find(step => step.id === "submit").status, "unavailable");
});

test("a session revoked during source preparation cannot observe the provider outcome", async () => {
  const path = `/api/cloud/v1/organizations/${ids[0]}/projects/project/applications/app/environments/preview/source-admission/prepare`;
  const body = { operationId: ids[1], sourceCommit: "b".repeat(40) };
  for (const providerStatus of [404, 409, 503]) {
    const { handle, register, request } = fixture({ config: {
      sourceAdmissionPreparation: {
        async prepare() {
          assert.equal((await request("POST", "/sign-out", { token: tokens[0] })).statusCode, 204);
          return { status: providerStatus };
        }
      }
    } });
    await register(allowedEmails[0]);
    const response = await handle({ ...event("POST", "", { token: tokens[0], body }), rawPath: path });
    assert.equal(response.statusCode, 401, `after provider status ${providerStatus}`);
    assert.deepEqual(JSON.parse(response.body), { error: "sign_in_required" });
    assert.equal(response.headers["cache-control"], "no-store");
  }
});

test("the developer capability reference is versioned, no-store, and session-gated", async () => {
  const developerPath = "/api/cloud/v1/developer/capabilities";
  const cases = [
    {}, { observation: { releasesAvailable: false } }, { observation: { releasesAvailable: true } },
    { preview: {} }, { observation: { releasesAvailable: true }, preview: {} }
  ];
  for (const { observation, preview } of cases) {
    const { handle, register, request } = fixture({ config: { workloadObservation: observation, privatePreviewRelease: preview } });
    const catalog = (method, token) => handle({ ...event(method, "", { token }), rawPath: developerPath });
    assert.equal((await catalog("GET")).statusCode, 401);
    await register(allowedEmails[0]);
    assert.equal((await catalog("POST", tokens[0])).statusCode, 404);
    const result = await catalog("GET", tokens[0]);
    assert.equal(result.statusCode, 200);
    assert.equal(result.headers["cache-control"], "no-store");
    const reference = JSON.parse(result.body);
    assert.equal(reference.schema, "paige.cloud.developer-capabilities.v1");
    assert.equal(reference.authentication, "cloud-account-session");
    assert.deepEqual(Object.keys(reference).sort(), ["authentication", "onboarding", "operations", "schema"]);
    assert.deepEqual(reference.onboarding.steps.map(({ id, method, path }) => [id, method, path]), [
      ["account.read", "GET", "/api/cloud/auth/account"],
      ["organization.create", "POST", "/api/cloud/auth/organizations"],
      ["registry.projects.list", "GET", "/api/cloud/v1/organizations/{organization}/projects"],
      ["registry.projects.create", "POST", "/api/cloud/v1/organizations/{organization}/projects"],
      ["registry.applications.register", "POST", "/api/cloud/v1/organizations/{organization}/projects/{project}/applications"],
      ["registry.applications.list", "GET", "/api/cloud/v1/organizations/{organization}/projects/{project}/applications"],
      ["services.catalog.read", "GET", "/api/cloud/v1/organizations/{organization}/projects/{project}/applications/{application}/environments/{environment}/services"],
      ["repository.binding.read", "GET", "/api/cloud/v1/organizations/{organization}/projects/{project}/applications/{application}/environments/{environment}/repository-binding"]
    ]);
    assert.deepEqual(reference.onboarding.steps.filter(step => step.method === "POST").map(step => step.example), [
      { name: "Example company" }, { id: "workspace", name: "Workspace" },
      { id: "sample-app", name: "Sample app", kind: "application", environment: "development" }
    ]);
    assert.deepEqual(reference.onboarding.pending.map(item => item.id), [
      "engineering-identity", "repository-activation", "deployment-lifecycle", "service-entitlements"
    ]);
    assert.equal(result.body.includes(allowedEmails[0]), false);
    assert.deepEqual(reference.onboarding.delivery.map(({ id, status }) => [id, status]), [
      ["scope", "readback"], ["submit", "unavailable"], ["deploy", "unavailable"],
      ["verify", preview || observation?.releasesAvailable ? "readback" : "unavailable"],
      ["operate", "readback"], ["recover", "unavailable"]
    ]);
    assert.deepEqual(reference.onboarding.delivery.find(stage => stage.id === "submit").operationIds, ["repository.binding.read"]);
    const verification = reference.onboarding.delivery.find(stage => stage.id === "verify");
    assert.deepEqual(verification.operationIds, [
      ...(preview ? ["workload.preview.observation.read"] : []),
      ...(observation?.releasesAvailable ? ["workload.releases.read"] : [])
    ]);
    assert.equal(verification.detail.includes("Private Preview"), Boolean(preview));
    assert.equal(verification.detail.includes("version listing"), Boolean(observation?.releasesAvailable));
    assert.deepEqual(reference.onboarding.delivery.find(stage => stage.id === "recover").operationIds, []);
    assert.equal(reference.onboarding.delivery.every(stage => stage.operationIds.every(id =>
      reference.operations.some(operation => operation.id === id))), true);
    assert.deepEqual(reference.operations.map(operation => operation.id), [
      "registry.projects.list", "registry.applications.list", "repository.binding.read", "services.catalog.read", "configuration.read",
      ...(observation ? ["workload.inspection.read"] : []),
      ...(observation?.releasesAvailable ? ["workload.releases.read"] : []),
      ...(preview ? ["workload.preview.observation.read"] : [])
    ]);
    assert.equal(reference.operations.find(row => row.id === "repository.binding.read").path.endsWith("/{environment}/repository-binding"), true);
    assert.equal((await request("POST", "/sign-out", { token: tokens[0] })).statusCode, 204);
    assert.equal((await catalog("GET", tokens[0])).statusCode, 401);
  }
});

test("repository binding is a session-derived read for one registered environment", async () => {
  const reads = [];
  const binding = { repository: "example/source", repositoryId: "981547682137",
    ref: "refs/heads/main", recordedAt: "2026-11-27T01:00:00Z" };
  const { handle, register } = fixture({ records: {
    async readRepositoryBinding(actor, scope) {
      reads.push([actor, scope]);
      if (actor !== "actor-0" || scope.environment === "missing") return null;
      return { binding: scope.environment === "development" ? binding : null };
    }
  } });
  await register(allowedEmails[0]);
  await register(allowedEmails[1]);
  const base = `/api/cloud/v1/organizations/${ids[0]}/projects/workspace/applications/independent/environments/`;
  const request = (environment, token, method = "GET", suffix = "") => handle({
    ...event(method, "", { token }), rawPath: base + environment + "/repository-binding" + suffix
  });
  assert.equal((await request("development")).statusCode, 401);
  assert.equal((await request("development", tokens[0], "PUT")).statusCode, 404);
  assert.equal((await request("development", tokens[0], "GET", "/revisions/1")).statusCode, 404);
  assert.equal(reads.length, 0);
  const result = await request("development", tokens[0]);
  assert.equal(result.statusCode, 200);
  assert.equal(result.headers["cache-control"], "no-store");
  assert.deepEqual(JSON.parse(result.body), { binding });
  assert.deepEqual(reads[0], ["actor-0", {
    organization: ids[0], project: "workspace", application: "independent", environment: "development"
  }]);
  assert.deepEqual(JSON.parse((await request("preview", tokens[0])).body), { binding: null });
  assert.equal((await request("development", tokens[1])).statusCode, 404);
  assert.equal((await request("missing", tokens[0])).statusCode, 404);
});

for (const [name, endpoint, providerMethod, resultKey, field] of [
  ["release inventory", "published-releases", "listReleases", "inventory", "liveAliasVersion"],
  ["workload inspection", "inspection", "inspect", "observation", "version"]
]) {
  test(name + " verifies the session and project grant again before returning provider evidence", async () => {
    const target = { organization: ids[0], project: "workspace", application: "independent", environment: "development" };
    const records = [{ id: target.application, environments: ["development", "preview"] }];
    let granted = true;
    let revoke = false;
    let reads = 0;
    let lastSession;
    const { handle, register, request: accountRequest } = fixture({
      config: { workloadObservation: {
        releasesAvailable: true,
        matches: (scope, eligible) => !!eligible && Object.keys(target).every(key => scope[key] === target[key]),
        async [providerMethod](actor, scope, eligible) {
          if (!this.matches(scope, eligible)) return { status: 404 };
          reads++;
          if (revoke === "grant") granted = false;
          if (revoke === "session") await accountRequest("POST", "/sign-out", { token: lastSession });
          return { status: 200, [resultKey]: { [field]: "5" } };
        }
      } },
      records: { async registryApplications(actor, id) { return granted && id === ids[0] && actor === "actor-0" ? records : null; } }
    });
    await register(allowedEmails[0]);
    await register(allowedEmails[1]);
    const base = `/api/cloud/v1/organizations/${ids[0]}/projects/workspace/applications/independent/environments/`;
    const input = (environment, token, from = origin) => handle({
      ...event("POST", "", { token, from }), rawPath: base + environment + "/" + endpoint
    });
    for (const [environment, token, from, status] of [
      ["development", undefined, origin, 401], ["development", tokens[1], origin, 404],
      ["preview", tokens[0], origin, 404], ["development", tokens[0], "https://foreign.example.test", 403]
    ]) {
      assert.equal((await input(environment, token, from)).statusCode, status);
      assert.equal(reads, 0);
    }
    const success = await input("development", tokens[0]);
    assert.equal(success.statusCode, 200);
    assert.equal(success.headers["cache-control"], "no-store");
    assert.deepEqual(JSON.parse(success.body), { [field]: "5" });
    revoke = "grant";
    const lostGrant = await input("development", tokens[0]);
    assert.equal(lostGrant.statusCode, 404);
    assert.doesNotMatch(lostGrant.body, new RegExp(field));
    granted = true;
    revoke = "session";
    lastSession = tokens[0];
    const lostSession = await input("development", tokens[0]);
    assert.equal(lostSession.statusCode, 401);
    assert.doesNotMatch(lostSession.body, new RegExp(field));
  });
}

test("production deployment uses the current customer scope and reopens the accepted Work", async () => {
  const reviewId = "c90b9cdd-656b-4b79-a15a-d876d908482e";
  const operationId = "dbe10e12-ec4f-4c82-9e62-2d51d506e341";
  const workId = "aba29db6-2f1c-4db7-8c01-32f2657424a9";
  const actorId = "59d8edf5-dd4b-43a2-94da-0f6247e934be";
  const accountId = "123456789012";
  const functionArn = `arn:aws:lambda:us-east-2:${accountId}:function:production-deployments:2`;
  const commit = "a".repeat(40);
  const path = `/api/cloud/v1/organizations/${ids[0]}/projects/team/applications/app/environments/production/deployments/${reviewId}`;
  let registered = true;
  let accesses = 0;
  let discoveryReads = 0;
  let revokeDuringDiscovery = false;
  let reviewsAvailable = true;
  let revokeDuringSavedRead = false;
  let revokeDuringLifecycle = false;
  let rollbackRequest;
  let rollbackCount = 0;
  const rollbackWakes = [];
  let work;
  const worker = createProductionDeploymentWorker({
    clock: () => 0,
    async requireCurrentAccess({ actor, scope }) {
      return registered && actor === actorId && scope.organization === ids[0];
    },
    async readDeployableReviews({ actor, scope }) {
      discoveryReads++;
      if (revokeDuringDiscovery) registered = false;
      return { status: "found", actor, scope, reviews: reviewsAvailable ? [
        { reviewId, repository: "Team/App", ref: "refs/heads/main", commit, privateReceipt: "never exposed" },
      ] : [] };
    },
    async readSavedDeliveries({ actor, scope }) {
      if (revokeDuringSavedRead) registered = false;
      return { status: "found", actor, scope, deliveries: work ? [{ ...work, buildId: "never exposed" }] : [] };
    },
    async readLifecycle({ actor, scope }) {
      if (revokeDuringLifecycle) registered = false;
      return { status: "found", actor, scope, deployment: { ref: "refs/heads/main", mode: "automatic", paused: false,
        live: { releaseId: workId, workId: null, commit, hostname: "shop.customer.com", providerArn: "never exposed" },
        candidate: { workId: reviewId, commit: "b".repeat(40), state: "waiting_for_checks",
          checks: [{ name: "Smoke test", status: "pending", evidence: "never exposed" }] },
        lastRollback: { operationId: ids[1], workId: reviewId, targetReleaseId: workId, commit,
          state: "restored", providerArn: "never exposed" },
        rollback: { expectedReleaseId: workId, targetReleaseId: operationId, commit: "c".repeat(40) } } };
    },
    async registerRollback(request) {
      assert.equal(request.expectedReleaseId, workId);
      assert.equal(request.targetReleaseId, operationId);
      if (rollbackRequest) {
        assert.deepEqual(request, rollbackRequest);
        return { ...request, status: "duplicate", workId: reviewId };
      }
      rollbackRequest = request;
      rollbackCount++;
      return { ...request, status: "accepted", workId: reviewId };
    },
    async wakeProductionWork(pointer) {
      rollbackWakes.push(pointer);
      return true;
    },
    async readWork({ actor, scope, reviewId: selected }) {
      assert.equal(actor, actorId);
      assert.deepEqual(scope, { organization: ids[0], project: "team", application: "app", environment: "production" });
      assert.equal(selected, reviewId);
      accesses++;
      return work ? { status: "found", work } : { status: "absent" };
    },
    async readReview(selection) {
      return { ...selection, status: "current", operationId, commit, bindingId: ids[0],
        installationId: "123", repositoryId: "456", repository: "Team/App", ref: "refs/heads/main",
        reviewEvidenceSha256: "c".repeat(64), ciEvidenceSha256: "d".repeat(64), validUntil: new Date(5_000).toISOString() };
    },
    async readCurrentRepository(repository) {
      return { ...repository, status: "authorized", commit, providerValidUntil: new Date(5_000).toISOString() };
    },
    async registerWork(selection) {
      assert.equal(selection.commit, commit);
      work = { ...selection, workId, state: "queued" };
      return { status: "accepted", work };
    },
  });
  let verifiedQualifier = "2";
  const productionDeployments = createProductionDeploymentClient({ functionArn, accountId,
    async invoke(arn, request) {
      assert.equal(arn, functionArn);
      assert.equal(Object.hasOwn(request.request, "revalidate"), false);
      return { StatusCode: 200, ExecutedVersion: verifiedQualifier, Payload: Buffer.from(JSON.stringify(await worker(request))) };
    },
  });
  const { handle, register } = fixture({
    records: { async findIdentity(user) { return user.subject === "0" ? actorId : ids[1]; },
      async registryApplications(actor, organization, project) {
      return registered && actor === actorId && organization === ids[0] && project === "team"
        ? [{ id: "app", environments: ["production"] }] : null;
    } },
    config: { productionDeployments },
  });
  await register(allowedEmails[0]);
  await register(allowedEmails[1]);
  const send = (method, options = {}, rawPath = path) => handle({ ...event(method, "", options), rawPath });
  const collection = path.slice(0, path.lastIndexOf("/"));
  const lifecycle = `${collection}/lifecycle`;
  const lifecycleView = await send("GET", { token: tokens[0] }, lifecycle);
  assert.equal(lifecycleView.statusCode, 200);
  assert.equal(JSON.parse(lifecycleView.body).deployment.live.releaseId, workId);
  assert.equal(JSON.parse(lifecycleView.body).deployment.live.workId, null);
  assert.equal(JSON.parse(lifecycleView.body).deployment.candidate.state, "waiting_for_checks");
  assert.deepEqual(JSON.parse(lifecycleView.body).deployment.lastRollback,
    { operationId: ids[1], workId: reviewId, targetReleaseId: workId, commit, state: "restored" });
  assert.doesNotMatch(lifecycleView.body, /never exposed/);
  assert.equal((await send("GET", { token: tokens[1] }, lifecycle)).statusCode, 404);
  revokeDuringLifecycle = true;
  assert.equal((await send("GET", { token: tokens[0] }, lifecycle)).statusCode, 404);
  registered = true;
  revokeDuringLifecycle = false;
  const rollback = { operationId: ids[1], expectedReleaseId: workId, targetReleaseId: operationId };
  assert.equal((await send("POST", { token: tokens[0], body: rollback, from: "https://other.example.test" }, lifecycle)).statusCode, 403);
  assert.equal((await send("POST", { token: tokens[0], body: { ...rollback, stackId: "provider" } }, lifecycle)).statusCode, 400);
  assert.equal((await send("POST", { token: tokens[1], body: rollback }, lifecycle)).statusCode, 404);
  assert.equal(rollbackCount, 0);
  assert.equal((await send("POST", { token: tokens[0], body: rollback }, lifecycle)).statusCode, 202);
  assert.equal((await send("POST", { token: tokens[0], body: rollback }, lifecycle)).statusCode, 200);
  assert.equal(rollbackCount, 1);
  assert.deepEqual(rollbackWakes, Array.from({ length: 2 }, () => ({
    scope: { organization: ids[0], project: "team", application: "app", environment: "production" },
    operationId: rollback.operationId, workId: reviewId,
  })));
  const capabilityResult = await send("GET", { token: tokens[0] }, "/api/cloud/v1/developer/capabilities");
  assert.ok(JSON.parse(capabilityResult.body).operations.some(operation =>
    operation.id === "deployment.production.reviews.list" && operation.method === "GET"));
  assert.ok(JSON.parse(capabilityResult.body).operations.some(operation =>
    operation.id === "deployment.production.rollback" && operation.method === "POST"));
  assert.equal((await send("GET", {}, collection)).statusCode, 401);
  assert.equal((await send("GET", { token: tokens[1] }, collection)).statusCode, 404);
  assert.equal((await send("POST", { token: tokens[0], body: {} }, collection)).statusCode, 404);
  assert.equal(discoveryReads, 0);
  const discover = await send("GET", { token: tokens[0] }, collection);
  assert.equal(discover.statusCode, 200);
  assert.equal(discover.headers["cache-control"], "no-store");
  const discovered = JSON.parse(discover.body);
  assert.deepEqual(discovered, {
    scope: { organization: ids[0], project: "team", application: "app", environment: "production" },
    reviews: [{ reviewId, repository: "Team/App", ref: "refs/heads/main", commit }],
  });
  assert.equal(accesses, 0);
  revokeDuringDiscovery = true;
  assert.equal((await send("GET", { token: tokens[0] }, collection)).statusCode, 404);
  registered = true;
  revokeDuringDiscovery = false;
  assert.equal((await send("GET")).statusCode, 401);
  assert.equal((await send("GET", { token: tokens[1] })).statusCode, 404);
  assert.equal((await send("GET", { token: tokens[0] }, path.replace("production", "preview"))).statusCode, 404);
  const input = { token: tokens[0], body: { commit: discovered.reviews[0].commit } };
  assert.equal((await send("POST", { ...input, from: "https://other.example.test" })).statusCode, 403);
  assert.equal((await send("POST", { ...input, body: { commit, repositoryId: "123" } })).statusCode, 400);
  assert.equal(accesses, 0);
  const accepted = await send("POST", input);
  assert.equal(accepted.statusCode, 202);
  assert.equal(accepted.headers.location, path);
  reviewsAvailable = false;
  work.state = "built";
  assert.deepEqual(JSON.parse((await send("GET", { token: tokens[0] }, collection)).body).reviews, []);
  const saved = `${collection}/saved`;
  const savedResponse = await send("GET", { token: tokens[0] }, saved);
  assert.equal(savedResponse.statusCode, 200);
  assert.deepEqual(JSON.parse(savedResponse.body).deliveries, [{ reviewId, operationId, workId, commit, state: "built" }]);
  assert.equal((await send("GET", { token: tokens[1] }, saved)).statusCode, 404);
  assert.equal((await send("POST", input, saved)).statusCode, 404);
  revokeDuringSavedRead = true;
  assert.equal((await send("GET", { token: tokens[0] }, saved)).statusCode, 404);
  registered = true;
  revokeDuringSavedRead = false;
  work.state = "queued";
  const reopened = await send("GET", { token: tokens[0] });
  assert.equal(reopened.statusCode, 200);
  assert.deepEqual(JSON.parse(reopened.body), JSON.parse(accepted.body));
  assert.equal(JSON.parse(reopened.body).deployment.repositoryId, undefined);
  verifiedQualifier = "$LATEST";
  assert.equal((await send("GET", { token: tokens[0] })).statusCode, 503);
  registered = false;
  assert.equal((await send("GET", { token: tokens[0] })).statusCode, 404);
  assert.equal(accesses, 3);
  registered = true;
  verifiedQualifier = "2";
  delete productionDeployments.start;
  assert.equal((await send("POST", input)).statusCode, 404);
  assert.equal((await send("GET", { token: tokens[0] })).statusCode, 200);
  assert.equal((await send("POST", { token: tokens[0], body: rollback }, lifecycle)).statusCode, 200);
  assert.equal(rollbackCount, 1);
});

test("guided delivery setup uses the existing session, exact registered scope and optional protected port", async () => {
  const askPath = `/api/cloud/v1/organizations/${ids[0]}/projects/project/applications/ask/environments/preview/delivery/setup`;
  const calls = [];
  let connection;
  const { handle, register } = fixture({
    records: {
      async registryApplications(actor, organization, project) {
        return actor === "actor-0" && organization === ids[0] && project === "project"
          ? [{ id: "ask", environments: ["preview"] }]
          : null;
      },
    },
    config: {
      deliverySetup: {
        async execute({ actor, scope, intent, revalidate }) {
          assert.equal(await revalidate(), true);
          calls.push({ actor, scope, intent });
          return { status: 200, setup: {
            contract: "paige.cloud.delivery.setup.v1", scope, phase: "choose_ref",
            repository: { id: "1474828190", name: "Team/ask", internal: "private" },
            actions: { connect: true }, eligibleRefs: ["refs/heads/main"],
            authorityRef: "never forwarded", connection,
          } };
        },
      },
    },
  });
  await register(allowedEmails[0]);
  const invoke = (method, options, rawPath = askPath) => handle({ ...event(method, "", options), rawPath });
  assert.equal((await invoke("GET", {})).statusCode, 401);
  assert.equal((await invoke("GET", { token: tokens[0] }, askPath.replace(ids[0], ids[1]))).statusCode, 404);
  const result = await invoke("GET", { token: tokens[0] });
  assert.equal(result.statusCode, 200);
  assert.deepEqual(JSON.parse(result.body).repository, { id: "1474828190", name: "Team/ask" });
  assert.equal(JSON.parse(result.body).authorityRef, undefined);
  assert.equal(JSON.parse(result.body).connection, undefined);
  const intent = { action: "connect", operationId: ids[1], repositoryId: "1474828190", ref: "refs/heads/main" };
  assert.equal((await invoke("POST", { token: tokens[0], from: "https://untrusted.example.test", body: intent })).statusCode, 403);
  assert.equal((await invoke("POST", { token: tokens[0], body: { ...intent, ref: "refs/tags/main" } })).statusCode, 400);
  assert.equal((await invoke("POST", { token: tokens[0], body: intent })).statusCode, 200);
  assert.deepEqual(calls[1], { actor: "actor-0", scope: { organization: ids[0], project: "project", application: "ask", environment: "preview" }, intent });
  assert.equal(calls.length, 2);
  const { action, ...receipt } = intent;
  connection = { ...receipt, internal: "never forwarded" };
  assert.deepEqual(JSON.parse((await invoke("GET", { token: tokens[0] })).body).connection, receipt);
  connection = { ...receipt, repositoryId: "123" };
  assert.equal(JSON.parse((await invoke("GET", { token: tokens[0] })).body).connection, undefined);
  connection = { ...receipt, ref: "refs/heads/feature//unavailable" };
  assert.equal(JSON.parse((await invoke("GET", { token: tokens[0] })).body).connection, undefined);
  assert.equal((await fixture().handle({ ...event("GET", "", { token: tokens[0] }), rawPath: askPath })).statusCode, 404);
});

async function githubDeliveryFixture() {
  const scopePath = `/api/cloud/v1/organizations/${ids[0]}/projects/team/applications/product/environments/preview/delivery/setup`;
  const writes = [];
  const provider = [];
  const state = { now: 1_000_000, role: "owner", repository: "Example/Product", admin: true, installed: false,
    providerRepository: "Example/Product", repositoryId: null, witness: "a".repeat(64) };
  const installationRecords = createGitHubRepositoryInstallationRecords(async (sql, values) => {
    const { organization, project, application, environment, ...fields } = values;
    const operation = { ...fields, scope: { organization, project, application, environment } };
    if (sql.includes("read_github_repository_installation_scope_v1(")) {
      if (fields.actor !== "actor-0" || organization !== ids[0] || state.role !== "owner") return null;
      return { repository: state.repository, repositoryId: state.repositoryId, witness: state.witness };
    }
    if (sql.includes("read_github_repository_installation_v1(")) {
      const prior = writes.find(row => row.operationId === fields.operationId &&
        row.installationId === fields.installationId && row.witness === fields.witness && row.expiresAt === fields.expiresAt);
      return prior ? { ...prior, repository: prior.repository.toLowerCase() } : null;
    }
    assert.match(sql, /record_github_repository_installation_v1\(/);
    assert.equal(fields.witness, state.witness);
    assert.ok(Date.parse(fields.expiresAt) > state.now);
    writes.push(operation);
    return { operationId: fields.operationId, replayed: false };
  });
  const githubDeliveryAuthorization = createGitHubDeliveryAuthorization({
    origin, appSlug: "paige-cloud-example", clientId: "Iv1.test-client", clientSecret: "x".repeat(40),
    stateKey: Buffer.alloc(32, 2), clock: () => state.now,
    ...installationRecords,
    async request(url, options) {
      provider.push({ url, options });
      if (url === "https://github.com/login/oauth/access_token") {
        if (options.body.get("code") !== "issued-code") return Response.json({ error: "bad_verification_code" });
        return Response.json({ access_token: "ghu_fixture_token_12345", refresh_token: "not_persisted" });
      }
      if (url === "https://api.github.com/user") {
        if (state.withdrawOnRead) state.role = "member";
        if (state.expireOnRead) state.now += 600_000;
        if (state.changeOnRead) state.witness = "b".repeat(64);
        return Response.json({ id: 137 });
      }
      if (url === "https://api.github.com/user/installations?per_page=100&page=1") {
        const installations = state.installed ? [{ id: 42, app_slug: "paige-cloud-example", account: { login: "Example" },
          repository_selection: "selected", suspended_at: null, permissions: { contents: "read", metadata: "read" } }] : [];
        return Response.json({ total_count: installations.length, installations });
      }
      assert.equal(url, "https://api.github.com/user/installations/42/repositories?per_page=100&page=1");
      assert.equal(options.headers.authorization, "Bearer ghu_fixture_token_12345");
      return Response.json({ repositories: [{ id: 291, full_name: state.providerRepository, permissions: { admin: state.admin } }] });
    },
    async recordAuthorization(proof, revalidate) {
      assert.equal(Object.isFrozen(proof) && Object.isFrozen(proof.scope), true);
      return installationRecords.recordAuthorization(proof, revalidate);
    },
  });
  const { handle, register } = fixture({
    records: {
      async registryProjects(actor, organization) {
        return actor === "actor-0" && organization === ids[0] ? [{ id: "team", role: state.role }] : [];
      },
      async registryApplications(actor, organization, project) {
        return actor === "actor-0" && organization === ids[0] && project === "team"
          ? [{ id: "product", sourceRepository: state.repository, environments: ["preview"] }]
          : [];
      },
    },
    config: { deliverySetup: { execute: async () => { throw new Error("wrong port"); } }, githubDeliveryAuthorization },
  });
  await register(allowedEmails[0]);
  await register(allowedEmails[1]);
  const start = (options = {}) => handle({
    ...event("POST", "", { token: tokens[0], body: { action: "authorize" }, ...options }), rawPath: scopePath,
  });
  const returnFromGitHub = (path, query, options = {}) => handle({
    ...event("GET", "", { token: tokens[0], ...options }), rawPath: path, rawQueryString: new URLSearchParams(query).toString(),
  });
  const installation = async () => {
    const oauth = new URL(JSON.parse((await start()).body).authorizationUrl);
    assert.equal(oauth.origin + oauth.pathname, "https://github.com/login/oauth/authorize");
    const response = await returnFromGitHub(githubDeliveryCallbackPath, {
      state: oauth.searchParams.get("state"), code: "issued-code",
    });
    assert.equal(response.statusCode, 303);
    return new URL(response.headers.location);
  };
  const exchange = async (install, options, extra = {}) => {
    const response = await returnFromGitHub(githubDeliverySetupPath, {
      state: install.searchParams.get("state"), installation_id: "42", setup_action: "install", ...extra,
    }, options);
    if (response.statusCode === 303) state.installed = true;
    return response;
  };
  return { start, installation, exchange, returnFromGitHub, state, writes, provider };
}

test("ordinary PAIGE account installs its GitHub App and records only verified repository authority", async () => {
  const flow = await githubDeliveryFixture();
  const install = await flow.installation();
  assert.equal(install.origin + install.pathname, "https://github.com/apps/paige-cloud-example/installations/new");
  const next = await flow.exchange(install);
  assert.equal(next.statusCode, 303);
  assert.equal(next.headers["cache-control"], "no-store");
  const oauth = new URL(next.headers.location);
  assert.equal(oauth.origin + oauth.pathname, "https://github.com/login/oauth/authorize");
  assert.equal(oauth.searchParams.get("redirect_uri"), origin + githubDeliveryCallbackPath);
  assert.deepEqual(flow.provider.map(call => call.url), ["https://github.com/login/oauth/access_token",
    "https://api.github.com/user/installations?per_page=100&page=1"]);
  const callback = await flow.returnFromGitHub(githubDeliveryCallbackPath, {
    state: oauth.searchParams.get("state"), code: "issued-code",
  });
  assert.equal(callback.statusCode, 303);
  const deploymentUrl = `/mission-control#projects/${ids[0]}/team/deployments?application=product&environment=preview`;
  assert.equal(callback.headers.location, deploymentUrl);
  const verifier = flow.provider.findLast(call => call.url === "https://github.com/login/oauth/access_token")
    .options.body.get("code_verifier");
  assert.equal(oauth.searchParams.get("code_challenge"), createHash("sha256").update(verifier).digest("base64url"));
  assert.equal(flow.provider.every(({ options }) => options.redirect === "error"), true);
  assert.equal(flow.writes.length, 1);
  const [{ operationId, ...proof }] = flow.writes;
  assert.match(operationId, /^[a-f0-9-]{36}$/);
  assert.deepEqual(proof, { actor: "actor-0", scope: { organization: ids[0], project: "team", application: "product",
    environment: "preview" }, installationId: "42", repositoryId: "291", repository: "Example/Product", githubUserId: "137",
    witness: "a".repeat(64), expiresAt: new Date(flow.state.now + 600_000).toISOString() });
  const providerCalls = flow.provider.length;
  const repeat = await flow.returnFromGitHub(githubDeliveryCallbackPath, {
    state: oauth.searchParams.get("state"), code: "issued-code",
  });
  assert.equal(repeat.statusCode, 303);
  assert.equal(repeat.headers.location, deploymentUrl);
  assert.equal(flow.provider.length, providerCalls);
  assert.equal(flow.writes.length, 1);
});

test("GitHub consent expiring during provider verification cannot reach the receipt writer", async () => {
  const flow = await githubDeliveryFixture();
  const next = await flow.exchange(await flow.installation());
  flow.state.expireOnRead = true;
  const result = await flow.returnFromGitHub(githubDeliveryCallbackPath, {
    state: new URL(next.headers.location).searchParams.get("state"), code: "issued-code",
  });
  assert.equal(result.statusCode, 409);
  assert.equal(flow.writes.length, 0);
});

test("GitHub receipt requires the current registration witness and the already known immutable repository ID", async () => {
  for (const changes of [{ changeOnRead: true }, { repositoryId: "292" }]) {
    const flow = await githubDeliveryFixture();
    Object.assign(flow.state, changes);
    const next = await flow.exchange(await flow.installation());
    assert.equal((await flow.returnFromGitHub(githubDeliveryCallbackPath, {
      state: new URL(next.headers.location).searchParams.get("state"), code: "issued-code",
    })).statusCode, 409);
    assert.equal(flow.writes.length, 0);
  }
});

test("GitHub returns deny missing, foreign, expired, changed and unverified repository authority", async () => {
  const flow = await githubDeliveryFixture();
  const { start, installation, exchange, returnFromGitHub, state, writes, provider } = flow;
  assert.equal((await start({ from: "https://other.example" })).statusCode, 403);
  state.role = "member";
  assert.equal((await start()).statusCode, 404);
  state.role = "owner";
  const install = await installation();
  assert.equal((await exchange(install, { token: undefined })).statusCode, 401);
  assert.equal((await exchange(install, { token: tokens[1] })).statusCode, 409);
  assert.equal((await exchange(install, {}, { state: "fake" })).statusCode, 409);
  assert.equal((await exchange(install, {}, { setup_action: "request" })).statusCode, 409);
  assert.equal((await exchange(install, {}, { installation_id: "../42" })).statusCode, 409);
  const oauth = new URL((await exchange(install)).headers.location);
  const query = { state: oauth.searchParams.get("state"), code: "issued-code" };
  const finish = () => returnFromGitHub(githubDeliveryCallbackPath, query);
  const beforeDeniedCallbacks = provider.length;
  assert.equal((await returnFromGitHub(githubDeliveryCallbackPath, Object.entries(query).concat([["code", "second"]]))).statusCode, 409);
  state.repository = "Other/Changed";
  assert.equal((await finish()).statusCode, 409);
  assert.equal(provider.length, beforeDeniedCallbacks);
  state.repository = "Example/Product";
  state.admin = false;
  assert.equal((await finish()).statusCode, 409);
  state.admin = true;
  state.providerRepository = "Other/Changed";
  assert.equal((await finish()).statusCode, 409);
  state.providerRepository = "Example/Product";
  state.withdrawOnRead = true;
  assert.equal((await finish()).statusCode, 409);
  state.role = "owner";
  state.now += 600_000;
  assert.equal((await exchange(install)).statusCode, 409);
  assert.equal((await finish()).statusCode, 409);
  assert.equal(writes.length, 0);
});

test("verified GitHub branch changes reach the existing deployment intake without a customer session", async () => {
  const changes = [];
  let result = "accepted";
  const webhookSecret = "test-only-signing-key-over-thirty-two-characters";
  const githubDeploymentEvents = createGitHubDeploymentEvents({
    webhookSecret,
    async acceptPush(push) {
      changes.push(push);
      return result;
    },
  });
  const { handle } = fixture({ config: { githubDeploymentEvents } });
  const before = "a".repeat(40);
  const after = "b".repeat(40);
  const payload = { installation: { id: 42 }, repository: { id: 291 }, ref: "refs/heads/main",
    before, after, deleted: false, organization: "never-trusted", head_commit: { message: "ignored" } };
  function delivery(fields, { type = "push", signature, encoded = false } = {}) {
    const body = Buffer.from(JSON.stringify({ ...payload, ...fields }));
    return handle({
      ...event("POST", ""), rawPath: githubDeploymentWebhookPath, isBase64Encoded: encoded,
      headers: { "x-paige-cloud-edge": defaultEdgeKey, "x-github-event": type, "x-github-delivery": ids[0],
        "x-hub-signature-256": signature ?? "sha256=" + createHmac("sha256", webhookSecret).update(body).digest("hex") },
      body: body.toString(encoded ? "base64" : "utf8"),
    });
  }
  assert.equal((await delivery({}, { signature: "sha256=" + "0".repeat(64) })).statusCode, 401);
  assert.equal((await delivery({}, { type: "pull_request" })).statusCode, 204);
  assert.equal((await delivery({ ref: "refs/tags/v1" })).statusCode, 204);
  assert.equal((await delivery({ ref: "refs/heads/feature/../main" })).statusCode, 400);
  assert.equal((await delivery({ after: [after] })).statusCode, 400);
  assert.equal(changes.length, 0);
  assert.equal((await delivery({})).statusCode, 202);
  assert.equal((await delivery({ ref: "refs/heads/preview/v1.2" }, { encoded: true })).statusCode, 202);
  assert.equal((await delivery({ ref: "refs/heads/preview/v1.2", deleted: true, after: "0".repeat(40) })).statusCode, 202);
  assert.deepEqual(changes[0], { deliveryId: ids[0], installationId: "42", repositoryId: "291",
    ref: "refs/heads/main", previousCommit: before, commit: after });
  assert.equal(changes[1].ref, "refs/heads/preview/v1.2");
  assert.equal(changes[2].commit, null);
  result = "duplicate";
  assert.equal((await delivery({})).statusCode, 202);
  result = "ineligible";
  assert.equal((await delivery({})).statusCode, 204);
  result = "outcome_unknown";
  assert.equal((await delivery({})).statusCode, 503);
});

test("GitHub repository removal and suspension reach protected reconciliation before acknowledgment", async () => {
  const received = [];
  const secret = "test-only-signing-key-over-thirty-two-characters";
  const receive = createGitHubDeploymentEvents({ webhookSecret: secret,
    acceptPush: () => assert.fail("installation changes are not pushes"),
    async reconcileInstallation(change) {
      received.push(change);
      return change.action === "suspend" ? "outcome_unknown" : "accepted";
    },
  });
  function deliver(type, payload, authorized = true) {
    const body = JSON.stringify(payload);
    const signature = authorized ? createHmac("sha256", secret).update(body).digest("hex") : "0".repeat(64);
    return receive({ headers: { "x-github-event": type, "x-github-delivery": ids[0], "x-hub-signature-256": `sha256=${signature}` }, body });
  }
  const removal = { action: "removed", installation: { id: 42 }, repositories_removed: [{ id: 291, full_name: "example/product" }],
    organization: { id: 56 } };
  assert.equal(await deliver("installation_repositories", removal, false), 401);
  assert.equal(await deliver("installation_repositories", { ...removal, repositories_removed: [{ id: "291" }] }), 400);
  assert.equal(await deliver("installation_repositories", removal), 202);
  assert.equal(await deliver("installation", { action: "suspend", installation: { id: 42 } }), 503);
  assert.deepEqual(received, [
    { deliveryId: ids[0], installationId: "42", type: "installation_repositories", action: "removed", repositoryIds: ["291"] },
    { deliveryId: ids[0], installationId: "42", type: "installation", action: "suspend", repositoryIds: [] },
  ]);
});

test("a configured GitHub deployment route recovers in the same Accounts process after an unavailable dependency", async () => {
  const secret = "a-fixture-webhook-signing-key-for-warm-recovery";
  let online = false;
  let loads = 0;
  let work = 0;
  let time = 0;
  const mounted = createRecoveringGitHubDeploymentPorts(async () => {
    loads += 1;
    if (!online) throw new Error("fixture secret unavailable");
    return {
      githubDeliveryAuthorization: { async begin() { return "https://github.com/apps/paige-fixture/installations/new"; },
        async resume() { return "/mission-control#deployments"; } },
      githubDeploymentEvents: createGitHubDeploymentEvents({ webhookSecret: secret,
        async acceptPush() { work += 1; return "accepted"; } }),
    };
  }, () => time);
  const { handle, register, request } = fixture({ records: {
    async registryApplications() { return [{ id: "product", environments: ["preview"] }]; },
  }, config: { ...mounted, deliverySetup: { execute: () => assert.fail("native App authorization uses its protected port") } } });
  assert.equal((await register(allowedEmails[0])).statusCode, 204);
  assert.equal(loads, 0);

  const body = JSON.stringify({ ref: "refs/heads/main", installation: { id: 42 }, repository: { id: 291 },
    before: "a".repeat(40), after: "b".repeat(40), deleted: false });
  const pushEvent = { ...event("POST", ""), rawPath: githubDeploymentWebhookPath, body };
  assert.equal((await handle(pushEvent)).statusCode, 401);
  assert.equal(loads, 0);
  pushEvent.headers["x-github-event"] = "push";
  pushEvent.headers["x-github-delivery"] = ids[0];
  pushEvent.headers["x-hub-signature-256"] = "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
  const setup = { ...event("POST", "", { token: tokens[0], body: { action: "authorize" } }),
    rawPath: `/api/cloud/v1/organizations/${ids[0]}/projects/team/applications/product/environments/preview/delivery/setup` };
  const failed = await Promise.all([handle(pushEvent), handle(pushEvent)]);
  assert.deepEqual(failed.map(result => result.statusCode), [503, 503]);
  assert.equal(loads, 1);
  assert.equal(work, 0);
  assert.equal((await handle(setup)).statusCode, 503);
  assert.equal((await request("GET", "/account", { token: tokens[0] })).statusCode, 200);

  online = true;
  assert.equal((await handle(pushEvent)).statusCode, 202);
  assert.equal((await handle(setup)).statusCode, 200);
  assert.equal(work, 1);
  assert.equal(loads, 3);
  time = 60_000;
  online = false;
  assert.equal((await handle(pushEvent)).statusCode, 503);
  assert.equal(work, 1);
  online = true;
  assert.equal((await handle(pushEvent)).statusCode, 202);
  assert.equal(work, 2);
});
