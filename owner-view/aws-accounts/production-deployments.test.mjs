import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { createProductionDeployments } from "./production-deployments.mjs";
import { createProductionDeploymentClient, createProductionDeploymentWorker } from "./production-deployment-worker.mjs";
import { createProductionWorkRecords } from "./production-work-records.mjs";

const t0 = Date.parse("2026-12-12T23:50:00.000Z");
const commit = "a".repeat(40);
const otherCommit = "b".repeat(40);
const scope = Object.freeze({ organization: "8457852b-6373-4470-be56-93503c30103f",
  project: "team", application: "app", environment: "production" });
const actor = "03d675b3-04a0-4b84-8689-40d46915d6e7";
const reviewId = "0c8e2ad5-955c-42b4-8958-7bc3ca85780d";
const operationId = "0d5679b8-50ab-44c6-9994-19ee64d03410";
const workId = "7bcea046-4505-4ed0-95a8-73e5a7de51d5";

test("ordinary rollback retries the same protected Work after an uncertain handoff", async () => {
  const expectedReleaseId = "31503746-57d2-4859-9c65-2218a4fdf3b8";
  const targetReleaseId = "c447fc8c-0c1c-4cd1-955f-d27be18b225b";
  const rollback = { expectedReleaseId, targetReleaseId, commit: otherCommit };
  const release = { ref: "refs/heads/main", mode: "automatic", paused: false,
    live: { releaseId: expectedReleaseId, workId: null, commit, hostname: "site.example.com" }, candidate: null, rollback };
  const request = { actor, scope, operationId, expectedReleaseId, targetReleaseId };
  let permitted = true;
  let registered = 0;
  const wakes = [];
  const revalidate = async () => permitted;
  const unused = async () => assert.fail("Rollback must use its original Work entry");
  const ports = { readWork: unused, readReview: unused, readCurrentRepository: unused, registerWork: unused,
    async readLifecycle() { return { status: "found", actor, scope, deployment: release }; },
    async registerRollback(selected) {
      assert.deepEqual(selected, request);
      return { status: ++registered === 1 ? "accepted" : "duplicate", operationId, workId, expectedReleaseId, targetReleaseId };
    },
  };
  const dormant = createProductionDeployments(ports);
  assert.equal((await dormant.lifecycle({ actor, scope, revalidate })).deployment.rollback, null);
  assert.deepEqual(await dormant.rollback({ ...request, revalidate }), { status: 503 });
  assert.equal(registered, 0);

  const deployments = createProductionDeployments({ ...ports,
    async wakeProductionWork(pointer) {
      wakes.push(pointer);
      if (wakes.length === 1) throw new Error("Handoff unconfirmed");
      if (wakes.length === 3) permitted = false;
      return true;
    },
  });
  assert.deepEqual((await deployments.lifecycle({ actor, scope, revalidate })).deployment.rollback, rollback);
  assert.deepEqual(await deployments.rollback({ ...request, revalidate }), { status: 503 });
  assert.deepEqual(await deployments.rollback({ ...request, revalidate }), { status: 200, operationId, workId });
  assert.deepEqual(await deployments.rollback({ ...request, revalidate }), { status: 404 });
  assert.deepEqual(await deployments.rollback({ ...request, revalidate }), { status: 404 });
  assert.deepEqual(wakes, Array.from({ length: 3 }, () => ({ scope, operationId, workId })));
});

