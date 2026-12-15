import assert from "node:assert/strict";
import { randomUUID, generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { createEngineeringAgentAccess } from "../owner-view/aws-accounts/engineering-agent.mjs";
import { createEngineeringAgentRenewal } from "../owner-view/aws-accounts/engineering-agent-renewal.mjs";
import { createAccountHandler } from "../owner-view/aws-accounts/handler.mjs";
import { createRenewablePaigeCloudClient } from "./renewable-connection.mjs";

import { runPaigeCloudCli } from "./cli.mjs";

const origin = "https://paigecloud.tech";
const owner = "90000000-0000-4000-8000-000000000011";
const environment = Object.freeze({
  organization: "90000000-0000-4000-8000-000000000012",
  project: "workspace", application: "sample-app", environment: "development"
});
const path = "/api/cloud/v1/organizations/" + environment.organization +
  "/projects/workspace/applications/sample-app/environments/development/engineering-agent-connections";
const signing = () => generateKeyPairSync("ed25519").privateKey;

test("one approval, uninterrupted scoped catalog reads, renewal after restart, and immediate revocation", async () => {
  const edgeKey = "synthetic-edge-key-for-renewable-sdk";
  const cookie = "__Host-paige_cloud_session=synthetic.owner.session";
  let now = Date.now();
  let accepted;
  let admitted = false;
  let revoked = false;
  const grants = new Map();
  const assertions = new Set();
  const methods = [];
  const matches = target => Object.entries(environment).every(([key, value]) => target[key] === value);
  const approved = (target, id) => matches(target) && accepted?.connectionId === id;
  const records = {
    reserveAccountEmail: async () => true,
    findIdentity: async () => owner,
    async acceptEngineeringAgentConnection(actor, target, connectionId, publicKey) {
      if (actor !== owner || !matches(target) || accepted) return false;
      accepted = { connectionId, publicKey };
      return true;
    },
    async readEngineeringAgentConnectionKey(target, id) {
      return approved(target, id) && !revoked ? accepted.publicKey : null;
    },
    async renewEngineeringAgent(target, proof) {
      if (!approved(target, proof.connectionId) || !admitted || revoked || assertions.has(proof.assertionId)) return null;
      assertions.add(proof.assertionId);
      const grant = { id: proof.grantId, digest: proof.digest, sponsor: owner,
        expiresAt: new Date(now + 300_000).toISOString(), renewable: true };
      grants.set(grant.id, grant);
      return grant;
    },
    async readEngineeringAgentAuthority(target, id, digest) {
      const grant = grants.get(id);
      return matches(target) && admitted && !revoked && grant?.digest === digest ? grant : null;
    },
    async revokeEngineeringAgentConnection(actor, target, id) {
      return revoked = actor === owner && approved(target, id);
    },
    readRepositoryBinding: async () => ({ binding: null }),
    readWorkloadConfiguration: async () => ({ revision: 0, configuration: null })
  };
  const clock = () => now;
  const grantIssuer = createEngineeringAgentAccess({
    records, signingSecret: edgeKey, clock, renewableEnabled: true,
    decide: input => ({ kind: "execute", args: input.requestArgs })
  });
  const handler = createAccountHandler({
    origin, records, edgeKey, enrollmentMode: "public",
    engineeringAgentAccess: grantIssuer, engineeringAgentConnectionsEnabled: true,
    engineeringAgentRenewal: createEngineeringAgentRenewal({ records, grantIssuer, issuer: origin, clock }),
    identity: { verify: async () => ({ subject: owner, email: "owner@example.test" }) }
  });
  const request = (method, rawPath, options = {}) => handler({
    rawPath, requestContext: { http: { method } }, body: options.body,
    cookies: options.owner ? [cookie] : [],
    headers: { "x-paige-cloud-edge": edgeKey, ...(options.owner ? { origin, "content-type": "application/json" } : {}),
      ...options.headers }
  });
  const fetch = async (url, init) => {
    const target = new URL(url);
    assert.equal(target.origin, origin);
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.equal(new Headers(init.headers).has("cookie"), false);
    methods.push(init.method);
    const response = await request(init.method, target.pathname, {
      body: init.body, headers: Object.fromEntries(new Headers(init.headers))
    });
    return new Response(response.body, { status: response.statusCode, headers: response.headers });
  };
  const connectionId = randomUUID();
  const options = { environment, connectionId, privateKey: signing(), fetch, clock };
  const agent = createRenewablePaigeCloudClient(options);
  assert.deepEqual(Object.keys(agent.approval), ["connectionId", "publicKey"]);
  assert.equal(agent.approval.publicKey.length, 43);
  assert.deepEqual(methods, []);
  assert.equal((await request("POST", path, { owner: true, body: JSON.stringify(agent.approval) })).statusCode, 201);

  await assert.rejects(agent.readServiceCatalog(), { code: "renewal_denied", status: 401 });
  admitted = true;
  const skewed = createRenewablePaigeCloudClient({ ...options, clock: () => now + 2_000 });
  await assert.rejects(skewed.readServiceCatalog(), error => error.code === "renewal_denied" &&
    error.status === 401 && error.message.includes("workload clock"));
  assert.equal(grants.size, 0);
  methods.length = 0;
  const catalogs = await Promise.all([agent.readServiceCatalog(), agent.readServiceCatalog()]);
  assert.equal(catalogs[0].services.length, 17);
  assert.deepEqual(catalogs[1].scope, environment);
  assert.deepEqual(methods, ["POST", "GET", "GET"]);
  assert.equal(grants.size, 1);
  await agent.readServiceCatalog();
  assert.equal(grants.size, 1);

  const foreign = createRenewablePaigeCloudClient({ ...options, environment: { ...environment, environment: "foreign" } });
  await assert.rejects(foreign.readServiceCatalog(), { code: "renewal_denied" });
  now += 301_000;
  assert.deepEqual((await agent.readServiceCatalog()).scope, environment);
  assert.equal(grants.size, 2);
  now += 301_000;
  const restarted = createRenewablePaigeCloudClient(options);
  assert.deepEqual((await restarted.readServiceCatalog()).scope, environment);
  assert.equal(grants.size, 3);
  const args = ["services", "list", ...Object.entries(environment).flatMap(([key, value]) => ["--" + key, value])];
  const runCli = async () => {
    let stdout = "", stderr = "";
    const exitCode = await runPaigeCloudCli(args, {
      input: { isTTY: true },
      stdout: { write: value => { stdout += value; } },
      stderr: { write: value => { stderr += value; } },
      fetch,
      loadRenewableConnection: async () => ({ connectionId, privateKey: options.privateKey, clock })
    });
    return { stdout, stderr, exitCode };
  };
  const acceptedCli = await runCli();
  assert.equal(acceptedCli.exitCode, 0);
  assert.equal(acceptedCli.stderr, "");
  assert.deepEqual(JSON.parse(acceptedCli.stdout).scope, environment);
  assert.equal(grants.size, 4);
  assert.equal((await request("DELETE", path + "/" + connectionId, { owner: true })).statusCode, 204);
  await assert.rejects(restarted.readServiceCatalog(), { code: "credential_required" });
  await assert.rejects(restarted.readServiceCatalog(), { code: "renewal_denied" });
  const deniedCli = await runCli();
  assert.equal(deniedCli.exitCode, 1);
  assert.equal(deniedCli.stdout, "");
  assert.match(deniedCli.stderr, /denied Agent renewal/);
  assert.equal(grants.size, 4);
});

test("invalid receipts never reach the catalog, and transport failure does not retry or expose the proof", async () => {
  const connectionId = randomUUID();
  let calls = 0;
  const options = { environment, connectionId, privateKey: signing() };
  const client = createRenewablePaigeCloudClient({ ...options, async fetch() {
    calls++;
    return Response.json({ id: randomUUID(), token: "bad", expiresAt: new Date(Date.now() + 60_000).toISOString() });
  } });
  await assert.rejects(client.readServiceCatalog(), { code: "invalid_renewal_response" });
  assert.equal(calls, 1);
  const unavailable = createRenewablePaigeCloudClient({ ...options, async fetch(url, init) {
    calls++;
    throw new Error(init.body);
  } });
  await assert.rejects(unavailable.readServiceCatalog(), error =>
    error.code === "renewal_unavailable" && !error.message.includes("assertion") && error.cause === undefined);
  assert.equal(calls, 2);
  assert.throws(() => createRenewablePaigeCloudClient({ ...options, connectionId: connectionId + "\n" }), TypeError);
});
