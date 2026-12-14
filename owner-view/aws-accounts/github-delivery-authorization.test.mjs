import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createGitHubDeliveryAuthorization } from "./github-delivery-authorization.mjs";

const origin = "https://cloud.example.test";
const callback = origin + "/api/cloud/v1/delivery/github/callback";
const appSlug = "paige-deployments";
const repository = "ExampleOrg/preview-source";
const actor = "10000000-0000-4000-8000-000000000001";
const scope = { organization: actor, project: "project", application: "application", environment: "preview" };
const sessionBinding = "current-browser";
const witness = "a".repeat(64);
const target = { id: 123, app_slug: appSlug, account: { login: "ExampleOrg" },
  repository_selection: "selected", suspended_at: null, permissions: { contents: "read", metadata: "read" } };
const other = { ...target, id: 456, account: { login: "OtherOrg" } };
const eligibleRepo = { id: 89, full_name: repository, permissions: { admin: true }, disabled: false, archived: false };

function fixture({ selectedScope = scope, allowProductionConsent = false, unifiedReleaseApp = false } = {}) {
  let now = Date.parse("2026-12-10T12:00:00Z");
  const calls = [];
  const challenges = new Map();
  const receipts = new Map();
  const controls = { registration: { repository, repositoryId: "89", witness },
    pages: [{ total_count: 2, installations: [other, target] }], repository: eligibleRepo, signedIn: true, subject: 66 };
  const authorization = createGitHubDeliveryAuthorization({
    origin, appSlug, clientId: "public-fixture-id", clientSecret: "f".repeat(40), stateKey: Buffer.alloc(32, 2),
    clock: () => now, allowProductionConsent, unifiedReleaseApp,
    readRegistration: async request => request.actor === actor &&
      Object.keys(selectedScope).every(key => request.scope[key] === selectedScope[key]) ? controls.registration : null,
    async readAuthorization(operation) {
      calls.push(["read", operation.operationId, operation.installationId]);
      return receipts.get(operation.operationId) ?? null;
    },
    async recordAuthorization(proof, current) {
      if (!await current()) return false;
      calls.push(["write", proof.operationId, proof.installationId, proof.repositoryId]);
      receipts.set(proof.operationId, { ...proof, repository: proof.repository.toLowerCase() });
      return true;
    },
    async request(uri, options) {
      const url = new URL(uri);
      if (url.href === "https://github.com/login/oauth/access_token") {
        calls.push(["exchange"]);
        assert.equal(options.method, "POST");
        assert.equal(options.body.get("redirect_uri"), callback);
        const code = options.body.get("code");
        const expectedChallenge = challenges.get(code);
        assert.ok(expectedChallenge, "each OAuth code can be exchanged once");
        assert.equal(createHash("sha256").update(options.body.get("code_verifier")).digest("base64url"), expectedChallenge);
        challenges.delete(code);
        return Response.json({ access_token: "ghu_fixture_user_access_token" });
      }
      assert.equal(url.origin, "https://api.github.com");
      assert.equal(options.headers.authorization, "Bearer ghu_fixture_user_access_token");
      if (url.pathname === "/user/installations") {
        const page = Number(url.searchParams.get("page"));
        calls.push(["installations", page]);
        const reply = controls.pages[page - 1];
        return reply ? Response.json(reply, { headers: page < controls.pages.length || controls.neverEnds
          ? { link: '<https://api.github.com/user/installations?page=2>; rel="next"' } : {} })
          : new Response(null, { status: 403 });
      }
      if (url.pathname === "/user/installations/123/repositories") {
        calls.push(["repositories"]);
        return Response.json({ repositories: controls.repository ? [controls.repository] : [] });
      }
      if (url.pathname === "/user") {
        calls.push(["user"]);
        return Response.json({ id: controls.subject });
      }
      assert.fail("Unexpected provider route " + url.pathname);
    },
  });

  const beginConsent = () => authorization.begin({ scope: selectedScope, actor, sessionBinding });
  const begin = async () => new URL(await beginConsent());
  function resume(stage, query, binding = sessionBinding) {
    return authorization.resume({ stage, query, actor, sessionBinding: binding,
      currentSession: async () => controls.signedIn });
  }
  function oauth(url, code, binding = sessionBinding) {
    assert.equal(url.origin + url.pathname, "https://github.com/login/oauth/authorize");
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    challenges.set(code, url.searchParams.get("code_challenge"));
    return resume("callback", new URLSearchParams({ code, state: url.searchParams.get("state") }), binding);
  }
  return { begin, beginConsent, resume, oauth, controls, calls, advance: ms => { now += ms; } };
}

