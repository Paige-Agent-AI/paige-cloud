import assert from "node:assert/strict";
import test from "node:test";
import { Readable } from "node:stream";
import { createPaigeCloudClient, readCloudServiceStatus } from "./client.mjs";
import { runPaigeCloudCli } from "./cli.mjs";

const scope = { organization: "90000000-0000-4000-8000-000000000001",
  project: "workspace", application: "reference", environment: "development" };
const credential = `pcag_v1.90000000-0000-4000-8000-000000000002.${"a".repeat(43)}.${"b".repeat(43)}`;
const service = { id: "cloud.object-storage", family: "backend-services", name: "Object storage",
  entitlement: { state: "unknown" }, operationalAvailability: { state: "unverified" }, recordEvidence: { state: "unknown" } };
const catalog = { schema: "paige.cloud.environment-service-catalog.v1", catalogVersion: 1, scope, services: [service] };
const scopeArgs = Object.entries(scope).flatMap(([key, value]) => ["--" + key, value]);

test("standalone status rejects catalogs outside its exact v1 scope", async () => {
  const invalidCatalogs = [
    { ...catalog, schema: "paige.cloud.unrelated.v1" },
    { ...catalog, catalogVersion: 9 },
    { ...catalog, scope: { ...scope, organization: "90000000-0000-4000-8000-000000000009" } },
    { ...catalog, scope: { ...scope, project: "foreign" } },
    { ...catalog, scope: { ...scope, application: "foreign" } },
    { ...catalog, scope: { ...scope, environment: "foreign" } },
    { ...catalog, scope: undefined },
    { ...catalog, services: [{ id: service.id, operationalAvailability: { state: "live" } }] },
    { ...catalog, services: [service, service] }
  ];
  for (const candidate of invalidCatalogs) {
    await assert.rejects(readCloudServiceStatus(async () => candidate, service.id, scope), { code: "invalid_response" });
  }
  const alternate = { ...catalog, scope: { ...scope, organizationOwner: true } };
  assert.deepEqual((await readCloudServiceStatus(async () => alternate, service.id, scope)).scope, scope);
  const shouldNotRead = () => assert.fail("The expected scope must be checked before invoking the catalog reader");
  await assert.rejects(readCloudServiceStatus(shouldNotRead, service.id), TypeError);
  await assert.rejects(readCloudServiceStatus(shouldNotRead, service.id, { ...scope, environment: "development\n" }), TypeError);
});

test("SDK and CLI show identical scoped status without confusing evidence and entitlement", async () => {
  let closed = false;
  let reads = 0;
  const fetch = async (url, options) => {
    reads += 1;
    assert.ok(url.endsWith("/projects/workspace/applications/reference/environments/development/services"));
    assert.equal(options.headers["X-Paige-Engineering-Agent"], credential);
    return closed ? Response.json({}, { status: 401 }) : Response.json(catalog);
  };
  const sdk = createPaigeCloudClient({ engineeringAgentCredential: credential, fetch });
  const readCatalog = () => sdk.readServiceCatalog(scope);
  const expected = await readCloudServiceStatus(readCatalog, service.id, scope);
  assert.deepEqual(expected, { schema: "paige.cloud.environment-service-status.v1", catalogVersion: 1, scope, service });

  async function run(id) {
    let out = "", err = "";
    const code = await runPaigeCloudCli(["services", "show", ...scopeArgs, "--service", id], {
      input: Readable.from([credential]), fetch,
      stdout: { write: value => { out += value; } }, stderr: { write: value => { err += value; } }
    });
    return { out, err, code };
  }
  const shown = await run(service.id);
  assert.equal(shown.code, 0);
  assert.deepEqual(JSON.parse(shown.out), expected);
  assert.equal((await run("../other")).code, 2);
  assert.equal(reads, 2);
  const absent = await run("cloud.workspace");
  assert.equal(absent.code, 1);
  assert.match(absent.err, /not listed/);
  closed = true;
  const withdrawn = await run(service.id);
  assert.equal(withdrawn.code, 1);
  assert.equal(withdrawn.out, "");
  assert.match(withdrawn.err, /current Engineering Agent credential/);
  assert.ok(!withdrawn.err.includes(credential));
});
