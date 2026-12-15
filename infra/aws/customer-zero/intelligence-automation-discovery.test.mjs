import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { environmentServiceCatalog } from "../../../owner-view/aws-accounts/service-catalog.mjs";

// Test the actual browser function bodies without starting a server, authenticating
// a customer, or mounting any provider. Scope and catalog use the original contract.
const text = readFileSync(new URL("../../../site/account.js", import.meta.url), "utf8");
function section(start, end) {
  const a = text.indexOf(start), b = text.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, "original workbench source markers");
  return text.slice(a, b);
}

const scope = { organization: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", project: "neutral",
  application: "probe", environment: "development" };
const other = { ...scope, organization: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb" };

class Element {
  constructor(tag, cls, text = "") {
    this.tag = tag; this.className = cls; this.textContent = text;
    this.children = []; this.attrs = new Map(); this.isConnected = true;
    this.handlers = {};
  }
  append(...nodes) { this.children.push(...nodes); }
  after(node) { this.afterNode = node; }
  replaceChildren(...nodes) { this.children = nodes; this.textContent = nodes.join(""); }
  setAttribute(key, value) { this.attrs.set(key, value); }
  getAttribute(key) { return this.attrs.get(key); }
  removeAttribute(key) { this.attrs.delete(key); }
  addEventListener(key, handler) { this.handlers[key] = handler; }
  async click() { await this.handlers.click(); }
}
function children(node, tag) {
  return node.children.flatMap(child => child instanceof Element
    ? [...(child.tag === tag ? [child] : []), ...children(child, tag)] : []);
}
function catalog(target = scope) {
  return environmentServiceCatalog(target, { revision: 0, configuration: null }, { binding: null });
}
function harness(response = catalog(), target = scope) {
  let read = async () => response;
  const calls = [];
  const context = vm.createContext({
    URLSearchParams, encodeURIComponent, Date,
    commandElement: (...args) => new Element(...args),
    location: { hash: "#projects/neutral/service-intelligence" }, workspaceClosed: false,
    requestJson: async (...args) => { calls.push(args); return read(); },
    commercialDestinations: new Map([
      ["events", ["events", "Events, queues & jobs", "Event and job management is unavailable in this workspace."]],
      ["execution", ["execution", "Agent execution", "Agent execution is unavailable in this workspace."]]
    ]),
    commercialLink: (_, label) => new Element("a", "", label),
    scopeNavigationHref: route => "#" + route,
    projectWorkspaceRoute: () => ({ organization: target.organization, project: target.project })
  });
  vm.runInContext(section("function scopedEnvironmentPath", "const engineeringGrantId") +
    section("function addScopedServiceRecordCheck", "let pendingCommercialRestore") +
    section("function validCatalogServices", "function renderScopedServiceInventory"), context);
  const message = new Element("p");
  const open = (selected = true) => {
    context.showCommercialFamily(new Element("section"), new Element("h2"), message,
      ["Intelligence & Automation", "Automation", ["events", "execution"]],
      { id: target.organization, name: "Neutral" }, { id: target.project, name: "Probe" },
      selected ? { application: { id: target.application, name: "Probe" }, environment: target.environment } : undefined);
    return message.afterNode;
  };
  return { open, calls, context, changeResponse(fn) { read = fn; } };
}
const buttonOf = (row) => {
  const buttons = children(row, "button");
  assert.equal(buttons.length, 1, "one scoped read, no mutation control");
  return buttons[0];
};
const statusOf = row => children(row, "p").at(-1);

test("11/12 family exposes only an actual scoped catalog GET; preserves unverified states", async () => {
  const h = harness();
  const rows = children(h.open(), "div").filter(x => x.className === "commercial-service-row");
  assert.equal(rows.length, 2);
  for (const row of rows) {
    await buttonOf(row).click();
    assert.match(statusOf(row).textContent, /Entitlement: unknown.*Availability: unverified.*Evidence: unknown/i);
    assert.doesNotMatch(statusOf(row).textContent, /available now|ready|enabled|completed/i);
  }
  assert.deepEqual(h.calls, Array(2).fill(["/api/cloud/v1/organizations/" + scope.organization +
    "/projects/neutral/applications/probe/environments/development/services", "GET"]));
});

test("no read control or network request without registered environment selection", () => {
  const h = harness();
  assert.equal(children(h.open(false), "button").length, 0);
  assert.equal(h.calls.length, 0);
});

test("reciprocal scope is independently resolved and foreign returned scope is refused", async () => {
  const h = harness(catalog(other), other);
  const row = children(h.open(), "div").find(x => x.className === "commercial-service-row");
  await buttonOf(row).click();
  assert.match(statusOf(row).textContent, /Availability: unverified/i);
  assert.match(h.calls[0][0], new RegExp(other.organization));
  h.changeResponse(async () => catalog(scope));
  await buttonOf(row).click();
  assert.match(statusOf(row).textContent, /Could not check/i);
  assert.doesNotMatch(statusOf(row).textContent, /Entitlement: unknown/);
});

test("malformed, absent, duplicate, wrong-family and unqualified positive service evidence cannot establish availability", async () => {
  for (const modify of [
    c => { c.catalogVersion = 2; },
    c => { c.services = c.services.filter(x => x.id !== "cloud.event-job"); },
    c => { c.services.push(c.services.find(x => x.id === "cloud.event-job")); },
    c => { c.services.find(x => x.id === "cloud.event-job").family = "backend-services"; },
    c => { c.services.find(x => x.id === "cloud.event-job").operationalAvailability.state = "available"; },
    c => { c.services.find(x => x.id === "cloud.event-job").recordEvidence = { state: "recorded" }; }
  ]) {
    const reply = catalog(); modify(reply);
    const h = harness(reply);
    const row = children(h.open(), "div").find(x => x.className === "commercial-service-row");
    await buttonOf(row).click();
    assert.match(statusOf(row).textContent, /Could not check/i);
    assert.doesNotMatch(statusOf(row).textContent, /Availability: available/i);
  }
});

test("denied or unavailable refresh removes prior evidence; obsolete route never renders response", async () => {
  const h = harness();
  const row = children(h.open(), "div").find(x => x.className === "commercial-service-row");
  const button = buttonOf(row);
  await button.click();
  assert.match(statusOf(row).textContent, /Entitlement: unknown/i);
  h.changeResponse(async () => { throw Object.assign(new Error(), {status: 403}); });
  await button.click();
  assert.match(statusOf(row).textContent, /unavailable/i);
  assert.doesNotMatch(statusOf(row).textContent, /Entitlement: unknown/);
  let release;
  h.changeResponse(() => new Promise(resolve => { release = resolve; }));
  const pending = button.click();
  h.context.location.hash = "#elsewhere";
  release(catalog());
  await pending;
  assert.doesNotMatch(statusOf(row).textContent, /Entitlement: unknown/);
});