test("production consent keeps the registered target, repository and browser through one saved receipt", async () => {
  const selectedScope = { ...scope, environment: "production" };
  const f = fixture({ selectedScope, allowProductionConsent: true });
  const confirm = new URL(await f.oauth(await f.begin(), "production-discovery"));
  assert.equal(await f.oauth(confirm, "production-consent", "foreign-browser"), null);
  const result = await f.oauth(confirm, "production-consent");
  assert.match(result, /[?&]environment=production$/);
  assert.equal(await f.resume("callback", new URLSearchParams({
    code: "production-consent", state: confirm.searchParams.get("state"),
  })), result);
  assert.equal(f.calls.filter(([name]) => name === "write").length, 1);
  assert.equal(f.calls.filter(([name]) => name === "exchange").length, 2);
});

test("production can reuse an organization-wide read-only release App for an enrolled repository", async () => {
  const selectedScope = { ...scope, environment: "production" };
  const installed = { ...target, repository_selection: "all",
    permissions: { actions: "read", contents: "read", metadata: "read", pull_requests: "read" } };
  const f = fixture({ selectedScope, allowProductionConsent: true, unifiedReleaseApp: true });
  f.controls.pages = [{ total_count: 1, installations: [installed] }];
  const confirmed = new URL(await f.oauth(await f.begin(), "one-app-discovery"));
  const destination = await f.oauth(confirmed, "one-app-consent");
  assert.match(destination, /[?&]environment=production$/);
  assert.deepEqual(f.calls.filter(([operation]) => operation === "write")[0].slice(2), ["123", "89"]);

  const foreign = fixture({ selectedScope, allowProductionConsent: true, unifiedReleaseApp: true });
  foreign.controls.pages = [{ total_count: 1, installations: [installed] }];
  foreign.controls.repository = { ...eligibleRepo, permissions: { admin: false } };
  const missingAdmin = new URL(await foreign.oauth(await foreign.begin(), "second-discovery"));
  assert.equal(await foreign.oauth(missingAdmin, "second-consent"), null);
  assert.ok(!foreign.calls.some(([operation]) => operation === "write"));

  const preview = fixture({ unifiedReleaseApp: true });
  preview.controls.pages = [{ total_count: 1, installations: [installed] }];
  assert.equal(await preview.oauth(await preview.begin(), "legacy-preview"), null);
});

test("production admission is closed unless enabled, even for an already-issued callback", async () => {
  const selectedScope = { ...scope, environment: "production" };
  const enabled = fixture({ selectedScope, allowProductionConsent: true });
  const disabled = fixture({ selectedScope });
  assert.equal(await disabled.beginConsent(), null);
  const initial = await enabled.begin();
  assert.equal(await disabled.oauth(initial, "disabled-code"), null);
  assert.deepEqual(disabled.calls, []);
  const staging = fixture({ selectedScope: { ...scope, environment: "staging" }, allowProductionConsent: true });
  assert.equal(await staging.beginConsent(), null);
});

test("existing installation is discovered from the user token, then the same scoped receipt is recovered before OAuth replay", async () => {
  const f = fixture();
  f.controls.pages = [{ total_count: 2, installations: [other] }, { total_count: 2, installations: [target] }];
  const discovery = await f.begin();
  const confirmed = new URL(await f.oauth(discovery, "first-code"));
  assert.notEqual(confirmed.searchParams.get("code_challenge"), discovery.searchParams.get("code_challenge"));
  assert.deepEqual(f.calls, [["exchange"], ["installations", 1], ["installations", 2], ["user"]]);
  const result = await f.oauth(confirmed, "second-code");
  assert.match(result, /^\/mission-control#projects\/.*\/project\/deployments\?application=application&environment=preview$/);
  const writes = f.calls.filter(([name]) => name === "write");
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].slice(2), ["123", "89"]);
  assert.equal(await f.resume("callback", new URLSearchParams({
    code: "second-code", state: confirmed.searchParams.get("state"),
  })), result);
  assert.equal(f.calls.filter(([name]) => name === "exchange").length, 2);
  assert.deepEqual(f.calls.at(-1), ["read", writes[0][1], "123"]);
});

