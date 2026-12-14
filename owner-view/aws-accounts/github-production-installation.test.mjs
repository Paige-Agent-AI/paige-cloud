import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createAccountHandler } from "./handler.mjs";
import { createGitHubDeliveryAuthorization, githubDeliveryCallbackPath } from "./github-delivery-authorization.mjs";
import { createGitHubConnectApprovalIssuer } from "./github-connect-approval-issuer.mjs";
import { createProtectedGitHubDeploymentWorker } from "./protected-github-deployment-worker.mjs";
import { createProtectedGitHubConnectApprovalWorker } from "./protected-github-connect-approval-worker.mjs";

const origin = "https://cloud.example.test";
const edgeKey = "only-for-local-production-consent-tests";
const actor = "10000000-0000-4000-8000-000000000001";
const scope = { organization: "10000000-0000-4000-8000-000000000002", project: "shop",
  application: "store", environment: "production" };
const target = `/api/cloud/v1/organizations/${scope.organization}/projects/shop/applications/store/environments/production/delivery/setup`;
const gitHubContract = "paige.cloud.github-delivery.v1";
const never = () => assert.fail("The consent entry cannot dispatch build or binding Work");

function fixture({ allowProductionConsent = true, allowed = true, productionRepositoryConnect, incumbent } = {}) {
  const queries = [];
  const worker = createProtectedGitHubDeploymentWorker({
    allowProductionConsent, setupWorker: never, registerPush: never, reconcileInstallation: never,
    async queryOne(sql, args) {
      if (sql.includes("read_github_production_connection_setup_v1")) {
        queries.push(args);
        return { phase: "review_required", repository: { name: "example/store", id: "15" }, internal: "withheld" };
      }
      assert.match(sql, /read_github_repository_installation_scope_v1/);
      queries.push(args);
      return { repository: "example/store", repositoryId: "15", witness: "b".repeat(64) };
    },
  });
  async function invoke(operation, request) {
    const requestDigest = createHash("sha256").update(JSON.stringify([operation, request])).digest("hex");
    return (await worker({ contract: gitHubContract, operation, request, requestDigest })).result;
  }
  const githubDeliveryAuthorization = createGitHubDeliveryAuthorization({
    origin, appSlug: "paige-fixture", clientId: "public-fixture-id", clientSecret: "f".repeat(40),
    stateKey: Buffer.alloc(32, 5), allowProductionConsent, allowPreviewConsent: false,
    readRegistration: request => invoke("read-registration", request),
    readAuthorization: never, recordAuthorization: never, request: never,
  });
  const handle = createAccountHandler({ origin, edgeKey, enrollmentMode: "public", productionRepositoryConnect,
    ...(incumbent && { githubDeliveryAuthorization: incumbent, deliverySetup: { execute: never } }),
    ...(allowProductionConsent && { productionGitHubDeliveryAuthorization: { ...githubDeliveryAuthorization,
      readProductionSetup: input => invoke("read-production-setup", input) },
    }),
    identity: { verify: token => ["local.fixture.session", "local.other.session"].includes(token) && { email: "customer@example.test" } },
    records: { reserveAccountEmail: never, findIdentity: () => actor,
      registryApplications: (selected, organization, project) => allowed && selected === actor &&
        organization === scope.organization && project === scope.project
        ? [{ id: scope.application, environments: incumbent ? ["preview", "production"] : ["production"] }] : [] },
  });
  function post({ signedIn = true, caller = origin, request = { action: "authorize" }, path = target, method = "POST",
    query, token = "local.fixture.session" } = {}) {
    return handle({ rawPath: path, rawQueryString: query, requestContext: { http: { method } },
      headers: { "x-paige-cloud-edge": edgeKey, origin: caller, "content-type": "application/json" },
      cookies: signedIn ? ["__Host-paige_cloud_session=" + token] : [],
      body: JSON.stringify(request) });
  }
  return { post, invoke, queries };
}

test("signed-in customer starts GitHub production consent using the protected registered target", async () => {
  const sample = fixture();
  const reply = await sample.post();
  assert.equal(reply.statusCode, 200);
  const data = JSON.parse(reply.body);
  assert.deepEqual(data.scope, scope);
  const oauth = new URL(data.authorizationUrl);
  assert.equal(oauth.origin + oauth.pathname, "https://github.com/login/oauth/authorize");
  assert.ok(oauth.searchParams.get("state"));
  assert.deepEqual(sample.queries, [{ actor, ...scope }]);
});

test("the signed-in status read recovers the next step after a reload without provider tokens", async () => {
  const sample = fixture();
  const first = await sample.post({ method: "GET" });
  const second = await sample.post({ method: "GET" });
  assert.equal(first.statusCode, 200);
  assert.equal(second.body, first.body);
  assert.equal(first.headers["cache-control"], "no-store");
  assert.deepEqual(JSON.parse(first.body), { contract: "paige.cloud.delivery.setup.v1", scope,
    phase: "review_required", repository: { name: "example/store", id: "15" } });
  assert.equal((await sample.post({ method: "GET", signedIn: false })).statusCode, 401);
});

test("unauthenticated, wrong-origin and unregistered customers cannot open the production consent worker", async () => {
  const sample = fixture();
  assert.equal((await sample.post({ signedIn: false })).statusCode, 401);
  assert.equal((await sample.post({ caller: "https://foreign.example.test" })).statusCode, 403);
  assert.equal((await sample.post({ request: { action: "authorize", environment: "staging" } })).statusCode, 400);
  assert.deepEqual(sample.queries, []);
  const foreign = fixture({ allowed: false });
  assert.equal((await foreign.post()).statusCode, 404);
  assert.deepEqual(foreign.queries, []);
});

