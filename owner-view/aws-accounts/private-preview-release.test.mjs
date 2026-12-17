import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { createAccountHandler } from "./handler.mjs";
import { createPrivatePreviewRelease, parsePrivatePreviewGrants } from "./private-preview-release.mjs";
import { createPreviewAgentAuthentication, previewAgentHeader, signPreviewAgentRequest } from "./private-preview-agent.mjs";
import { createPreviewUnits, memoryPreviewUnitRegistry } from "./private-preview-units.mjs";

const organization = "00000000-0000-4000-8000-000000000001";
const publisher = "00000000-0000-4000-8000-000000000002";
const reviewer = "00000000-0000-4000-8000-000000000003";
const ungranted = "00000000-0000-4000-8000-000000000004";
const agent = "00000000-0000-4000-8000-000000000005";
const origin = "https://cloud.example.test";
const edgeKey = "private-edge-key-for-account-fixture";
const route = `/api/cloud/v1/organizations/${organization}/projects/example/applications/design/environments/preview/private-preview`;
const operationId = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const approved = ["Business room", "Files home"].map(title => {
  const body = Buffer.from(`<!doctype html><title>${title}</title><main>${title}</main>`);
  return { body, digest: createHash("sha256").update(body).digest("hex"), bytes: body.length };
});

function setup({ intake = false, managementAuthority = true } = {}) {
  const blobs = new Map();
  const readCounts = { state: 0, artifact: 0 };
  let artifactHook;
  const active = new Set([publisher, reviewer, ungranted]);
  const withdrawnSessions = new Set();
  let tag = 0;
  let state;
  let now = new Date("2026-12-01T06:00:00Z");
  const expiresAt = "2026-12-01T07:00:00Z";
  const target = `${organization}/example/design/preview`;
  const grants = parsePrivatePreviewGrants(target, JSON.stringify([
    { account: publisher, expiresAt, actions: ["metadata", "publish", "rollback", ...(intake ? ["submit", "publish-reviewed"] : [])],
      reviewedArtifacts: approved.map(({ digest, bytes }) => ({ digest, bytes })) },
    { account: reviewer, expiresAt, actions: ["content", ...(intake ? ["metadata", "review"] : [])] }
  ]));
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const privatePreviewAgent = createPreviewAgentAuthentication({ origin, target, clock: () => now.getTime(),
    configuration: JSON.stringify({ id: agent, sponsor: publisher, publicKey: publicKey.export({ format: "jwk" }).x, expiresAt }) });
  grants.push({ ...grants[0], kind: "agent", account: agent, actions: ["metadata", "publish", "rollback"] });
  const storage = {
    async readState() { readCounts.state++; return state ? { state, tag } : null; },
    async putArtifact(scope, digest, content) {
      if (!blobs.has(digest)) blobs.set(digest, content);
      return digest;
    },
    async readArtifact(scope, digest) { readCounts.artifact++; artifactHook?.(); return blobs.get(digest); },
    async compareAndSetState(scope, expected, next) {
      if (expected !== (state ? tag : undefined)) return false;
      state = next;
      tag++;
      return true;
    }
  };
  const units = createPreviewUnits({ store: storage, registry: memoryPreviewUnitRegistry(), clock: () => now });
  const records = {
    async reserveAccountEmail() { return true; },
    async findIdentity(user) { return user.account; },
    async registryApplications(account) {
      return active.has(account) ? [{ id: "design", environments: ["preview"],
        privatePreview: { blueprint: "hosted-private-preview-v1", environment: "preview" } }] : null;
    },
    ...(managementAuthority && {
      async lockPrivatePreviewManagementAuthority({ actor, sessionId, scope: lockedScope, unitId, unitRevision,
        action, recipient, operationId }) {
        if (!active.has(actor) || !/^[a-f0-9]{64}$/.test(sessionId ?? "") ||
            !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(operationId ?? "") ||
            !["share", "revoke", "close"].includes(action) ||
            lockedScope?.organization !== organization || lockedScope?.project !== "example" ||
            lockedScope?.application !== "design" || lockedScope?.environment !== "preview") return false;
        if (action === "share" && !active.has(recipient)) return false;
        if (action === "close" ? recipient !== null : typeof recipient !== "string") return false;
        const unit = await units.snapshot(unitId, lockedScope);
        if (!unit || unit.revision !== unitRevision || unit.revokedAt ||
            Date.parse(unit.expiresAt) <= now.getTime()) return false;
        return unit.grants.some(grant => grant.account === actor && (grant.kind ?? "account") === "account" &&
          grant.actions?.includes("metadata") && Date.parse(grant.expiresAt) > now.getTime());
      }
    })
  };
  const handler = createAccountHandler({ origin, edgeKey, enrollmentMode: "members", privatePreviewAgent,
    privatePreviewRelease: createPrivatePreviewRelease({ grants, store: storage, clock: () => now }),
    privatePreviewUnits: units,
    identity: { async verify(token) {
      const account = token.split(".")[1];
      return withdrawnSessions.has(account) ? null : { email: "user@example.test", account };
    } },
    records
  });
  async function request(method, account, path = route, body, callerOrigin = origin, assertion) {
    return handler({ rawPath: path, requestContext: { http: { method } },
      headers: { "x-paige-cloud-edge": edgeKey, "content-type": "application/json",
        ...(callerOrigin && { origin: callerOrigin }), ...(assertion && { [previewAgentHeader]: assertion }) },
      cookies: account ? [`__Host-paige_cloud_session=session.${account}.test`] : [],
      body: body && JSON.stringify(body) });
  }
  const signRequest = (method, body, overrides) => signPreviewAgentRequest(privateKey,
    { agent, origin, method, path: route, body: body && JSON.stringify(body), seconds: now.getTime() / 1000, ...overrides });
  return { request, units, blobs, readCounts, onArtifactRead: callback => { artifactHook = callback; }, state: () => state, signRequest,
    revoke: account => active.delete(account), withdrawSession: account => withdrawnSessions.add(account),
    expire: () => { now = new Date(expiresAt); } };
}

