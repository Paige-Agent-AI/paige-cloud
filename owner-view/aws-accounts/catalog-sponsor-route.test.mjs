import assert from "node:assert/strict";
import test from "node:test";
import { createAccountHandler } from "./handler.mjs";

const id = n => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const origin = "https://paigecloud.tech";
const edgeKey = "accounts tested-trusted-edge-key-123456";
const scope = { organization: id(1), project: "ask-paige", application: "ask-paige", environment: "production" };
const directory = "/api/cloud/v1/organizations/" + scope.organization +
  "/projects/ask-paige/applications/ask-paige/environments/production/engineering-agent-connections";
const target = directory + "/" + id(3) + "/catalog-proposal";
const requestRef = "test_original_catalog_request_v1";
const presentationRef = id(7);
const cookie = "__Host-paige_cloud_session=header.payload.signature";
const prepared = { status: 200, result: { state: "catalog_proposal_prepared", requestRef, workId: id(4),
  workVersion: "2", attempt: 1, threadId: id(5), proposalId: id(6), proposalDigest: "a".repeat(64),
  expiresAt: "2050-07-01T12:00:00.000Z", replayed: true } };

function fixture({ mounted = true, closed = false, validSession = true, revokeDuringRead = false,
  registeredScope = true, registrationAllowed = true, sponsorScope = scope } = {}) {
  let active = validSession;
  const events = [];
  const contexts = [];
  const catalog = {
    catalogProposalPreparation: {
      async prepare(value) { events.push(["prepare", value]); return prepared; },
      async readExisting(value) {
        events.push(["native lookup", value]);
        if (revokeDuringRead) active = false;
        return closed ? { status: 404 } : prepared;
      },
      async readChoiceReceipt(value) {
        events.push(["read closed original", value]);
        return { status: 200, result: { state: "closed", workId: id(4), workVersion: "3", attempt: 1 } };
      }
    },
    catalogSponsorEntry: {
      scope,
      async startPresentation(key, reauth) { assert.equal(await reauth(), id(2)); events.push(["original release entry", key]); },
      async readPresentation(key) {
        events.push(["read only original checkpoint", key]);
        return { workId: id(4), workVersion: "2", attempt: 1, presentationRef };
      },
      async submitSponsorChoice(value, reauth) {
        assert.equal(await reauth(), id(2));
        events.push(["actual input entry", value]);
        return { state: "closed", workId: id(4), workVersion: "3", attempt: 1 };
      }
    }
  };
  const handler = createAccountHandler({
    origin, edgeKey, enrollmentMode: "public", engineeringAgentAccess: {},
    engineeringAgentConnectionsEnabled: true, engineeringAgentRegistrationScope: Object.values(scope).join("/"),
    engineeringAgentRegistrationAllowed: () => registrationAllowed,
    identity: { verify: async () => active ? { subject: "test", email: "signed-in@example.test" } : null },
    records: { findIdentity: async () => id(2), reserveAccountEmail: async () => true,
      async registryApplications(actor, organization, project) {
        assert.deepEqual([actor, organization, project], [id(2), scope.organization, scope.project]);
        return registeredScope ? [{ id: scope.application, environments: [scope.environment] }] : [];
      },
      async listEngineeringAgentConnections() { return { connections: [], nextCursor: null }; } },
    catalogSponsor: mounted ? {
      scope: sponsorScope,
      async run(context, useRuntime) {
        contexts.push(context);
        assert.equal(await context.currentSponsor(), id(2));
        return useRuntime(catalog);
      }
    } : undefined
  });
  const request = (rawPath, body, options = {}) => handler({
    rawPath, requestContext: { http: { method: options.method ?? "POST" } },
    headers: { "x-paige-cloud-edge": edgeKey, origin, "content-type": "application/json", ...options.headers },
    cookies: options.cookies ?? [cookie], body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { request, events, contexts };
}

test("dormant, unmatched and unauthorized Catalog routes return 404 across every stage", async () => {
  const unmounted = fixture({ mounted: false });
  const foreign = fixture({ sponsorScope: { ...scope, application: "other" } });
  const disallowed = fixture({ registrationAllowed: false });
  const preview = target.replace("/production/", "/preview/");
  const tenant = target.replace(scope.organization, id(98));
  for (const stage of ["", "/presentation", "/choice"]) {
    const body = stage === "/choice" ? { requestRef, presentationRef, choice: "approve" } : { requestRef };
    assert.equal((await unmounted.request(target + stage, body)).statusCode, 404);
    assert.equal((await foreign.request(target + stage, body)).statusCode, 404);
    assert.equal((await disallowed.request(target + stage, body)).statusCode, 404);
    assert.equal((await fixture().request(preview + stage, body)).statusCode, 404);
    assert.equal((await fixture().request(tenant + stage, body)).statusCode, 404);
    assert.equal((await fixture().request(target + stage, body, { method: "GET" })).statusCode, 404);
  }
  assert.deepEqual(unmounted.events, []);
  assert.deepEqual(unmounted.contexts, []);
  assert.deepEqual(foreign.contexts, []);
  assert.deepEqual(disallowed.contexts, []);
});

test("a matched scope requires a signed-in, same-origin sponsor without agent assertions", async () => {
  const f = fixture();
  for (const stage of ["", "/presentation", "/choice"]) {
    const body = stage === "/choice" ? { requestRef, presentationRef, choice: "approve" } : { requestRef };
    assert.equal((await f.request(target + stage, body, { cookies: [] })).statusCode, 401);
    assert.equal((await f.request(target + stage, body, { headers: { "x-paige-engineering-agent": "ignored" } })).statusCode, 401);
  }
  assert.equal((await f.request(target, { requestRef }, { headers: { origin: "https://elsewhere.test" } })).statusCode, 403);
  assert.deepEqual(f.events, []);
  assert.deepEqual(f.contexts, []);
});

test("the matched sponsor prepares, presents and closes exactly through the original entry", async () => {
  const f = fixture();
  const first = await f.request(target, { requestRef });
  assert.equal(first.statusCode, 200);
  assert.equal(first.headers["cache-control"], "no-store");
  assert.deepEqual(JSON.parse(first.body), {
    state: "catalog_proposal_prepared", execution: "unavailable", requestRef,
    workId: id(4), workVersion: "2", attempt: 1, proposalId: id(6), proposalDigest: "a".repeat(64),
    expiresAt: "2050-07-01T12:00:00.000Z", replayed: true
  });
  const next = await f.request(target + "/presentation", { requestRef });
  assert.equal(next.statusCode, 200);
  assert.equal(JSON.parse(next.body).state, "catalog_proposal_presented");
  assert.deepEqual(JSON.parse(next.body).presentation, {
    operation: "services.catalog.read", method: "GET",
    path: `/api/cloud/v1/organizations/${scope.organization}/projects/ask-paige/applications/ask-paige/environments/production/services`,
    receiptRef: presentationRef
  });
  const choice = await f.request(target + "/choice", { requestRef, presentationRef, choice: "decline" });
  assert.equal(choice.statusCode, 200);
  assert.deepEqual(JSON.parse(choice.body), { state: "catalog_choice_closed", requestRef, workId: id(4),
    workVersion: "3", attempt: 1, execution: "unavailable" });
  assert.deepEqual(f.events.map(([name]) => name), ["prepare", "original release entry", "native lookup",
    "read only original checkpoint", "native lookup", "actual input entry"]);
  const directoryPage = await f.request(directory, undefined, { method: "GET" });
  assert.equal(JSON.parse(directoryPage.body).catalogQualificationAvailable, true);
});

test("invalid catalog input is rejected before the original ports", async () => {
  const f = fixture();
  assert.equal((await f.request(target, {})).statusCode, 400);
  assert.equal((await f.request(target, { requestRef: "bad ref" })).statusCode, 400);
  assert.equal((await f.request(target + "/choice", { requestRef, presentationRef: "bad", choice: "approve" })).statusCode, 400);
  assert.equal((await f.request(target + "/choice", { requestRef, presentationRef, choice: "resume" })).statusCode, 400);
  assert.equal((await f.request(target + "/choice", { requestRef, presentationRef, choice: "decline", terminalId: id(9) })).statusCode, 400);
  assert.deepEqual(f.events, []);
});

test("the sponsor session is rechecked and a withdrawn scope reaches nothing", async () => {
  const withdrawn = fixture({ revokeDuringRead: true });
  assert.equal((await withdrawn.request(target + "/choice", { requestRef, presentationRef, choice: "approve" })).statusCode, 401);
  assert.deepEqual(withdrawn.events.map(([name]) => name), ["native lookup"]);
  const unregistered = fixture({ registeredScope: false });
  assert.equal((await unregistered.request(target, { requestRef })).statusCode, 404);
  assert.deepEqual(unregistered.contexts, []);
  assert.deepEqual(unregistered.events, []);
  const closed = fixture({ closed: true });
  assert.equal((await closed.request(target + "/choice", { requestRef, presentationRef, choice: "approve" })).statusCode, 200);
  assert.deepEqual(closed.events.map(([name]) => name), ["native lookup", "read closed original"]);
});

test("the native context carries only the frozen scope, actor, connection and session fingerprint", async () => {
  const f = fixture();
  assert.equal((await f.request(target, { requestRef })).statusCode, 200);
  assert.equal(f.contexts.length, 1);
  const [context] = f.contexts;
  assert.deepEqual(Object.keys(context), ["scope", "actorId", "connectionId", "sessionId", "signal", "currentSponsor"]);
  assert.deepEqual(context.scope, scope);
  assert.equal(context.actorId, id(2));
  assert.equal(context.connectionId, id(3));
  assert.match(context.sessionId, /^[a-f0-9]{64}$/);
  assert.ok(Object.isFrozen(context));
  assert.equal(Object.hasOwn(context, "token"), false);
  assert.equal(context.signal.aborted, true);
  assert.equal(await context.currentSponsor(), null);
});