test("the dormant production gate closes at both Accounts and the protected receipt worker", async () => {
  const sample = fixture({ allowProductionConsent: false });
  assert.equal((await sample.post()).statusCode, 404);
  await assert.rejects(sample.invoke("read-registration", { actor, scope }), /Invalid protected GitHub deployment request/);
  assert.deepEqual(sample.queries, []);
});

test("the shared callback routes both genuine states and denies a substituted realm or session before worker I/O", async () => {
  const originalReads = [];
  const incumbent = createGitHubDeliveryAuthorization({
    origin, appSlug: "paige-fixture", clientId: "public-fixture-id", clientSecret: "f".repeat(40), stateKey: Buffer.alloc(32, 9),
    async readRegistration(request) {
      originalReads.push(request.scope.environment);
      return { repository: "example/store", repositoryId: "15", witness: "b".repeat(64) };
    }, readAuthorization: never, recordAuthorization: never, request: never,
  });
  const sample = fixture({ incumbent });
  async function begin(path) {
    const response = await sample.post({ path });
    assert.equal(response.statusCode, 200);
    return new URL(JSON.parse(response.body).authorizationUrl).searchParams.get("state");
  }
  const current = await begin(target);
  const previous = await begin(target.replace("/production/", "/preview/"));
  function callback(state, token, caller = sample) {
    return caller.post({ method: "GET", path: githubDeliveryCallbackPath, token,
      query: new URLSearchParams({ state, error: "access_denied" }).toString() });
  }
  function changeEnvironment(state, environment) {
    const [payload, signature] = state.split(".");
    const decoded = JSON.parse(Buffer.from(payload, "base64url"));
    decoded.scope.environment = environment;
    return Buffer.from(JSON.stringify(decoded)).toString("base64url") + "." + signature;
  }

  assert.equal((await callback(current)).statusCode, 409);
  assert.equal((await callback(previous)).statusCode, 409);
  assert.deepEqual(originalReads, ["preview", "preview"]);
  assert.deepEqual(sample.queries, [{ actor, ...scope }, { actor, ...scope }]);
  assert.equal((await callback(changeEnvironment(previous, "production"))).statusCode, 409);
  assert.equal((await callback(changeEnvironment(current, "preview"))).statusCode, 409);
  assert.equal((await callback(current, "local.other.session")).statusCode, 409);
  assert.equal((await callback(current, undefined, fixture({ incumbent, allowProductionConsent: false }))).statusCode, 404);
  assert.deepEqual(originalReads, ["preview", "preview"]);
  assert.deepEqual(sample.queries, [{ actor, ...scope }, { actor, ...scope }]);
});

test("production review requires explicit approval and a lost binding reply recovers one connection", async () => {
  const id = number => `10000000-0000-4000-8000-00000000000${number}`;
  const now = Date.parse("2026-12-12T22:00:00Z");
  const snapshot = { actor, scope, repositoryId: "15", repository: "example/store", installationId: "16",
    consentReceiptId: id(5), expectedBindingId: null, accountsMembershipRevision: id(6),
    accountsProjectGrantRevision: id(7), consentExpiresAt: now + 60_000 };
  const commit = "c".repeat(40);
  let published;
  let written;
  let writes = 0;
  const privateConnect = createProtectedGitHubConnectApprovalWorker({
    environment: "production", clock: () => now,
    readCurrentSnapshot: async () => snapshot,
    observeRef: async input => ({ ...input, status: "authorized", commit, providerValidUntil: new Date(now + 4_000).toISOString() }),
    publishDecision: async approval => { published = approval; return true; },
    readBinding: async approval => approval.approvalId === published?.approvalId ? written : null,
    applyBinding: async approval => {
      if (approval.approvalId !== published?.approvalId) return null;
      writes++;
      const { operationId, repositoryId, ref } = approval.claim;
      written = { operationId, repositoryId, ref };
      throw new Error("simulated acknowledgement loss");
    },
  });
  async function call(operation, request) {
    const requestDigest = createHash("sha256").update(JSON.stringify([operation, request])).digest("hex");
    return (await privateConnect({ contract: "paige.cloud.github-connect-approval.invoke.v1", operation, request, requestDigest })).result;
  }
  const issuer = createGitHubConnectApprovalIssuer({ allowProductionBinding: true, clock: () => now,
    reviewKey: "d".repeat(64), readCurrentSnapshot: request => call("read-review-snapshot", request),
    readRepositoryAccess: request => call("observe-review-ref", request),
    publishDecision: request => call("publish-reviewed-decision", request),
    connectDecision: request => call("connect-reviewed-decision", request),
  });
  const { post } = fixture({ productionRepositoryConnect: issuer });
  const selected = { operationId: id(3), repositoryId: "15", ref: "refs/heads/main" };
  const path = target.replace(/setup$/, "connection-review");
  const send = (action, proof = {}) => post({ path, request: { action, ...selected, ...proof } });
  const first = await send("prepare");
  assert.equal(first.statusCode, 200);
  const review = JSON.parse(first.body);
  assert.equal(review.commit, commit);
  assert.equal(published, undefined);
  const proof = { reviewedCommit: review.commit, reviewToken: review.reviewToken };
  assert.equal((await send("connect", proof)).statusCode, 503);
  assert.equal(writes, 0);
  assert.equal((await send("approve", { ...proof, reviewedCommit: "f".repeat(40) })).statusCode, 404);
  assert.equal((await send("approve", proof)).statusCode, 200);
  assert.equal(published.claim.environment, "production");
  assert.equal((await send("connect", proof)).statusCode, 503);
  const recovered = await send("connect", proof);
  assert.equal(recovered.statusCode, 200);
  assert.deepEqual(JSON.parse(recovered.body), { scope, connection: selected });
  assert.equal(writes, 1);
});