test("an authoritative absence follows the ordinary installation setup path", async () => {
  const f = fixture();
  f.controls.pages = [{ total_count: 1, installations: [other] }];
  const install = new URL(await f.oauth(await f.begin(), "discovery"));
  assert.equal(install.origin + install.pathname, "https://github.com/apps/paige-deployments/installations/new");
  const authorize = new URL(await f.resume("setup", new URLSearchParams({
    state: install.searchParams.get("state"), installation_id: "123", setup_action: "install",
  })));
  f.controls.pages = [{ total_count: 1, installations: [target] }];
  assert.match(await f.oauth(authorize, "installed-code"), /^\/mission-control#/);
  assert.equal(f.calls.filter(([name]) => name === "write").length, 1);
});

test("provider ambiguity, suspension, broad access, incomplete pagination and unknown evidence fail closed", async () => {
  const cases = [
    [{ total_count: 2, installations: [target, { ...target, id: 789 }] }],
    [{ total_count: 1, installations: [{ ...target, suspended_at: "2026-12-10" }] }],
    [{ total_count: 1, installations: [{ ...target, repository_selection: "all" }] }],
    [{ total_count: 1, installations: [{ ...target, permissions: { ...target.permissions, checks: "write" } }] }],
    [{ total_count: 1, installations: [{ ...target, app_slug: "foreign" }] }],
    [{ total_count: 2, installations: [target] }],
    Array.from({ length: 11 }, (_, i) => ({ total_count: 11, installations: [{ ...other, id: 500 + i }] })),
    [],
  ];
  for (const pages of cases) {
    const f = fixture();
    f.controls.pages = pages;
    assert.equal(await f.oauth(await f.begin(), "discovery"), null);
    assert.ok(f.calls.filter(([name]) => name === "installations").length <= 10);
    assert.equal(f.calls.some(([name]) => name === "write" || name === "repositories"), false);
  }
});

test("installation changes, absent repo, non-admin and wrong immutable repository never record consent", async () => {
  for (const changed of [
    { pages: [{ total_count: 1, installations: [{ ...target, id: 987 }] }] },
    { pages: [{ total_count: 1, installations: [{ ...target, permissions: { ...target.permissions, checks: "write" } }] }] },
    { repository: null },
    { repository: { ...eligibleRepo, permissions: {} } },
    { repository: { ...eligibleRepo, permissions: { admin: false } } },
    { repository: { ...eligibleRepo, id: 90 } },
    { repository: { ...eligibleRepo, full_name: "ExampleOrg/wrong-repo" } },
    { subject: 67 },
    { signedIn: false },
  ]) {
    const f = fixture();
    const confirm = new URL(await f.oauth(await f.begin(), "initial"));
    Object.assign(f.controls, changed);
    assert.equal(await f.oauth(confirm, "final"), null);
    assert.equal(f.calls.some(([name]) => name === "write"), false);
  }
});

test("a fresh installation also rejects unexpected permissions before recording any consent", async () => {
  const f = fixture();
  f.controls.pages = [{ total_count: 0, installations: [] }];
  const install = new URL(await f.oauth(await f.begin(), "discovery"));
  const authorize = new URL(await f.resume("setup", new URLSearchParams({
    state: install.searchParams.get("state"), installation_id: "123", setup_action: "install",
  })));
  f.controls.pages = [{ total_count: 1, installations: [{ ...target, permissions: { ...target.permissions, checks: "write" } }] }];
  assert.equal(await f.oauth(authorize, "installed-code"), null);
  assert.equal(f.calls.some(([name]) => name === "repositories" || name === "write"), false);
});

test("the second callback keeps the original expiry and current browser scope", async () => {
  const f = fixture();
  const entry = await f.begin();
  assert.equal(await f.oauth(entry, "foreign", "different-browser"), null);
  const confirm = new URL(await f.oauth(entry, "in-scope"));
  f.advance(600_000);
  assert.equal(await f.oauth(confirm, "expired"), null);
  assert.equal(f.calls.filter(([name]) => name === "exchange").length, 1);
});