function publish(release, id, expectedOperation) {
  return { action: "publish", operationId: operationId(id), expectedOperation, digest: release.digest,
    html: release.body.toString("base64") };
}

test("a submitted artifact stays private until an exact scoped approval and release", async () => {
  const { request, state, blobs, signRequest } = setup({ intake: true });
  const body = Buffer.from("<!doctype html><title>New build</title>");
  const digest = createHash("sha256").update(body).digest("hex");
  const submissionId = operationId(20);
  const candidate = { action: "submit", submissionId, digest, html: body.toString("base64") };
  const release = { action: "publish", submissionId, digest, operationId: operationId(21), expectedOperation: null };
  const review = { action: "review", submissionId, digest, decision: "approved" };
  assert.equal((await request("POST", publisher, route, candidate)).statusCode, 200);
  assert.equal((await request("POST", publisher, route, candidate)).statusCode, 200);
  assert.equal(blobs.size, 1);
  assert.equal(state().serving, null);
  assert.equal((await request("GET", reviewer, route + "/content")).statusCode, 404);
  assert.equal((await request("GET", publisher, `${route}/review/${submissionId}`)).statusCode, 404);
  const preview = await request("GET", reviewer, `${route}/review/${submissionId}`);
  assert.equal(preview.statusCode, 200);
  assert.match(preview.headers["content-type"], /^text\/plain/);
  assert.deepEqual(Buffer.from(preview.body, "base64"), body);
  assert.match(preview.headers["content-security-policy"], /^sandbox /);
  assert.equal((await request("POST", publisher, route, review)).statusCode, 404);
  assert.equal((await request("POST", publisher, route, release)).statusCode, 409);
  assert.equal((await request("POST", reviewer, route, { ...review, digest: approved[0].digest })).statusCode, 409);
  assert.equal((await request("POST", reviewer, route, review)).statusCode, 200);
  assert.equal((await request("POST", reviewer, route, review)).statusCode, 200);
  assert.equal(state().serving, null);
  const agentStatus = await request("GET", null, route, undefined, null, signRequest("GET"));
  assert.deepEqual(JSON.parse(agentStatus.body), { serving: null });
  assert.equal((await request("POST", null, route, release, null, signRequest("POST", release))).statusCode, 404);
  assert.equal((await request("POST", publisher, route, release)).statusCode, 200);
  assert.equal((await request("POST", publisher, route, release)).statusCode, 200);
  const serving = await request("GET", reviewer, route + "/content");
  assert.deepEqual(Buffer.from(serving.body, "base64"), body);
  assert.equal(state().operations.length, 1);
  assert.deepEqual(state().operations[0].approval, { submissionId, reviewer, at: "2026-12-01T06:00:00.000Z" });
  assert.equal((await request("POST", publisher, route, publish(approved[0], 22, operationId(21)))).statusCode, 200);
  assert.deepEqual(JSON.parse((await request("GET", null, route, undefined, null, signRequest("GET"))).body).previous, []);
  const rollback = { action: "rollback", operationId: operationId(23), expectedOperation: operationId(22), digest };
  assert.equal((await request("POST", null, route, rollback, null, signRequest("POST", rollback))).statusCode, 404);
  assert.equal((await request("POST", publisher, route, rollback)).statusCode, 200);
  assert.equal((await request("POST", publisher, route, rollback)).statusCode, 200);
  assert.deepEqual(state().operations.at(-1).approval, state().operations[0].approval);
});

