import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { createAccountHandler } from "../owner-view/aws-accounts/handler.mjs";
import { createEngineeringAgentAccess } from "../owner-view/aws-accounts/engineering-agent.mjs";
import { createPaigeCloudClient } from "./client.mjs";
import { runPaigeCloudCli } from "./cli.mjs";

const origin = "https://paigecloud.tech";
const scope = { organization: "90000000-0000-4000-8000-000000000001", project: "workspace",
  application: "sample-app", environment: "development" };
const grantId = "90000000-0000-4000-8000-000000000002";
const sponsor = "90000000-0000-4000-8000-000000000003";
const edgeKey = "local-test-edge-key-with-at-least-32-characters";
const sampleCredential = `pcag_v1.${grantId}.${"a".repeat(43)}.${"b".repeat(43)}`;
const environmentPath = `/api/cloud/v1/organizations/${scope.organization}/projects/${scope.project}` +
  `/applications/${scope.application}/environments/${scope.environment}`;
const scopeArgs = Object.entries(scope).flatMap(([name, value]) => ["--" + name, value]);
const catalog = { schema: "paige.cloud.environment-service-catalog.v1", catalogVersion: 1, scope, services: [] };

function fakeCli(input, fetch) {
  let out = "", err = "";
  return {
    io: { input, fetch, stdout: { write: value => { out += value; } }, stderr: { write: value => { err += value; } } },
    output: () => ({ out, err })
  };
}

async function accountsFixture() {
  let grant;
  const records = {
    reserveAccountEmail: async () => true,
    findIdentity: async user => user.subject,
    async issueEngineeringAgent(actor, target, id, digest) {
      if (actor !== sponsor || JSON.stringify(target) !== JSON.stringify(scope)) return null;
      const issue = { id, issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() };
      grant = { ...issue, sponsor: actor, digest, scope: target };
      return issue;
    },
    async readEngineeringAgentAuthority(target, id, digest) {
      return grant?.id === id && grant.digest === digest && JSON.stringify(target) === JSON.stringify(scope) ? grant : null;
    },
    async revokeEngineeringAgent(actor, target, id) {
      if (actor !== sponsor || id !== grant?.id || JSON.stringify(target) !== JSON.stringify(scope)) return false;
      grant = undefined;
      return true;
    },
    async readRepositoryBinding() { return { binding: null }; },
    async readWorkloadConfiguration() { return { revision: 0, configuration: null }; }
  };
  const engineeringAgentAccess = createEngineeringAgentAccess({
    records, signingSecret: edgeKey, decide: input => ({ kind: "execute", args: input.requestArgs })
  });
  const createHandler = enrollmentMode => createAccountHandler({
    origin, edgeKey, records, engineeringAgentAccess, evaluatorEmails: ["owner@example.test"], enrollmentMode,
    identity: { async verify(token) {
      return token === "fixture.owner.session" ? { subject: sponsor, email: "owner@example.test" } : null;
    } }
  });
  const account = (handler, method, path, body) => handler({
    rawPath: path, requestContext: { http: { method } },
    headers: { origin, "x-paige-cloud-edge": edgeKey, "content-type": "application/json" },
    cookies: ["__Host-paige_cloud_session=fixture.owner.session"], body: body && JSON.stringify(body)
  });
  const grantPath = environmentPath + "/engineering-agents";
  const issued = await account(createHandler("evaluator-only"), "POST", grantPath, { id: grantId });
  assert.equal(issued.statusCode, 201);
  const { token } = JSON.parse(issued.body);
  assert.equal(grant.digest, createHash("sha256").update(token).digest("hex"));
  const handler = createHandler("public");
  const publicIssue = await account(handler, "POST", grantPath, { id: grantId });
  assert.equal(publicIssue.statusCode, 403);
  assert.equal(JSON.parse(publicIssue.body).error, "agent_admission_required");
  return { token, async fetch(url, init) {
    const target = new URL(url);
    assert.equal(target.origin, origin);
    assert.equal(init.method, "GET");
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    const response = await handler({ rawPath: target.pathname, requestContext: { http: { method: init.method } },
      headers: { ...Object.fromEntries(new Headers(init.headers)), "x-paige-cloud-edge": edgeKey } });
    return new Response(response.body, { status: response.statusCode, headers: response.headers });
  }, async revoke() {
    assert.equal((await account(handler, "DELETE", grantPath + "/" + grantId)).statusCode, 204);
  } };
}

