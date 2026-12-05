import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
const catalog = { schema: "paige.cloud.environment-service-catalog.v1", catalogVersion: 1, scope, services: [] };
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
    if (++calls > 1) {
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
    assert.deepEqual(tools.map(tool => tool.name), ["read_service_catalog"]);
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
    const revoked = await client.callTool(request);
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
