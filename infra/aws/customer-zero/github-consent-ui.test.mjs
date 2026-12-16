import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../../../site/account.js", import.meta.url), "utf8");
const start = source.indexOf("function productionRepositoryPanel(");
const end = source.indexOf("function deploymentEvidenceItem(", start);
assert.ok(start >= 0 && end > start);
const scope = { organization: "fixture-org", project: "qualification", application: "probe", environment: "production" };
const repository = { id: "101", name: "sample/site" };
const route = "/api/cloud/v1/fixtures/probe/environments/production/delivery/setup";

function element() {
  const handlers = new Map();
  return {
    hidden: true, open: true, isConnected: true, textContent: "", value: "",
    addEventListener(name, handler) { handlers.set(name, handler); },
    focus() {},
    fire(name) { return handlers.get(name)?.(); }
  };
}

function setup(
  initial,
  authorize = { scope, authorizationUrl: "https://github.com/login/oauth/authorize?state=fixture" }
) {
  const requests = [];
  const locations = [];
  let access = initial;
  const elements = Object.fromEntries([
    "[role=status]", "[data-authorize]", "[data-repository-target]", "[data-github-access]",
    "[data-branch]", "[data-connect]", "[data-refresh]", "[data-source]", "[data-save-source]"
  ].map(selector => [selector, element()]));
  elements["[data-branch]"].querySelector = () => element();
  elements["[data-source]"].querySelector = () => element();
  const panel = element();
  panel.querySelector = selector => elements[selector];
  const context = vm.createContext({
    encodeURIComponent,
    URL,
    document: { createElement() { return panel; } },
    location: { assign(href) { locations.push(href); } },
    async requestJson(path, method, body) {
      requests.push({ path, method, body });
      if (method === "POST") return authorize;
      if (access instanceof Error) throw access;
      return access;
    }
  });
  vm.runInContext(source.slice(start, end), context);
  context.productionRepositoryPanel({ id: "probe", name: "Qualification app" }, "/fixtures", scope, () => true);
  return { panel, elements, requests, locations, set(value) { access = value; } };
}

function state(phase, extras = {}) {
  return { phase, scope, repository, ...extras };
}

test("the pre-consent view identifies the app and repository and offers narrow GitHub guidance", async () => {
  const h = setup(state("authorization_required"));
  await h.panel.fire("toggle");
  assert.deepEqual(h.requests.map(x => [x.path, x.method]), [[route, "GET"]]);
  assert.equal(h.elements["[data-authorize]"].hidden, false);
  assert.equal(h.elements["[data-github-access]"].hidden, false);
  assert.match(h.elements["[data-repository-target]"].textContent, /Qualification app.*sample\/site/);
  assert.match(h.panel.innerHTML, /PAIGE Cloud GitHub App.*repository metadata and contents/);
  assert.match(h.panel.innerHTML, /Only select repositories/);
  assert.match(h.panel.innerHTML, /Installed GitHub Apps.*Authorized GitHub Apps/);
  await h.elements["[data-authorize]"].fire("click");
  assert.deepEqual(h.requests.map(x => x.method), ["GET", "POST"]);
  assert.equal(h.locations.length, 1);
});

test("after returning from GitHub, refresh can recognize current authorization without reinstalling", async () => {
  const h = setup(state("authorization_required"));
  await h.panel.fire("toggle");
  h.set(state("review_required"));
  await h.elements["[data-refresh]"].fire("click");
  assert.equal(h.elements["[data-authorize]"].hidden, true);
  assert.equal(h.elements["[data-branch]"].hidden, false);
  assert.match(h.elements["[role=status]"].textContent, /GitHub access is available/);
  await h.elements["[data-authorize]"].fire("click");
  assert.deepEqual(h.requests.map(x => x.method), ["GET", "GET"]);
});

test("a saved binding shows the exact branch and separately describes publication eligibility", async () => {
  const h = setup(state("connected", {
    connection: { ref: "refs/heads/main" },
    // Setup is a repository response. Unrelated claims cannot turn it into a publish decision.
    canPublish: true,
    remainingDeployments: 10,
  }));
  await h.panel.fire("toggle");
  assert.match(h.elements["[role=status]"].textContent, /sample\/site is connected to main/);
  assert.match(h.elements["[role=status]"].textContent, /Hosting and publication require separate eligibility/);
  assert.doesNotMatch(h.panel.innerHTML, /<button\b[^>]*>\s*(?:Deploy|Publish)\b/i);
  for (const selector of ["[data-authorize]", "[data-connect]", "[data-source]"]) {
    assert.equal(h.elements[selector].hidden, true);
  }
  for (const selector of ["[data-authorize]", "[data-connect]", "[data-save-source]"]) {
    await h.elements[selector].fire("click");
  }
  assert.deepEqual(h.requests.map(x => x.method), ["GET"]);
});

test("return after cancellation retains the ordinary read and never initiates authorization automatically", async () => {
  const h = setup(state("authorization_required"));
  await h.panel.fire("toggle");
  await h.elements["[data-refresh]"].fire("click");
  assert.deepEqual(h.requests.map(x => x.method), ["GET", "GET"]);
  assert.deepEqual(h.locations, []);
});

test("an unverified response clears previously shown setup guidance", async () => {
  for (const response of [
    state("authorization_required", { scope: { ...scope, project: "foreign" } }),
    state("connected", { connection: { ref: "" } }),
    Object.assign(new Error("Denied"), { status: 403 })
  ]) {
    const h = setup(state("authorization_required"));
    await h.panel.fire("toggle");
    h.set(response);
    await h.elements["[data-refresh]"].fire("click");
    assert.equal(h.elements["[data-authorize]"].hidden, true);
    assert.equal(h.elements["[data-github-access]"].hidden, true);
    assert.equal(h.elements["[data-repository-target]"].textContent, "");
    await h.elements["[data-authorize]"].fire("click");
    assert.deepEqual(h.requests.map(x => x.method), ["GET", "GET"]);
  }
});

test("authorization navigation retains the original scoped GitHub destination validation", async () => {
  const h = setup(state("authorization_required"), {
    scope, authorizationUrl: "https://example.test/login/oauth/authorize"
  });
  await h.panel.fire("toggle");
  await h.elements["[data-authorize]"].fire("click");
  assert.deepEqual(h.locations, []);
});