test("scoped publisher changes an immutable release and rolls back through the account route", async () => {
  const { request, state, blobs } = setup();
  const [first, second] = approved;
  const body = publish(first, 1, null);
  assert.equal((await request("GET", reviewer, route + "/content")).statusCode, 404);
  assert.equal((await request("POST", publisher, route, body)).statusCode, 200);
  assert.equal((await request("POST", publisher, route, body)).statusCode, 200);
  assert.equal(state().operations.length, 1);
  async function checkServing(release) {
    const result = await request("GET", reviewer, route + "/content");
    assert.equal(result.statusCode, 200);
    assert.match(result.headers["content-security-policy"], /^sandbox allow-scripts; default-src 'none'/);
    assert.equal(result.headers["cache-control"], "private, no-store");
    assert.equal(result.headers["x-paige-preview-sha256"], release.digest);
    assert.deepEqual(Buffer.from(result.body, "base64"), release.body);
  }
  await checkServing(first);
  assert.equal((await request("POST", publisher, route, publish(second, 2, operationId(1)))).statusCode, 200);
  await checkServing(second);
  const rollback = { action: "rollback", operationId: operationId(3), expectedOperation: operationId(2), digest: first.digest };
  assert.equal((await request("POST", publisher, route, rollback)).statusCode, 200);
  await checkServing(first);
  assert.equal(blobs.size, 2);
  assert.equal(state().operations.length, 3);
});

test("the preview route rejects unauthorized, stale, foreign and unreviewed effects", async () => {
  const { request, state, blobs, revoke, expire } = setup();
  const body = publish(approved[0], 1, null);
  assert.equal((await request("POST", publisher, route, body, "https://elsewhere.example.test")).statusCode, 403);
  assert.equal((await request("POST", null, route, body)).statusCode, 401);
  for (const account of [reviewer, ungranted]) assert.equal((await request("POST", account, route, body)).statusCode, 404);
  for (const path of [route.replace("/example/", "/foreign/"), route.replace("/preview/", "/production/")]) {
    assert.equal((await request("POST", publisher, path, body)).statusCode, 404);
  }
  assert.equal((await request("POST", publisher, route, { ...body, html: "aGVsbG8=" })).statusCode, 400);
  assert.equal((await request("POST", publisher, route, { ...body, expectedOperation: operationId(5) })).statusCode, 409);
  assert.equal(blobs.size, 0);
  assert.equal((await request("POST", publisher, route, body)).statusCode, 200);
  assert.equal((await request("POST", publisher, route, publish(approved[1], 1, null))).statusCode, 409);
  revoke(reviewer);
  assert.equal((await request("GET", reviewer, route + "/content")).statusCode, 404);
  expire();
  assert.equal((await request("POST", publisher, route, publish(approved[1], 2, operationId(1)))).statusCode, 404);
  assert.equal(state().operations.length, 1);
});

