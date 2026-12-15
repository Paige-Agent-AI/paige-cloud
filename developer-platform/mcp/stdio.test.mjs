import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const entry = fileURLToPath(new URL("./stdio.mjs", import.meta.url));
const scope = { organization: "90000000-0000-4000-8000-000000000001", project: "workspace",
  application: "sample-app", environment: "development" };
const credential = `pcag_v1.90000000-0000-4000-8000-000000000002.${"a".repeat(43)}.${"b".repeat(43)}`;
const url = `https://paigecloud.tech/api/cloud/v1/organizations/${scope.organization}/projects/${scope.project}` +
  `/applications/${scope.application}/environments/${scope.environment}/services`;
const service = { id: "cloud.object-storage", family: "backend-services", name: "Object storage",
  entitlement: { state: "unknown" }, operationalAvailability: { state: "unverified" }, recordEvidence: { state: "unknown" } };
const catalog = { schema: "paige.cloud.environment-service-catalog.v1", catalogVersion: 1, scope, services: [service] };
const env = { PAIGE_ORGANIZATION_ID: scope.organization, PAIGE_PROJECT_ID: scope.project,
  PAIGE_APPLICATION_ID: scope.application, PAIGE_ENVIRONMENT_ID: scope.environment,
  PAIGE_CLOUD_AGENT_CREDENTIAL: credential };

// The CLI process uses the real SDK and Cloud client. Replace only the HTTPS
// transport in this subprocess so no synthetic credential reaches production.
const fixture = "data:text/javascript;base64," + Buffer.from(`
  let calls = 0;
  globalThis.fetch = async (url, options) => {
    if (url !== ${JSON.stringify(url)} || options.method !== "GET" || options.credentials !== "omit" ||
        options.headers["X-Paige-Engineering-Agent"] !== process.env.PAIGE_CLOUD_AGENT_CREDENTIAL) {
      throw new Error("Invalid catalog transport");
    }
    if (++calls > 2) {
      return Response.json({ error: process.env.PAIGE_CLOUD_AGENT_CREDENTIAL }, { status: 401 });
    }
    return Response.json(${JSON.stringify(catalog)});
  };
`).toString("base64");

for (const [name, mode] of [["legacy", "legacy"], ["modern", { pin: "2026-07-28" }]]) {
  test(`uses the fixed Cloud scope and rechecks live authority over ${name} stdio`, { timeout: 15_000 }, async t => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", fixture, entry],
      env,
      stderr: "ignore"
    });
    const client = new Client({ name: "qualification", version: "1" }, { versionNegotiation: { mode } });
    t.after(() => client.close());
    await client.connect(transport, { timeout: 6_000 });
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name), ["read_service_catalog", "read_service_status"]);
    assert.equal(tools[0].annotations.readOnlyHint, true);
    assert.equal(tools[0].inputSchema.additionalProperties, false);
    const request = { name: "read_service_catalog", arguments: {} };
    try {
      const invalid = await client.callTool({ ...request, arguments: { environment: "foreign" } });
      assert.equal(invalid.isError, true);
    } catch (error) {
      assert.equal(error.code, -32602);
    }
    const first = await client.callTool(request);
    assert.deepEqual(first.structuredContent, catalog);
    assert.deepEqual(JSON.parse(first.content[0].text), catalog);
    const status = { name: "read_service_status", arguments: { serviceId: "cloud.object-storage" } };
    const recorded = await client.callTool(status);
    assert.deepEqual(recorded.structuredContent, {
      schema: "paige.cloud.environment-service-status.v1", catalogVersion: 1, scope, service
    });
    const revoked = await client.callTool(status);
    assert.equal(revoked.isError, true);
    assert.match(revoked.content[0].text, /current Engineering Agent credential/);
    assert.ok(!JSON.stringify(revoked).includes(credential));
  });
}

test("an incomplete host configuration fails without writing protocol output", () => {
  const result = spawnSync(process.execPath, [entry], { env: { ...env, PAIGE_ENVIRONMENT_ID: "../foreign" }, encoding: "utf8", timeout: 5_000 });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /registered environment/);
  assert.ok(!result.stderr.includes(credential));
});

