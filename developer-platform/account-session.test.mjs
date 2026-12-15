import assert from "node:assert/strict";
import test from "node:test";
import { createAccountHandler } from "../owner-view/aws-accounts/handler.mjs";
import { createPaigeCloudAccountClient } from "./account-session.mjs";

const origin = "https://paigecloud.tech";
const owner = "90000000-0000-4000-8000-000000000011";
const environment = { organization: "90000000-0000-4000-8000-000000000012",
  project: "workspace", application: "sample-app", environment: "production" };
const foreign = { ...environment, organization: "90000000-0000-4000-8000-000000000013" };
const binding = { repository: "example/reference", repositoryId: "1234", ref: "refs/heads/main",
  recordedAt: "2026-12-14T00:00:00Z" };

test("browser API uses the original session, scope, and repository binding without projecting it as consent", async () => {
  const edgeKey = "synthetic-account-session-sdk-edge";
  let session = true;
  let granted = true;
  let current = binding;
  const owns = (actor, organization) => granted && actor === owner && organization === environment.organization;
  const handler = createAccountHandler({
    origin, edgeKey, enrollmentMode: "public",
    identity: { verify: async () => ({ subject: owner, email: "owner@example.test" }) },
    records: {
      reserveAccountEmail: async () => true,
      findIdentity: async () => owner,
      registryProjects: async (actor, organization) => owns(actor, organization) ? [{ id: environment.project }] : null,
      registryApplications: async (actor, organization, project) =>
        owns(actor, organization) && project === environment.project ? [{ id: environment.application }] : null,
      readRepositoryBinding: async (actor, scope) =>
        owns(actor, scope.organization) && scope.environment === environment.environment ? { binding: current } : null,
      readWorkloadConfiguration: async () => ({ revision: 0, configuration: null })
    }
  });
  const client = createPaigeCloudAccountClient({ location: { origin }, async fetch(url, request) {
    const target = new URL(url);
    assert.equal(target.origin, origin);
    assert.equal(request.method, "GET");
    assert.equal(request.credentials, "same-origin");
    assert.equal(request.cache, "no-store");
    assert.equal(request.redirect, "error");
    assert.deepEqual(request.headers, { Accept: "application/json" });
    const result = await handler({
      rawPath: target.pathname, requestContext: { http: { method: request.method } },
      cookies: session ? ["__Host-paige_cloud_session=synthetic.owner.session"] : [],
      headers: { "x-paige-cloud-edge": edgeKey }
    });
    return new Response(result.body, { status: result.statusCode, headers: result.headers });
  } });
  assert.equal((await client.readCapabilities()).schema, "paige.cloud.developer-capabilities.v1");
  assert.deepEqual(await client.listProjects(environment.organization), [{ id: "workspace" }]);
  assert.deepEqual(await client.listApplications(environment), [{ id: "sample-app" }]);
  assert.deepEqual(await client.readRepositoryBinding(environment), { binding });
  assert.deepEqual((await client.readServiceCatalog(environment)).scope, environment);
  await assert.rejects(client.readRepositoryBinding(foreign), { code: "not_found" });
  const workflowBinding = { ...binding, deliveryMethod: "github-actions-oidc.v1", workflowPath: ".github/workflows/release.yml" };
  current = { ...workflowBinding, sourceConnection: "private-fixture-field" };
  assert.deepEqual(await client.readRepositoryBinding(environment), { binding: workflowBinding });
  for (const metadata of [{ workflowPath: undefined }, { deliveryMethod: undefined }, { workflowPath: "release.yml" }]) {
    current = { ...workflowBinding, ...metadata };
    await assert.rejects(client.readRepositoryBinding(environment), { code: "invalid_response" });
  }
  current = null;
  assert.deepEqual(await client.readRepositoryBinding(environment), { binding: null });
  granted = false;
  await assert.rejects(client.readRepositoryBinding(environment), { code: "not_found" });
  session = false;
  await assert.rejects(client.readCapabilities(), { code: "sign_in_required" });
});

test("foreign origin, malformed response and failed transport do not trigger alternate requests", async () => {
  assert.throws(() => createPaigeCloudAccountClient({ location: { origin: "https://example.test" } }), TypeError);
  let calls = 0;
  const client = createPaigeCloudAccountClient({ location: { origin }, async fetch() {
    calls += 1;
    if (calls === 1) return Response.json({ binding: { ...binding, ref: "refs/tags/foreign" } });
    throw new Error("private transport detail");
  } });
  await assert.rejects(client.listApplications({ ...environment, project: "workspace\n" }), TypeError);
  assert.equal(calls, 0);
  await assert.rejects(client.readRepositoryBinding(environment), { code: "invalid_response" });
  await assert.rejects(client.readRepositoryBinding(environment), error =>
    error.code === "service_unavailable" && !error.message.includes("private"));
  assert.equal(calls, 2);
});
