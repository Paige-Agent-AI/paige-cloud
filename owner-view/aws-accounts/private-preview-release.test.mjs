import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createAccountHandler } from "./handler.mjs";
import { createPrivatePreviewRelease, parsePrivatePreviewGrants } from "./private-preview-release.mjs";

const organization = "00000000-0000-4000-8000-000000000001";
const publisher = "00000000-0000-4000-8000-000000000002";
const reviewer = "00000000-0000-4000-8000-000000000003";
const ungranted = "00000000-0000-4000-8000-000000000004";
const origin = "https://cloud.example.test";
const edgeKey = "private-edge-key-for-account-fixture";
const route = `/api/cloud/v1/organizations/${organization}/projects/example/applications/design/environments/preview/private-preview`;
const operationId = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const approved = ["Business room", "Files home"].map(title => {
  const body = Buffer.from(`<!doctype html><title>${title}</title><main>${title}</main>`);
  return { body, digest: createHash("sha256").update(body).digest("hex"), bytes: body.length };
});

function setup() {
  const blobs = new Map();
  const active = new Set([publisher, reviewer, ungranted]);
  let tag = 0;
  let state;
  let now = new Date("2026-12-01T06:00:00Z");
  const expiresAt = "2026-12-01T07:00:00Z";
  const grants = parsePrivatePreviewGrants(`${organization}/example/design/preview`, JSON.stringify([
    { account: publisher, expiresAt, actions: ["metadata", "publish", "rollback"],
      reviewedArtifacts: approved.map(({ digest, bytes }) => ({ digest, bytes })) },
    { account: reviewer, expiresAt, actions: ["content"] }
  ]));
  const storage = {
    async readState() { return state ? { state, tag } : null; },
    async putArtifact(scope, digest, content) {
      if (!blobs.has(digest)) blobs.set(digest, content);
      return digest;
    },
    async readArtifact(scope, digest) { return blobs.get(digest); },
    async compareAndSetState(scope, expected, next) {
      if (expected !== (state ? tag : undefined)) return false;
      state = next;
      tag++;
      return true;
    }
  };
  const handler = createAccountHandler({ origin, edgeKey, enrollmentMode: "members",
    privatePreviewRelease: createPrivatePreviewRelease({ grants, store: storage, clock: () => now }),
    identity: { async verify(token) { return { email: "user@example.test", account: token.split(".")[1] }; } },
    records: {
      async reserveAccountEmail() { return true; },
      async findIdentity(user) { return user.account; },
      async registryApplications(account) {
        return active.has(account) ? [{ id: "design", environments: ["preview"],
          privatePreview: { blueprint: "hosted-private-preview-v1", environment: "preview" } }] : null;
      }
    }
  });
  async function request(method, account, path = route, body, callerOrigin = origin) {
    return handler({ rawPath: path, requestContext: { http: { method } },
      headers: { "x-paige-cloud-edge": edgeKey, "content-type": "application/json", origin: callerOrigin },
      cookies: account ? [`__Host-paige_cloud_session=session.${account}.test`] : [],
      body: body && JSON.stringify(body) });
  }
  return { request, blobs, state: () => state, revoke: account => active.delete(account), expire: () => { now = new Date(expiresAt); } };
}

function publish(release, id, expectedOperation) {
  return { action: "publish", operationId: operationId(id), expectedOperation, digest: release.digest,
    html: release.body.toString("base64") };
}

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