test("SDK and CLI use the ordinary Accounts operation and respect foreign-scope denial and revocation", async () => {
  const { token, fetch, revoke } = await accountsFixture();
  const client = createPaigeCloudClient({ engineeringAgentCredential: token, fetch });
  const liveContract = await client.readServiceCatalog(scope);
  assert.deepEqual(liveContract.scope, scope);
  assert.equal(new Set(liveContract.services.map(service => service.family)).size, 7);
  assert.equal(liveContract.services.length, 17);
  assert.ok(liveContract.services.every(service => service.operationalAvailability.state === "unverified"));
  const cli = fakeCli([token.slice(0, 30), token.slice(30), "\r\n"], fetch);
  assert.equal(await runPaigeCloudCli(["services", "list", ...scopeArgs], cli.io), 0);
  assert.deepEqual(JSON.parse(cli.output().out), liveContract);
  assert.ok(!cli.output().out.includes(token));
  await assert.rejects(client.readServiceCatalog({ ...scope, environment: "production" }),
    { code: "credential_required", status: 401 });
  await revoke();
  await assert.rejects(client.readServiceCatalog(scope), { code: "credential_required", status: 401 });
  const denied = fakeCli([token], fetch);
  assert.equal(await runPaigeCloudCli(["services", "list", ...scopeArgs], denied.io), 1);
  assert.equal(denied.output().out, "");
  assert.ok(!denied.output().err.includes(token));
});

test("validates exact paths, response identity and version, and keeps network errors private", async () => {
  let requests = 0;
  const client = createPaigeCloudClient({ engineeringAgentCredential: sampleCredential, fetch(url) {
    requests++;
    assert.equal(url, origin + environmentPath + "/services");
    return Response.json({ ...catalog, scope: { ...scope, environment: "foreign" } });
  } });
  await assert.rejects(client.readServiceCatalog({ ...scope, application: "../elsewhere" }), TypeError);
  await assert.rejects(client.readServiceCatalog({ ...scope, environment: "development\n" }), TypeError);
  assert.equal(requests, 0);
  assert.throws(() => createPaigeCloudClient({ engineeringAgentCredential: sampleCredential + "\n" }),
    { code: "credential_required" });
  await assert.rejects(client.readServiceCatalog(scope), { code: "invalid_response" });
  const badVersion = createPaigeCloudClient({ engineeringAgentCredential: sampleCredential,
    fetch: async () => Response.json({ ...catalog, catalogVersion: 2 }) });
  await assert.rejects(badVersion.readServiceCatalog(scope), { code: "invalid_response" });
  const failure = createPaigeCloudClient({ engineeringAgentCredential: sampleCredential,
    fetch: async () => { throw new Error(sampleCredential); } });
  await assert.rejects(failure.readServiceCatalog(scope), error => error.code === "service_unavailable" &&
    !error.message.includes(sampleCredential) && !error.cause);
});


test("SDK, CLI and Console reject malformed and duplicate service rows", async () => {
  const service = {
    id: "cloud.workspace", family: "build-deploy", name: "Engineering workspaces",
    entitlement: { state: "unknown" }, operationalAvailability: { state: "unverified" },
    recordEvidence: { state: "unknown" }
  };
  const browserSource = readFileSync(new URL("../site/account.js", import.meta.url), "utf8");
  const browserGuard = browserSource.match(/^function validCatalogServices\(services\) \{[\s\S]*?^\}/m);
  assert.ok(browserGuard, "Console service catalog validator");
  const acceptsConsoleServices = runInNewContext("(" + browserGuard[0] + ")");

  assert.equal(acceptsConsoleServices([service]), true);
  assert.equal(acceptsConsoleServices([]), true);
  for (const services of [
    [null],
    [{ ...service, name: " " }],
    [{ ...service, entitlement: null }],
    [{ ...service, operationalAvailability: {} }],
    [{ ...service, recordEvidence: { state: "recorded", source: "repository.binding.read", recordedAt: "invalid" } }],
    [service, { ...service }]
  ]) {
    const fetch = async () => Response.json({ ...catalog, services });
    const client = createPaigeCloudClient({ engineeringAgentCredential: sampleCredential, fetch });
    await assert.rejects(client.readServiceCatalog(scope), { code: "invalid_response" });
    const cli = fakeCli([sampleCredential], fetch);
    assert.equal(await runPaigeCloudCli(["services", "list", ...scopeArgs], cli.io), 1);
    assert.equal(cli.output().out, "");
    assert.match(cli.output().err, /unverified service catalog evidence/);
    assert.equal(acceptsConsoleServices(services), false);
  }
});

test("CLI entry point runs, and invalid inputs never reach the service", async () => {
  const executable = fileURLToPath(new URL("./bin/paige-cloud.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [executable, "--help"], { encoding: "utf8" });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /paige-cloud services list/);
  const noRequest = () => assert.fail("Unexpected request");
  const missing = fakeCli([], noRequest);
  assert.equal(await runPaigeCloudCli(["services", "list", ...scopeArgs], missing.io), 1);
  assert.equal(missing.output().out, "");
  const duplicates = fakeCli([sampleCredential], noRequest);
  assert.equal(await runPaigeCloudCli(["services", "list", ...scopeArgs, "--project", "other"], duplicates.io), 2);
  const invalid = fakeCli([sampleCredential.repeat(2)], noRequest);
  assert.equal(await runPaigeCloudCli(["services", "list", ...scopeArgs], invalid.io), 1);
  assert.ok(!invalid.output().err.includes(sampleCredential));
});
