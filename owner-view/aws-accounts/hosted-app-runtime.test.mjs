import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { parseHostedAppConfig } from "./hosted-app-config.mjs";
import { createHostedAppRuntime } from "./hosted-app-runtime.mjs";
import { createAccountsSessionResolver, createAccountsServingResolver, accountsSessionCookieName } from "./hosted-app-accounts.mjs";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const encoder = new TextEncoder();

// Two independent customer configurations served by the identical
// runtime code. Nothing below branches on application identity: only
// configuration values and protected ports differ.
const deployments = [
  {
    label: "first customer ask application",
    config: {
      origin: "https://ask.customer-one.test",
      accountsOrigin: "https://accounts.customer-one.test",
      scope: { organization: "10000000-0000-4000-8000-000000000001", project: "ask-paige", application: "ask-paige", environment: "preview" },
      releaseClass: "private-preview",
      askApi: true,
    },
    actorId: "actor-one",
    token: "access.token.one",
  },
  {
    label: "second customer unrelated web application",
    config: {
      origin: "https://web.customer-two.test",
      accountsOrigin: "https://accounts.customer-two.test",
      scope: { organization: "20000000-0000-4000-8000-000000000002", project: "storefront", application: "web", environment: "qa" },
      releaseClass: "private-preview",
      askApi: false,
    },
    actorId: "actor-two",
    token: "access.token.two",
  },
];

function fixture(deployment) {
  const { config, actorId, token } = deployment;
  const scope = config.scope;
  const files = [
    { path: "/index.html", bytes: Buffer.from(`<title>${scope.application}</title>`), version: "v1" },
    { path: "/assets/index.js", bytes: Buffer.from(`console.log("${scope.application}")`), version: "v1" },
  ].map((file, i) => ({ ...file, sha256: sha256(file.bytes), version: `fixture-${i}` }));
  const manifest = Buffer.from(JSON.stringify({
    scope, repositoryId: "9001", revision: "a".repeat(40), routes: [], files: files.map(({ path, sha256: digest, version, bytes }) => ({ path, sha256: digest, version, bytes: bytes.length })),
  }));
  const pin = { scope, operationId: "operation-1", repositoryId: "9001", revision: "a".repeat(40), manifestDigest: sha256(manifest) };
  const objects = new Map(files.map(file => [file.path, file.bytes]));
  const invocations = [];

  const resolveSession = createAccountsSessionResolver({
    verify: async candidate => candidate === token ? { email: "user@example.test", subject: "subject-1" } : null,
    findIdentity: async () => actorId,
    listApplications: async (actor, organization, project) =>
      actor === actorId && organization === scope.organization && project === scope.project
        ? [{ id: scope.application, environments: [scope.environment] }] : [],
    sessionFingerprintKey: "test-only-session-fingerprint-key-material",
  });
  const sameScope = (a, b) => a && b && ["organization", "project", "application", "environment"].every(k => a[k] === b[k]);
  const resolveServing = createAccountsServingResolver({
    resolveSession,
    readServingPin: async candidate => sameScope(candidate, scope) ? pin : null,
  });

  const runtime = createHostedAppRuntime(parseHostedAppConfig(config), {
    resolveSession, resolveServing,
    readManifest: async () => manifest,
    readObject: async (release, entry) => objects.get(entry.path),
    invokeOriginal: async (context, action, nonce) => {
      invocations.push({ context, action, nonce });
      return { status: 202, body: { accepted: true } };
    },
    openOriginalEvents: async () => new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode("event: ready\ndata: {}\n\n"));
        controller.close();
      },
    }),
  });
  const signed = extra => ({ cookie: `${accountsSessionCookieName}=${token}`, ...extra });
  return { runtime, invocations, objects, signed, deployment };
}

