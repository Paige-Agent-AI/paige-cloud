import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../../../site/account.js", import.meta.url), "utf8");
const start = source.indexOf("async function showWorkspace()");
const end = source.indexOf("async function showProfile()", start);
assert.ok(start >= 0 && end > start);
const organization = { id: "synthetic-org", name: "Qualification", role: "owner" };
const account = { number: "100000000001", email: "fixture@example.test", organizations: [organization] };

function error(status, code) {
  return Object.assign(new Error(code), { status, code });
}

function harness({
  write = async () => organization,
  read = async () => account,
  existing = [],
  scoped = false
} = {}) {
  let submit;
  let running;
  const calls = [];
  const renders = [];
  let focused = 0;
  let routeRenders = 0;
  const button = {};
  const form = {
    elements: { name: { value: "Qualification" } },
    addEventListener(name, fn) { assert.equal(name, "submit"); submit = fn; },
    querySelector() { return button; }
  };
  const status = {};
  const root = { hidden: true };
  const accountNumber = { textContent: account.number };
  const context = vm.createContext({
    workspaceClosed: false, organizations: existing, organizationControl: { value: organization.id }, status,
    find(selector) {
      if (selector.includes("data-account-form")) return form;
      if (selector.includes("data-account-number")) return accountNumber;
      if (selector === "#organizations-heading") return { focus() { focused++; } };
      if (selector === "[data-account-content]") return root;
      return {};
    },
    run(selected, fn) {
      assert.equal(selected, button);
      running = fn();
      return running;
    },
    async request(route, method = "GET") {
      calls.push(method + " " + route);
      return method === "POST" ? write() : read();
    },
    async readAccount() { calls.push("GET /account"); return read(); },
    initializeDeliveryRecovery() {},
    commercialReady: false, developerReady: false, missionViewsReady: false, commandReady: false,
    setMissionMenu() {},
    renderOrganizations(records, selected) {
      renders.push([Array.from(records), selected]);
      context.organizations = records;
    },
    projectWorkspaceRoute() { return scoped ? {} : null; },
    renderMissionRoute() { routeRenders++; }
  });
  vm.runInContext(source.slice(start, end), context);
  return {
    status, calls, renders, root, context,
    get focused() { return focused; },
    get routeRenders() { return routeRenders; },
    async submit(useFallback = false) {
      submit({ preventDefault() {}, currentTarget: form, submitter: useFallback ? null : button });
      return running;
    }
  };
}

test("the ordinary first-organization success renders and focuses it", async () => {
  const h = harness();
  await h.submit(true);
  assert.deepEqual(h.calls, ["POST /organizations"]);
  assert.deepEqual(h.renders, [[[organization], organization.id]]);
  assert.equal(h.status.textContent, "Organization created.");
  assert.equal(h.focused, 1);
});

test("an already-existing first organization refreshes current memberships once", async () => {
  const h = harness({ write: async () => { throw error(409, "organization_exists"); }, scoped: true });
  await h.submit();
  assert.deepEqual(h.calls, ["POST /organizations", "GET /account"]);
  assert.deepEqual(h.renders, [[[organization], organization.id]]);
  assert.match(h.status.textContent, /existing organization/);
  assert.equal(h.routeRenders, 1);
  assert.equal(h.focused, 1);
});

test("a lost or uncertain write response reconciles without another create", async () => {
  for (const failure of [new TypeError("Connection interrupted"), error(503, "accounts_unavailable")]) {
    const h = harness({ write: async () => { throw failure; } });
    await h.submit();
    assert.deepEqual(h.calls, ["POST /organizations", "GET /account"]);
    assert.match(h.status.textContent, /existing organization/);
  }
});

test("an absent or different account result cannot confirm setup", async () => {
  for (const result of [{ ...account, organizations: [] }, { ...account, number: "100000000002" }, null]) {
    const h = harness({ write: async () => { throw error(409, "organization_exists"); }, read: async () => result });
    await assert.rejects(h.submit(), /Could not confirm/);
    assert.deepEqual(h.calls, ["POST /organizations", "GET /account"]);
    assert.deepEqual(h.renders, []);
  }
});

test("denial and other known write errors remain ordinary failures", async () => {
  for (const code of [400, 401, 403, 409]) {
    const failure = error(code, "other");
    const h = harness({ write: async () => { throw failure; } });
    await assert.rejects(h.submit(), value => value === failure);
    assert.deepEqual(h.calls, ["POST /organizations"]);
    assert.deepEqual(h.renders, []);
  }
});

test("duplicate submissions and stale setup after membership do not issue more writes", async () => {
  let finish;
  const h = harness({ write: () => new Promise(resolve => { finish = resolve; }) });
  const first = h.submit();
  const repeated = h.submit();
  assert.deepEqual(h.calls, ["POST /organizations"]);
  finish(organization);
  await Promise.all([first, repeated]);
  await h.submit();
  assert.deepEqual(h.calls, ["POST /organizations"]);
  const known = harness({ existing: [organization] });
  await known.submit();
  assert.deepEqual(known.calls, []);
});

test("a cross-tab session change during reconciliation withholds stale membership", async () => {
  let finish;
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const h = harness({
    write: async () => { throw error(409, "organization_exists"); },
    read: () => { entered(); return new Promise(resolve => { finish = resolve; }); }
  });
  const pending = h.submit();
  await started;
  h.context.workspaceClosed = true;
  finish(account);
  await pending;
  assert.deepEqual(h.renders, []);
});

test("first load and refresh or provider return use the fresh account membership", async () => {
  for (const memberships of [[], [organization]]) {
    const h = harness({ read: async () => ({ ...account, organizations: memberships }), scoped: true });
    await h.context.showWorkspace();
    assert.deepEqual(h.calls, ["GET /account"]);
    assert.deepEqual(h.renders, [[memberships, undefined]]);
    assert.equal(h.root.hidden, false);
    assert.equal(h.routeRenders, 1);
  }
});
