import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../../../site/account.js", import.meta.url), "utf8");
const authEnd = source.indexOf("const organizationControl");
const signOutStart = source.indexOf('for (const button of document.querySelectorAll("[data-sign-out]"))');
const signOutEnd = source.indexOf("\nif (workspace) showWorkspace()", signOutStart);
assert.ok(authEnd > 0 && signOutStart > authEnd && signOutEnd > signOutStart);

function element() {
  const handlers = new Map();
  return {
    hidden: false,
    textContent: "",
    addEventListener(name, handler) { handlers.set(name, handler); },
    fire(name, event) { return handlers.get(name)(event); },
    removeAttribute() {},
    replaceChildren() {},
    focus() {},
  };
}

function accountUI(path, responses) {
  const requests = [];
  const effects = [];
  const status = element();
  const error = element();
  const credentials = Object.assign(element(), {
    elements: { email: element(), code: element(), password: element() },
    reset() { for (const field of Object.values(this.elements)) field.value = ""; },
  });
  const signOut = element();
  const submit = element();
  const elements = new Map([
    ["[data-account-status]", status],
    ["[data-account-error]", error],
    ['[data-account-form="credentials"]', credentials],
  ]);
  runInNewContext([
    source.slice(0, authEnd),
    source.slice(signOutStart, signOutEnd),
    "showScreen(location.pathname);",
  ].join("\n"), {
    URLSearchParams,
    document: {
      querySelector(selector) {
        if (['[data-account-form="profile"]', "[data-workspace]", "[data-signup-steps]"].includes(selector)) return null;
        if (!elements.has(selector)) elements.set(selector, element());
        return elements.get(selector);
      },
      querySelectorAll: () => [signOut],
      createElement: element,
    },
    FormData: class {
      *[Symbol.iterator]() {
        for (const [name, field] of Object.entries(credentials.elements)) {
          if (!field.disabled) yield [name, field.value];
        }
      }
    },
    BroadcastChannel: class { postMessage(value) { effects.push(["session", value]); } },
    location: { pathname: path, search: "?from=integrations", replace: route => effects.push(["location", route]) },
    history: { pushState: (_, __, route) => effects.push(["history", route]) },
    clearDeliveryRecovery: () => effects.push(["clear", "delivery"]),
    clearWorkspace: () => effects.push(["clear", "workspace"]),
    async fetch(url, init) {
      assert.equal(init.credentials, "same-origin");
      assert.equal(init.cache, "no-store");
      const response = responses[requests.length];
      const request = `${init.method} ${url}`;
      requests.push(request);
      assert.equal(request, response?.[0], "the Console must use only the original same-origin Accounts routes");
      const [, httpStatus, body] = response;
      return {
        status: httpStatus,
        ok: httpStatus >= 200 && httpStatus < 300,
        headers: { get: () => body ? "application/json" : null },
        json: async () => body,
      };
    },
  });
  return {
    requests, effects, status, error,
    async submit(values) {
      for (const [name, value] of Object.entries(values)) credentials.elements[name].value = value;
      credentials.fire("submit", { submitter: submit, preventDefault() {} });
      // The original event handler starts the request without returning the promise.
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(submit.disabled, false);
    },
    signOut: () => signOut.fire("click"),
  };
}

const account = { email: "person@example.test" };

test("ordinary signup verifies email before confirmed sign-in and signs out on confirmed session withdrawal", async () => {
  const responses = [
    ["POST /api/cloud/auth/sign-up", 202],
    ["POST /api/cloud/auth/verify-email", 400, { error: "invalid_code" }],
    ["POST /api/cloud/auth/verify-email", 204],
    ["POST /api/cloud/auth/sign-in", 204],
    ["GET /api/cloud/auth/account", 200, account],
    ["POST /api/cloud/auth/sign-out", 204],
    ["GET /api/cloud/auth/account", 401, { error: "sign_in_required" }],
  ];
  const ui = accountUI("/signup", responses);
  await ui.submit({ email: account.email });
  assert.deepEqual(ui.effects, [["history", "/verify-email?from=integrations"]]);
  await ui.submit({ code: "000000", password: "fixture-password" });
  assert.match(ui.error.textContent, /Check the six-digit code/);
  assert.equal(ui.effects.length, 1);
  await ui.submit({ code: "123456", password: "fixture-password" });
  assert.deepEqual(ui.effects.at(-1), ["history", "/sign-in?from=integrations"]);
  await ui.submit({ password: "fixture-password" });
  assert.deepEqual(ui.effects.slice(-2), [["session", "changed"], ["location", "/mission-control#developer"]]);
  await ui.signOut();
  assert.deepEqual(ui.effects.slice(-4), [
    ["clear", "delivery"], ["clear", "workspace"], ["session", "changed"], ["location", "/sign-in"],
  ]);
  assert.deepEqual(ui.requests, responses.map(([request]) => request));
});

test("ordinary recovery remains accessible without a plan lookup or payment step", async () => {
  const responses = [
    ["POST /api/cloud/auth/recover", 202],
    ["POST /api/cloud/auth/reset-password", 204],
    ["POST /api/cloud/auth/sign-in", 204],
    ["GET /api/cloud/auth/account", 200, account],
  ];
  const ui = accountUI("/recover", responses);
  await ui.submit({ email: account.email });
  assert.match(ui.status.textContent, /If a reset code can be sent/);
  await ui.submit({ code: "123456", password: "fixture-new-password" });
  assert.deepEqual(ui.effects, [
    ["history", "/reset-password?from=integrations"], ["session", "changed"], ["history", "/sign-in?from=integrations"],
  ]);
  await ui.submit({ password: "fixture-new-password" });
  assert.deepEqual(ui.effects.slice(-2), [["session", "changed"], ["location", "/mission-control#developer"]]);
  assert.deepEqual(ui.requests, responses.map(([request]) => request));
});

test("an incomplete sign-in does not restore the destination or announce a completed session", async () => {
  const responses = [
    ["POST /api/cloud/auth/sign-in", 401, { error: "authenticator_required" }],
    ["POST /api/cloud/auth/sign-in", 204],
    ["GET /api/cloud/auth/account", 200, { email: "different@example.test" }],
  ];
  const ui = accountUI("/sign-in", responses);
  await ui.submit({ email: account.email, password: "fixture-password" });
  assert.match(ui.status.textContent, /your authenticator app/);
  assert.deepEqual(ui.effects, []);
  await ui.submit({ code: "123456" });
  assert.match(ui.error.textContent, /could not confirm your session/);
  assert.deepEqual(ui.effects, []);
  assert.deepEqual(ui.requests, responses.map(([request]) => request));
});