test("the dedicated agent signs its own update and rollback through the same release history", async () => {
  const { request, state, signRequest, revoke } = setup();
  const [first, second] = approved;
  assert.equal((await request("POST", publisher, route, publish(first, 1, null))).statusCode, 200);
  const status = await request("GET", null, route, undefined, null, signRequest("GET"));
  assert.equal(JSON.parse(status.body).operation, operationId(1));

  const update = publish(second, 2, operationId(1));
  const assertion = signRequest("POST", update);
  assert.equal((await request("POST", null, route, { ...update, digest: first.digest }, null, assertion)).statusCode, 401);
  assert.equal((await request("POST", publisher, route, update, null, assertion)).statusCode, 401);
  assert.equal((await request("POST", null, route, update, origin, assertion)).statusCode, 401);
  assert.equal((await request("GET", null, `${route}/content`, undefined, null, assertion)).statusCode, 401);
  assert.equal((await request("POST", null, route.replace("/example/", "/foreign/"), update, null, assertion)).statusCode, 401);
  assert.equal((await request("POST", null, route.replace("/preview/", "/production/"), update, null, assertion)).statusCode, 404);
  assert.equal((await request("POST", null, route, update, null, signRequest("POST", update, { origin: "https://elsewhere.example.test" }))).statusCode, 401);
  assert.equal((await request("POST", null, route, update, null, signRequest("POST", update, { seconds: 0 }))).statusCode, 401);
  for (const field of ["operationId", "expectedOperation", "digest"]) {
    const malformed = { ...update, [field]: [update[field]] };
    assert.equal((await request("POST", null, route, malformed, null, signRequest("POST", malformed))).statusCode, 400);
  }
  const wrongKey = generateKeyPairSync("ed25519").privateKey;
  const now = JSON.parse(Buffer.from(assertion.split(".")[1], "base64url").toString("utf8")).iat;
  const forged = signPreviewAgentRequest(wrongKey, { agent, origin, path: route, method: "POST", body: JSON.stringify(update), seconds: now });
  assert.equal((await request("POST", null, route, update, null, forged)).statusCode, 401);
  assert.equal(state().operations.length, 1);

  const published = await request("POST", null, route, update, null, assertion);
  assert.equal(published.statusCode, 200);
  assert.equal(JSON.parse(published.body).receipt.actorKind, "agent");
  assert.equal(JSON.parse(published.body).receipt.actor, agent);
  assert.equal((await request("POST", null, route, update, null, assertion)).statusCode, 200);
  assert.equal(state().operations.length, 2);

  const rollback = { action: "rollback", operationId: operationId(3), expectedOperation: operationId(2), digest: first.digest };
  assert.equal((await request("POST", null, route, rollback, null, signRequest("POST", rollback))).statusCode, 200);
  assert.equal(state().serving.digest, first.digest);
  assert.equal(state().operations.at(-1).actor, agent);
  revoke(publisher);
  assert.equal((await request("GET", null, route, undefined, null, signRequest("GET"))).statusCode, 404);
});

test("an agent grant expires independently of freshly generated assertions", async () => {
  const { request, signRequest, expire } = setup();
  expire();
  assert.equal((await request("GET", null, route, undefined, null, signRequest("GET"))).statusCode, 401);
});

