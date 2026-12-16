import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../../../site/account.js", import.meta.url), "utf8");
const organization = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const other = "aaaaaaaa-bbbb-cccc-dddd-ffffffffffff";
const email = "person@example.test";
const destination = `#projects/${organization}/neutral/secrets?application=site&environment=production`;
const signIn = ["POST /sign-in", "GET /account"];

function block(first, next) {
  const start = source.indexOf(first);
  const end = source.indexOf(next, start);
  assert.ok(start >= 0 && end > start, "expected original sign-in source");
  return source.slice(start, end);
}

function fixture(hash, account, entrySource = "") {
  const events = [];
  let submit;
  let completion;
  runInNewContext(
    block("function readCompanyRoute(", "function projectWorkspaceRoute(") +
    block('credentials?.addEventListener("submit"', 'find("[data-resend]")'),
    {
      URLSearchParams,
      commercialFamilies: new Map(),
      companySections: { secrets: true, developer: true },
      missionCatalog: [],
      credentials: { addEventListener(_, handler) { submit = handler; } },
      FormData: class { *[Symbol.iterator]() { yield ["email", " Person@Example.Test "]; } },
      screen: { path: "/sign-in" }, screenRevision: 1, entrySource,
      run(_, operation) { completion = operation(); },
      location: { hash, replace(path) { events.push(path); } },
      sessionUpdates: { postMessage(message) { events.push(message); } },
      async request(path, method = "GET") {
        events.push(`${method} ${path}`);
        if (path === "/account") return account;
      },
    }
  );
  submit({ preventDefault() {} });
  return { completion, events };
}

test("confirmed sign-in returns to the scoped destination for a current member", async () => {
  const f = fixture(destination, { email, organizations: [{ id: other }, { id: organization }] });
  await f.completion;
  assert.deepEqual(f.events, [...signIn, "changed", "/mission-control" + destination]);
});

test("the verified account's current organization membership controls return", async () => {
  for (const organizations of [[{ id: other }], [], undefined, { id: organization }]) {
    const f = fixture(destination, { email, organizations });
    await f.completion;
    assert.deepEqual(f.events, [...signIn, "changed", "/mission-control"]);
  }
});

test("a developer return link still requires the original current organization", async () => {
  const hash = `#projects/${organization}/neutral/developer?return=${encodeURIComponent(destination)}`;
  const confirmed = fixture(hash, { email, organizations: [{ id: organization }] });
  await confirmed.completion;
  assert.deepEqual(confirmed.events, [...signIn, "changed", "/mission-control" + hash]);
  const withdrawn = fixture(hash, { email, organizations: [{ id: other }] });
  await withdrawn.completion;
  assert.deepEqual(withdrawn.events, [...signIn, "changed", "/mission-control"]);
});

test("unconfirmed identity never continues to the requested destination", async () => {
  const f = fixture(destination, { email: "different@example.test", organizations: [{ id: organization }] });
  await assert.rejects(f.completion, /could not confirm your session/);
  assert.deepEqual(f.events, signIn);
});

test("malformed, foreign and partial destinations retain the ordinary Integrations fallback", async () => {
  for (const hash of [destination + "&environment=other", destination.split("&")[0], "#https://external.example/"]) {
    const f = fixture(hash, { email, organizations: [{ id: organization }] }, "integrations");
    await f.completion;
    assert.deepEqual(f.events, [...signIn, "changed", "/mission-control#developer"]);
  }
});