test("a renewable MCP host restarts after expiry and honors withdrawal without a replacement token", { timeout: 20_000 }, async () => {
  const parent = await realpath(tmpdir());
  const directory = await mkdtemp(join(parent, "paige-mcp-renewal-"));
  const keyFile = join(directory, "key.pem");
  const stateFile = join(directory, "state");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const connectionId = randomUUID();
  const start = Date.now();
  const read = { name: "read_service_catalog", arguments: {} };
  const duration = 300_000;
  const plain = { ...env };
  delete plain.PAIGE_CLOUD_AGENT_CREDENTIAL;
  const setup = "data:text/javascript;base64," + Buffer.from(
    "import { createPublicKey, randomUUID, verify } from 'node:crypto';\n" +
    "import { readFileSync } from 'node:fs';\n" +
    "const settings=" + JSON.stringify({
      publicKey: publicKey.export({ format: "jwk" }),
      catalog,
      url,
      duration,
      tokenUrl: url.replace(/\/services$/, "/engineering-agent-connections/" + connectionId + "/token")
    }) + ";\n" + [
      "const clock = Number(process.env.PAIGE_MCP_TEST_CLOCK);",
      "Date.now = () => clock;",
      "const key = createPublicKey({key:settings.publicKey,format:'jwk'});",
      "let grant;",
      "const blocked = () => readFileSync(process.env.PAIGE_MCP_TEST_STATE, 'utf8') === 'revoked';",
      "globalThis.fetch = async (url, options) => {",
      "  if (options.credentials !== 'omit' || options.redirect !== 'error' || new Headers(options.headers).has('cookie')) throw new Error('Invalid transport');",
      "  if (url === settings.tokenUrl && options.method === 'POST') {",
      "    const { assertion } = JSON.parse(options.body);",
      "    const [header, payload, signature] = assertion.split('.');",
      "    const claims = JSON.parse(Buffer.from(payload,'base64url'));",
      "    const expected = process.env.PAIGE_CLOUD_CONNECTION_ID;",
      "    if (claims.iss !== expected || claims.sub !== expected || claims.aud !== 'https://paigecloud.tech' || claims.iat !== Math.floor(clock / 1000) ||",
      "        !verify(null, Buffer.from(header + '.' + payload), key, Buffer.from(signature,'base64url'))) throw new Error('Invalid proof');",
      "    if (blocked()) return Response.json({ error: assertion }, { status: 401 });",
      "    const id = randomUUID();",
      "    grant = { id, expiresAt: new Date(clock + settings.duration).toISOString(), token: 'pcag_v1.' + id + '.' + 'a'.repeat(43) + '.' + 'b'.repeat(43) };",
      "    return Response.json(grant);",
      "  }",
      "  if (url !== settings.url || options.method !== 'GET' || !grant || new Headers(options.headers).get('X-Paige-Engineering-Agent') !== grant.token) throw new Error('Wrong catalog scope or credential');",
      "  return blocked() ? Response.json({ error: grant.token }, { status: 401 }) : Response.json(settings.catalog);",
      "};"
    ].join("\n")
  ).toString("base64");

  async function open(clock) {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", setup, entry],
      env: { ...plain, PAIGE_CLOUD_CONNECTION_ID: connectionId, PAIGE_CLOUD_KEY_FILE: keyFile,
        PAIGE_MCP_TEST_STATE: stateFile, PAIGE_MCP_TEST_CLOCK: String(clock) },
      stderr: "ignore"
    });
    const client = new Client({ name: "renewal-proof", version: "1" }, { versionNegotiation: { mode: "legacy" } });
    try {
      await client.connect(transport, { timeout: 6_000 });
      return client;
    } catch (error) {
      await client.close();
      throw error;
    }
  }

  let client;
  try {
    await writeFile(keyFile, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
    await writeFile(stateFile, "active");
    client = await open(start);
    assert.deepEqual((await client.callTool(read)).structuredContent, catalog);
    await client.close();
    client = await open(start + duration + 1000);
    assert.deepEqual((await client.callTool(read)).structuredContent, catalog);
    await writeFile(stateFile, "revoked");
    const denied = await client.callTool(read);
    assert.equal(denied.isError, true);
    assert.match(denied.content[0].text, /current Engineering Agent credential/);
    assert.doesNotMatch(JSON.stringify(denied), /pcag_v1/);
    await client.close();
    client = await open(start + duration + 2000);
    const cannotReconnect = await client.callTool(read);
    assert.equal(cannotReconnect.isError, true);
    assert.match(cannotReconnect.content[0].text, /Cloud denied Agent renewal/);
    assert.doesNotMatch(cannotReconnect.content[0].text, /assertion|eyJ/);
  } finally {
    try {
      await client?.close();
    } finally {
      assert.equal(dirname(await realpath(directory)), parent);
      await rm(directory, { recursive: true, force: true });
    }
  }
});

test("incomplete or mixed renewable configuration fails before emitting MCP protocol output", () => {
  const withoutCredential = { ...env };
  delete withoutCredential.PAIGE_CLOUD_AGENT_CREDENTIAL;
  for (const invalid of [
    { ...withoutCredential, PAIGE_CLOUD_CONNECTION_ID: randomUUID() },
    { ...env, PAIGE_CLOUD_CONNECTION_ID: randomUUID(), PAIGE_CLOUD_KEY_FILE: "test-secret-file" }
  ]) {
    const result = spawnSync(process.execPath, [entry], { env: invalid, encoding: "utf8", timeout: 5_000 });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.doesNotMatch(result.stderr, /pcag_v1|test-secret-file/);
  }
});