test("Preview check reads the exact serving artifact and returns only scoped evidence", async () => {
  const { request, readCounts, blobs } = setup();
  const check = route + "/check";
  assert.equal((await request("GET", null, check)).statusCode, 401);
  assert.equal((await request("GET", publisher, check)).statusCode, 404);
  assert.equal((await request("POST", reviewer, check)).statusCode, 404);
  assert.equal(readCounts.state, 0);
  const empty = await request("GET", reviewer, check);
  assert.equal(empty.statusCode, 200);
  assert.equal(JSON.parse(empty.body).state, "no_release");
  assert.equal(readCounts.artifact, 0);
  assert.equal((await request("POST", publisher, route, publish(approved[0], 51, null))).statusCode, 200);
  const result = await request("GET", reviewer, check);
  assert.equal(result.statusCode, 200);
  assert.equal(result.headers["cache-control"], "no-store");
  assert.deepEqual(JSON.parse(result.body), {
    schema: "paige.cloud.service-observation.v1",
    service: "cloud.deployment",
    source: "private_preview_serving_artifact",
    scope: { organization, project: "example", application: "design", environment: "preview" },
    state: "verified",
    observedAt: "2026-12-01T06:00:00.000Z",
    evidence: { sha256: approved[0].digest, bytes: approved[0].bytes }
  });
  assert.equal(readCounts.artifact, 1);
  assert.doesNotMatch(result.body, /<html|Business room|version|operation|actor/i);
  blobs.set(approved[0].digest, Buffer.alloc(approved[0].bytes, 1));
  const bad = await request("GET", reviewer, check);
  assert.equal(bad.statusCode, 503);
  assert.deepEqual(JSON.parse(bad.body), { error: "preview_integrity_unverified" });
});

test("Preview check discards evidence after a deployment change or grant loss", async () => {
  const { request, onArtifactRead, revoke, state, signRequest } = setup();
  assert.equal((await request("POST", publisher, route, publish(approved[0], 52, null))).statusCode, 200);
  const check = route + "/check";
  const assertion = signRequest("GET", undefined, { path: check });
  assert.equal((await request("GET", null, check, undefined, null, assertion)).statusCode, 401);
  onArtifactRead(() => { state().serving = { ...state().serving, version: "another" }; });
  const changed = await request("GET", reviewer, check);
  assert.equal(changed.statusCode, 409);
  assert.deepEqual(JSON.parse(changed.body), { error: "preview_changed" });
  onArtifactRead(() => revoke(reviewer));
  const denied = await request("GET", reviewer, check);
  assert.equal(denied.statusCode, 404);
  assert.deepEqual(JSON.parse(denied.body), { error: "not_found" });
});

test("a durable preview unit is listed, shared, revoked and closed through the ordinary route", async () => {
  const f = setup();
  const unitRoute = `/api/cloud/v1/organizations/${organization}/projects/example/applications/design/environments/preview/private-preview-units`;
  const expiresAt = "2026-12-01T07:00:00Z";
  const unit = await f.units.open({ scope: { organization, project: "example", application: "design", environment: "preview" },
    repositoryId: "1474828190", pullNumber: 7, commit: "a".repeat(40),
    grants: [{ account: publisher, actions: ["metadata"], expiresAt }] });
  assert.ok(unit);
  const list = await f.request("GET", publisher, unitRoute);
  assert.equal(list.statusCode, 200);
  assert.equal(JSON.parse(list.body).units.length, 1);
  assert.equal((await f.request("GET", publisher, `${unitRoute}/${unit.id}`)).statusCode, 200);
  assert.equal((await f.request("GET", ungranted, `${unitRoute}/${unit.id}`)).statusCode, 404);
  const share = await f.request("POST", publisher, `${unitRoute}/${unit.id}`,
    { action: "share", account: reviewer, grantActions: ["metadata"], expiresAt });
  assert.equal(share.statusCode, 200);
  assert.deepEqual(JSON.parse(share.body).sharedWith, [publisher, reviewer].sort());
  const revoke = await f.request("POST", publisher, `${unitRoute}/${unit.id}`,
    { action: "revoke", account: reviewer });
  assert.deepEqual(JSON.parse(revoke.body).sharedWith, [publisher]);
  assert.equal((await f.request("POST", publisher, `${unitRoute}/${unit.id}`, { action: "close" })).statusCode, 200);
  assert.equal((await f.request("GET", publisher, `${unitRoute}/${unit.id}/content`)).statusCode, 404);
});