test("production review discovery queries only its fixed read and rejects a substituted native scope", async () => {
  const reviews = [{ reviewId, repository: "Team/App", ref: "refs/heads/main", commit }];
  const { environment, ...target } = scope;
  const native = { actor, ...target, reviews };
  const counts = { queries: 0, bindings: 0 };
  const records = createProductionWorkRecords({
    readBinding() { counts.bindings++; },
    async queryWork(sql, params) {
      assert.match(sql, /^SELECT CAST\(cloud_accounts\.read_github_production_deployable_reviews_v1\(/);
      assert.deepEqual(params, { actor, ...target });
      counts.queries++;
      return native;
    },
  });
  assert.deepEqual(await records.readDeployableReviews({ actor, scope }), { status: "found", actor, scope, reviews });
  native.organization = reviewId;
  assert.deepEqual(await records.readDeployableReviews({ actor, scope }), { status: "unknown" });
  assert.deepEqual(await records.readDeployableReviews({ actor, scope: { ...scope, environment: "preview" } }), { status: "denied" });
  assert.deepEqual(counts, { queries: 2, bindings: 0 });
});

function fixture() {
  const calls = [];
  let now = t0;
  const deadline = ms => new Date(t0 + ms).toISOString();
  const selection = { actor, scope, reviewId };
  const review = { ...selection, status: "current", operationId, bindingId: "47747125-29aa-4dcb-b993-c608e4434b27",
    installationId: "123", repositoryId: "456", repository: "Team/App", ref: "refs/heads/main", commit,
    reviewEvidenceSha256: "c".repeat(64), ciEvidenceSha256: "d".repeat(64), validUntil: deadline(10_000) };
  const provider = { status: "authorized", installationId: review.installationId, repositoryId: review.repositoryId,
    repository: review.repository, ref: review.ref, commit, providerValidUntil: deadline(5_000) };
  const work = { ...selection, operationId, workId, commit, state: "queued", internal: "never forward" };
  const state = { allowed: true, existing: { status: "absent" }, review, provider, work };
  const adapter = () => createProductionDeployments({
    clock: () => now,
    async readWork(request) {
      assert.deepEqual(request, selection);
      calls.push("read");
      if (state.revokeOnWorkRead) state.allowed = false;
      return state.existing;
    },
    async readReview(request) {
      assert.deepEqual(request, selection);
      calls.push("review");
      if (state.revokeOnReview) state.allowed = false;
      return state.review;
    },
    async readCurrentRepository(request) {
      assert.deepEqual(request, { installationId: review.installationId, repositoryId: review.repositoryId,
        repository: review.repository, ref: review.ref });
      calls.push("github");
      if (state.expireProvider) now = t0 + 5_000;
      if (state.revoke) state.allowed = false;
      return state.provider;
    },
    async registerWork(request) {
      assert.deepEqual(request, { ...selection, operationId, bindingId: review.bindingId, commit,
        installationId: review.installationId, repositoryId: review.repositoryId, repository: review.repository,
        ref: review.ref, reviewEvidenceSha256: review.reviewEvidenceSha256, ciEvidenceSha256: review.ciEvidenceSha256,
        validUntil: deadline(5_000) });
      calls.push("register");
      if (state.commitOnRegister !== false) state.existing = { status: "found", work: state.work };
      if (state.revokeOnRegister) state.allowed = false;
      if (state.loseAcknowledgement) throw new Error("transport failed");
      return { status: "accepted", work: state.work };
    },
  });
  const request = { ...selection, commit, revalidate: async () => state.allowed };
  return { adapter, calls, state, request, expire: () => { now = t0 + 10_000; } };
}

test("starts the exact reviewed build and reads the same Work after review expiry", async () => {
  const f = fixture();
  const accepted = await f.adapter().start(f.request);
  assert.deepEqual(accepted, { status: 202, deployment: { reviewId, operationId, workId, commit, state: "queued" } });
  assert.deepEqual(f.calls, ["read", "review", "github", "register"]);
  f.expire();
  f.state.work.state = "built";
  assert.deepEqual(await f.adapter().read(f.request), { status: 200, deployment: { ...accepted.deployment, state: "built" } });
  assert.equal((await f.adapter().start(f.request)).status, 200);
  assert.equal((await f.adapter().start({ ...f.request, commit: otherCommit })).status, 409);
  assert.deepEqual(f.calls.slice(4), ["read", "read", "read"]);
});

test("recovers a lost acknowledgement and fences unknown or corrupt Work", async () => {
  const f = fixture();
  f.state.loseAcknowledgement = true;
  assert.equal((await f.adapter().start(f.request)).status, 503);
  assert.equal((await f.adapter().start(f.request)).deployment.workId, workId);
  f.state.existing = { status: "unknown" };
  assert.equal((await f.adapter().start(f.request)).status, 503);
  f.state.existing = { status: "found", work: { ...f.state.work, scope: { ...scope, project: "another" } } };
  assert.equal((await f.adapter().read(f.request)).status, 503);
  assert.equal((await f.adapter().start(f.request)).status, 503);
  assert.equal(f.calls.filter(call => call === "register").length, 1);
});

test("rejects a changed head, substituted repository, expired source, or revoked requester before admission", async () => {
  const cases = [
    [state => { state.provider.commit = otherCommit; }, 409],
    [state => { state.provider.repositoryId = "987"; }, 503],
    [state => { state.provider.providerValidUntil = 2027; }, 503],
    [state => { state.expireProvider = true; }, 503],
    [state => { state.revoke = true; }, 404],
    [state => { state.revokeOnReview = true; }, 404],
    [state => { delete state.review.ciEvidenceSha256; }, 503],
    [state => { state.review.actor = "someone-else"; }, 503],
  ];
  for (const [change, status] of cases) {
    const f = fixture();
    change(f.state);
    assert.equal((await f.adapter().start(f.request)).status, status);
    assert.ok(!f.calls.includes("register"));
  }
});

test("never accepts a substituted operation receipt", async () => {
  const f = fixture();
  f.state.work.operationId = f.state.review.bindingId;
  assert.equal((await f.adapter().start(f.request)).status, 503);
  assert.deepEqual(f.calls, ["read", "review", "github", "register"]);
});

test("withholds protected Work receipts when access changes during read or registration", async () => {
  const f = fixture();
  f.state.revokeOnRegister = true;
  assert.deepEqual(await f.adapter().start(f.request), { status: 404 });
  assert.equal(f.state.existing.work.workId, workId);

  f.state.allowed = true;
  f.state.revokeOnWorkRead = true;
  assert.deepEqual(await f.adapter().read(f.request), { status: 404 });
  f.state.allowed = true;
  assert.deepEqual(await f.adapter().start(f.request), { status: 404 });

  f.state.allowed = true;
  f.state.revokeOnWorkRead = false;
  assert.equal((await f.adapter().read(f.request)).deployment.workId, workId);
  assert.equal(f.calls.filter(call => call === "register").length, 1);
});

test("the private worker rejects unbound requests before opening any source or Work port", async () => {
  const accountId = "123456789012";
  const functionArn = `arn:aws:lambda:us-east-2:${accountId}:function:production-deployments:2`;
  const forbidden = () => assert.fail("unexpected effect");
  const worker = createProductionDeploymentWorker({ requireCurrentAccess: async () => ({ allowed: false }),
    readReview: forbidden, readCurrentRepository: forbidden, readWork: forbidden, registerWork: forbidden });
  const request = { actor, scope, reviewId, commit };
  const requestDigest = createHash("sha256").update(JSON.stringify(["start", request])).digest("hex");
  const event = { contract: "paige.cloud.production-deployments.invoke.v1", action: "start", request, requestDigest };
  assert.deepEqual((await worker(event)).result, { status: 404 });
  await assert.rejects(worker({ ...event, request: { ...request, actor: workId } }), /Invalid production deployment request/);
  await assert.rejects(worker({ ...event, request: { ...request, scope: { ...scope, environment: "preview" } } }),
    /Invalid production deployment request/);
  assert.throws(() => createProductionDeploymentClient({ functionArn: functionArn.replace(/:2$/, ":live"),
    accountId, invoke: forbidden }), /Exact numeric/);
  assert.throws(() => createProductionDeploymentClient({ functionArn, accountId: "121212121212", invoke: forbidden }), /Exact numeric/);
});
