import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createEngineeringAgentAccess, engineeringAgentHeader } from "./engineering-agent.mjs";
import { createAccountHandler } from "./handler.mjs";

const organization = "90000000-0000-4000-8000-000000000001";
const owner = "90000000-0000-4000-8000-000000000002";
const other = "90000000-0000-4000-8000-000000000003";
const id = "90000000-0000-4000-8000-000000000004";
const origin = "https://cloud.example.test";
const edge = "test-only-engineering-agent-edge-key";
const directory = "/api/cloud/v1/organizations/" + organization + "/projects/example";
const env = directory + "/applications/app/environments/development";
const grants = env + "/engineering-agents";
const session = "__Host-paige_cloud_session=";
const observedAt = Date.parse("2026-12-02T10:00:00Z");

function fixture(enabled = true) {
  let row, retired, failAfterData, refuse, expiry = observedAt + 3_600_000, checkedAt = observedAt;
  let authorityReads = 0;
  const decisions = [];
  const records = {
    reserveAccountEmail: async () => true,
    findIdentity: async user => user.subject,
    async issueEngineeringAgent(actor, scope, grantId, digest) {
      if (actor !== owner || scope.organization !== organization) return null;
      if (row) return { error: "agent_grant_conflict" };
      row = { id: grantId, digest, scope, sponsor: actor, issuedAt: new Date(observedAt).toISOString(),
        expiresAt: new Date(expiry).toISOString() };
      return { ...row };
    },
    async listEngineeringAgents(actor) {
      if (actor !== owner) return null;
      return row ? [{ id: row.id, expiresAt: row.expiresAt, revokedAt: retired ?? null }] : [];
    },
    async revokeEngineeringAgent(actor, scope, grantId) {
      if (actor !== owner || grantId !== row?.id || scope.environment !== row.scope.environment) return false;
      retired ??= new Date(observedAt).toISOString();
      return true;
    },
    async readEngineeringAgentAuthority(scope, grantId, digest) {
      authorityReads++;
      if (retired || grantId !== row?.id || digest !== row?.digest ||
          Object.keys(scope).some(key => scope[key] !== row.scope[key])) return null;
      return { id: row.id, sponsor: row.sponsor, expiresAt: row.expiresAt };
    },
    async readWorkloadConfiguration() {
      return { revision: 0, configuration: null };
    },
    async readRepositoryBinding() {
      if (failAfterData) retired = new Date(observedAt).toISOString();
      return { binding: null };
    }
  };
  const decide = args => {
    decisions.push(args);
    return refuse ? { kind: "refuse" } : { kind: "execute", args: args.requestArgs };
  };
  const createHandler = enrollmentMode => createAccountHandler({
    origin, edgeKey: edge, evaluatorEmails: ["owner@example.test", "other@example.test"], enrollmentMode, records,
    identity: { verify: async token => token === "auth.owner.session" ? { subject: owner, email: "owner@example.test" }
      : token === "auth.other.session" ? { subject: other, email: "other@example.test" } : null },
    engineeringAgentAccess: enabled
      ? createEngineeringAgentAccess({ records, decide, signingSecret: edge, clock: () => checkedAt }) : undefined
  });
  let handler = createHandler("evaluator-only");
  async function request(method, path, { actor, token, from, body } = {}) {
    const response = await handler({ rawPath: path, requestContext: { http: { method } },
      cookies: actor ? [session + "auth." + actor + ".session"] : [],
      headers: { "x-paige-cloud-edge": edge, "content-type": "application/json",
        ...(from === undefined ? {} : { origin: from }), ...(token ? { [engineeringAgentHeader]: token } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    return { status: response.statusCode, body: response.body ? JSON.parse(response.body) : null,
      cacheControl: response.headers["cache-control"] };
  }
  return { request, decisions, getRow: () => row, authorityReads: () => authorityReads,
    changeEnrollmentMode: mode => { handler = createHandler(mode); }, failRead: () => { failAfterData = true; },
    refuseRead: () => { refuse = true; }, expire: () => { checkedAt = expiry; } };
}

test("ordinary project owner issues once, lists metadata, reads only the registered catalog and revokes", async () => {
  const { request, decisions, getRow } = fixture();
  const input = { actor: "owner", from: origin, body: { id } };
  assert.equal((await request("POST", grants, input)).status, 201);
  // A second issuance response must not disclose the first credential.
  const duplicate = await request("POST", grants, input);
  assert.deepEqual(duplicate.body, { error: "agent_grant_conflict" });
  assert.equal(duplicate.status, 409);
  const state = getRow();
  assert.match(state.digest, /^[0-9a-f]{64}$/);
  const listing = await request("GET", grants, { actor: "owner" });
  assert.equal(listing.body.agents[0].id, id);
  assert.doesNotMatch(JSON.stringify(listing.body), /digest|token|sponsor|pcag_/);
  assert.equal(decisions.length, 0);
});

test("uses a real returned credential with Spine, rejects mixed, foreign, expired and revoked calls", async () => {
  const { request, decisions, getRow, expire } = fixture();
  const result = await request("POST", grants, { actor: "owner", from: origin, body: { id } });
  assert.equal(result.status, 201);
  assert.equal(result.cacheControl, "no-store");
  const { token } = result.body;
  assert.equal(createHash("sha256").update(token).digest("hex"), getRow().digest);
  assert.ok(!JSON.stringify(getRow()).includes(token));

  const catalog = await request("GET", env + "/services", { token });
  assert.equal(catalog.status, 200);
  assert.equal(catalog.body.services.length, 17);
  assert.equal(decisions[0].caller.principal, "service");
  assert.equal(decisions[0].capability.id, "services.catalog.read");
  for (const [path, options] of [
    [env + "/repository-binding", { token }],
    [env.replace("development", "production") + "/services", { token }],
    [env + "/services", { token, actor: "owner" }],
    [env + "/services", { token, from: origin }],
    [env + "/services", { token: token.slice(0, -1) }],
  ]) assert.equal((await request("GET", path, options)).status, 401);
  assert.equal((await request("DELETE", grants + "/" + id, { actor: "other", from: origin })).status, 404);
  expire();
  assert.equal((await request("GET", env + "/services", { token })).status, 401);
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal((await request("DELETE", grants + "/" + id, { actor: "owner", from: origin })).status, 204);
  }
});

test("requires a live owner session and origin, and checks current revocation again before replying", async () => {
  const { request, failRead, refuseRead } = fixture();
  assert.equal((await request("POST", grants, { from: origin, body: { id } })).status, 401);
  assert.equal((await request("POST", grants, { actor: "owner", from: "https://else.example.test", body: { id } })).status, 403);
  assert.equal((await request("POST", grants, { actor: "other", from: origin, body: { id } })).status, 404);
  const { body: { token } } = await request("POST", grants, { actor: "owner", from: origin, body: { id } });
  failRead();
  assert.deepEqual((await request("GET", env + "/services", { token })).body, { error: "agent_credential_required" });
  assert.equal((await request("POST", grants, { actor: "owner", token, from: origin, body: { id } })).status, 401);
  const gated = fixture();
  const issued = await gated.request("POST", grants, { actor: "owner", from: origin, body: { id } });
  gated.refuseRead();
  assert.equal((await gated.request("GET", env + "/services", { token: issued.body.token })).status, 403);
  assert.equal((await request("GET", env + "/services/" + id, { actor: "owner" })).status, 404);
});

test("the default-off runtime exposes no management operations", async () => {
  const { request } = fixture(false);
  assert.equal((await request("POST", grants, { actor: "owner", from: origin, body: { id } })).status, 404);
  const { body } = await request("GET", "/api/cloud/v1/developer/capabilities", { actor: "owner" });
  assert(body.onboarding.pending.some(item => item.id === "engineering-identity"));
  const available = await fixture().request("GET", "/api/cloud/v1/developer/capabilities", { actor: "owner" });
  assert(!available.body.onboarding.pending.some(item => item.id === "engineering-identity"));
  assert.equal(available.body.operations.filter(item => item.id.startsWith("engineering-agents.")).length, 3);
});

test("a correctly shaped token with the wrong issuer tag never reaches the Accounts database", async () => {
  const { request, authorityReads } = fixture();
  const { body: { token } } = await request("POST", grants, { actor: "owner", from: origin, body: { id } });
  const separator = token.lastIndexOf(".") + 1;
  const changed = token.slice(0, separator) + (token[separator] === "a" ? "b" : "a") + token.slice(separator + 1);
  assert.equal(changed.length, token.length);
  assert.equal((await request("GET", env + "/services", { token: changed })).status, 401);
  assert.equal(authorityReads(), 0);
  assert.equal((await request("GET", env + "/services", { token })).status, 200);
  assert.equal(authorityReads(), 2);
});

test("public and members enrollment preserve existing grants without starting new evaluator credentials", async () => {
  for (const mode of ["public", "members"]) {
    const { request, getRow, changeEnrollmentMode } = fixture();
    const input = { actor: "owner", from: origin, body: { id } };
    const issued = await request("POST", grants, input);
    assert.equal(issued.status, 201);
    const existing = getRow();
    changeEnrollmentMode(mode);
    const fresh = fixture();
    fresh.changeEnrollmentMode(mode);
    assert.equal((await fresh.request("POST", grants, input)).status, 403);
    assert.equal(fresh.getRow(), undefined);
    const denial = await request("POST", grants, { ...input, body: { id: other } });
    assert.equal(denial.status, 403);
    assert.deepEqual(denial.body, { error: "agent_admission_required" });
    assert.equal(getRow(), existing);
    const list = await request("GET", grants, { actor: "owner" });
    assert.equal(list.body.canIssue, false);
    assert.equal(list.body.agents[0].id, id);
    assert.equal((await request("GET", env + "/services", { token: issued.body.token })).status, 200);
    const metadata = await request("GET", "/api/cloud/v1/developer/capabilities", { actor: "owner" });
    assert.ok(!metadata.body.operations.some(item => item.id === "engineering-agents.issue"));
    assert.ok(metadata.body.operations.some(item => item.id === "engineering-agents.revoke"));
    assert.equal((await request("DELETE", grants + "/" + id, { actor: "owner", from: origin })).status, 204);
    assert.equal((await request("GET", env + "/services", { token: issued.body.token })).status, 401);
  }
});