test("one generic runtime serves two customer configurations without code changes", async () => {
  for (const deployment of deployments) {
    const { runtime, signed, objects } = fixture(deployment);
    const home = await runtime(new Request(deployment.config.origin + "/", { headers: signed() }));
    assert.equal(home.status, 200, deployment.label);
    assert.equal(await home.text(), objects.get("/index.html").toString());
    const asset = await runtime(new Request(deployment.config.origin + "/assets/index.js", { headers: signed() }));
    assert.equal(asset.status, 200, deployment.label);
    assert.equal(await asset.text(), objects.get("/assets/index.js").toString());
    assert.equal((await runtime(new Request(deployment.config.origin + "/"))).status, 404, "anonymous is denied: " + deployment.label);
    assert.equal((await runtime(new Request(deployment.config.origin + "/healthz"))).status, 200);
  }
});

test("ask api follows configuration only: mounted for the first deployment, reserved for the second", async () => {
  const first = fixture(deployments[0]);
  const { config } = deployments[0];
  const send = await first.runtime(new Request(config.origin + "/api/ask/v1/commands", {
    method: "POST",
    headers: { ...first.signed({ origin: config.origin, "content-type": "application/json", "idempotency-key": "op-fixture-1" }) },
    body: JSON.stringify({ command: "ask_send", args: { chatId: "chat-1", message: "Hello" } }),
  }));
  assert.equal(send.status, 202);
  assert.equal(first.invocations.length, 1);
  assert.equal(first.invocations[0].context.actorId, deployments[0].actorId);
  assert.deepEqual(first.invocations[0].context.scope, config.scope);

  const events = await first.runtime(new Request(config.origin + "/api/ask/v1/events", { headers: first.signed() }));
  assert.equal(events.status, 200);
  assert.match(await events.text(), /event: ready/);

  const second = fixture(deployments[1]);
  const secondConfig = deployments[1].config;
  const denied = await second.runtime(new Request(secondConfig.origin + "/api/ask/v1/commands", {
    method: "POST",
    headers: { ...second.signed({ origin: secondConfig.origin, "content-type": "application/json" }) },
    body: JSON.stringify({ command: "ask_send", args: { chatId: "chat-1", message: "Hello" } }),
  }));
  assert.equal(denied.status, 404);
  assert.equal(second.invocations.length, 0);
});

test("cross-tenant sessions never satisfy another deployment configuration", async () => {
  const first = fixture(deployments[0]);
  const second = fixture(deployments[1]);
  const foreign = new Request(deployments[1].config.origin + "/", {
    headers: { cookie: `${accountsSessionCookieName}=${deployments[0].token}` },
  });
  assert.equal((await second.runtime(foreign)).status, 404);
  const foreignHome = new Request(deployments[0].config.origin + "/", {
    headers: { cookie: `${accountsSessionCookieName}=${deployments[1].token}` },
  });
  assert.equal((await first.runtime(foreignHome)).status, 404);
  assert.equal(first.invocations.length, 0);
});

test("api paths outside the admitted ask routes are never served as application content", async () => {
  const { runtime, signed, deployment } = fixture(deployments[0]);
  for (const path of ["/api", "/api/cloud/auth/sign-in", "/api/ask/v1/unknown"]) {
    const response = await runtime(new Request(deployment.config.origin + path, { headers: signed() }));
    assert.equal(response.status, 404, path);
  }
});

test("deployment configuration validation is strict and tenant-agnostic", () => {
  const base = deployments[0].config;
  assert.throws(() => parseHostedAppConfig({ ...base, origin: "http://ask.example.test" }), TypeError);
  assert.throws(() => parseHostedAppConfig({ ...base, accountsOrigin: base.origin }), TypeError);
  assert.throws(() => parseHostedAppConfig({ ...base, scope: { ...base.scope, organization: "not-a-uuid" } }), TypeError);
  assert.throws(() => parseHostedAppConfig({ ...base, releaseClass: "production" }), TypeError);
  assert.throws(() => parseHostedAppConfig({ ...base, tenant: "hardcoded" }), TypeError);
  assert.throws(() => parseHostedAppConfig({ ...base, askApi: "yes" }), TypeError);
});