test("Preview management binds the current requester, operation, unit and recipient", async () => {
  const unitRoute = `/api/cloud/v1/organizations/${organization}/projects/example/applications/design/environments/preview/private-preview-units`;
  const expiresAt = "2026-12-01T07:00:00Z";
  const scope = { organization, project: "example", application: "design", environment: "preview" };
  const openUnit = async f => {
    const unit = await f.units.open({ scope, repositoryId: "1474828190", pullNumber: 7, commit: "a".repeat(40),
      grants: [{ account: publisher, actions: ["metadata"], expiresAt }] });
    assert.ok(unit);
    return unit;
  };

  const unmanaged = setup({ managementAuthority: false });
  const noAuthorityUnit = await openUnit(unmanaged);
  const before = await unmanaged.units.snapshot(noAuthorityUnit.id, scope);
  assert.equal((await unmanaged.request("POST", publisher, `${unitRoute}/${noAuthorityUnit.id}`,
    { action: "share", account: reviewer, grantActions: ["metadata"], expiresAt })).statusCode, 409);
  assert.equal((await unmanaged.request("POST", publisher, `${unitRoute}/${noAuthorityUnit.id}`,
    { action: "close" })).statusCode, 409);
  const unchanged = await unmanaged.units.snapshot(noAuthorityUnit.id, scope);
  assert.deepEqual(unchanged.grants, before.grants);
  assert.equal(unchanged.revokedAt, null);
  assert.equal(unchanged.revision, before.revision);

  const f = setup();
  const outsider = "00000000-0000-4000-8000-000000000006";
  const unit = await openUnit(f);
  assert.equal((await f.request("POST", publisher, `${unitRoute}/${unit.id}`,
    { action: "share", account: outsider, grantActions: ["metadata"], expiresAt })).statusCode, 409);
  assert.equal((await f.request("POST", publisher, `${unitRoute}/${unit.id}`,
    { action: "share", account: reviewer, grantActions: ["unknown"], expiresAt })).statusCode, 400);
  assert.equal((await f.request("POST", publisher, `${unitRoute}/${unit.id}`,
    { action: "share", account: reviewer, grantActions: ["metadata"], expiresAt, operationId: "not-a-uuid" })).statusCode, 400);
  assert.equal((await f.request("POST", publisher, `${unitRoute}/${unit.id}`,
    { action: "close", expectedOperation: operationId(1) })).statusCode, 400);
  assert.equal((await f.request("POST", ungranted, `${unitRoute}/${unit.id}`,
    { action: "share", account: reviewer, grantActions: ["metadata"], expiresAt })).statusCode, 409);
  assert.equal((await f.request("POST", publisher, `${unitRoute}/${reviewer}`,
    { action: "close" })).statusCode, 404);

  assert.equal((await f.request("POST", publisher, `${unitRoute}/${unit.id}`,
    { action: "share", account: reviewer, grantActions: ["metadata"], expiresAt })).statusCode, 200);
  // A fresh share needs the recipient's current scope; withdrawal denies it.
  f.revoke(reviewer);
  assert.equal((await f.request("POST", publisher, `${unitRoute}/${unit.id}`,
    { action: "share", account: reviewer, grantActions: ["metadata"], expiresAt })).statusCode, 409);
  // The owner can still revoke or close after the recipient lost membership.
  assert.equal((await f.request("POST", publisher, `${unitRoute}/${unit.id}`,
    { action: "revoke", account: reviewer })).statusCode, 200);
  assert.equal((await f.request("POST", publisher, `${unitRoute}/${unit.id}`,
    { action: "share", account: outsider, grantActions: ["metadata"], expiresAt })).statusCode, 409);
  assert.equal((await f.request("POST", publisher, `${unitRoute}/${unit.id}`, { action: "close" })).statusCode, 200);
  assert.equal((await f.request("POST", publisher, `${unitRoute}/${unit.id}`, { action: "close" })).statusCode, 409);
});
