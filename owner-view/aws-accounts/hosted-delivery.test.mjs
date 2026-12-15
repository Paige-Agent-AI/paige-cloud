import assert from "node:assert/strict";
import { test } from "node:test";
import { createHostedDelivery } from "./hosted-delivery.mjs";

const scope = { organization: "10000000-0000-4000-8000-000000000001", project: "ask-paige", application: "ask-paige", environment: "preview" };
const secondScope = { organization: "20000000-0000-4000-8000-000000000002", project: "other", application: "web", environment: "qa" };
const repo = "1474828190";
const other = "9001";
const branch = "refs/heads/main";
const one = "30000000-0000-4000-8000-000000000003";
const two = "40000000-0000-4000-8000-000000000004";
const three = "50000000-0000-4000-8000-000000000005";

function intent(operationId, expectedOperation = null, repositoryId = repo, revision = "a".repeat(40)) {
  return { operationId, expectedOperation, repositoryId, ref: branch, revision, manifestDigest: revision[0].repeat(64) };
}

function fakeOriginal() {
  const grants = {
    ci: { scope, actorId: "ask-ci", kind: "ci", authorityRef: "approved-ci", repositoryId: repo, ref: branch },
    admin: { scope, actorId: "admin", kind: "account", authorityRef: "approved-admin" },
    secondCi: { scope: secondScope, actorId: "second-ci", kind: "ci", authorityRef: "second-approved", repositoryId: other, ref: branch },
    secondAdmin: { scope: secondScope, actorId: "second-admin", kind: "account", authorityRef: "second-owner" },
  };
  const current = new Map();
  const history = new Map();
  const observations = { reads: 0, writes: 0, revokeAfterRead: false };
  const delivery = createHostedDelivery({
    async authorize({ credential }) {
      const grant = grants[credential];
      return grant && { ...grant, releaseClass: "private-preview" };
    },
    async readVerifiedBuild(actor, build) {
      observations.reads += 1;
      if (observations.revokeAfterRead) delete grants.ci;
      return { ...build, scope: actor.scope, verifiedBuildRef: "fixture-build" };
    },
    async readVerifiedHistoricalRelease(actor, operationId) {
      return history.get(operationId);
    },
    async readServing(actor) {
      return { scope: actor.scope, serving: current.get(actor.scope.organization) ?? null };
    },
    async commitCurrentRelease(op) {
      if (!Object.values(grants).some(grant => grant.authorityRef === op.authorityRef && grant.actorId === op.actorId)) return { status: 404 };
      const prior = history.get(op.operationId);
      if (prior) return JSON.stringify(prior) === JSON.stringify(op) ? { status: 200, replay: true } : { status: 409 };
      const active = current.get(op.scope.organization)?.operationId ?? null;
      if (active !== op.expectedOperation) return { status: 409 };
      history.set(op.operationId, op);
      current.set(op.scope.organization, op);
      observations.writes += 1;
      return { status: 200, operationId: op.operationId };
    },
  });
  return { delivery, observations };
}

test("two revisions and an ordinary rollback use one scoped grant, with exact retry", async () => {
  const { delivery, observations } = fakeOriginal();
  assert.deepEqual(await delivery.deploy(scope, "ci", intent(one)), { status: 200, operationId: one });
  const revision = intent(two, one, repo, "b".repeat(40));
  assert.equal((await delivery.deploy(scope, "ci", revision)).status, 200);
  assert.deepEqual(await delivery.deploy(scope, "ci", revision), { status: 200, replay: true });
  assert.equal((await delivery.status(scope, "admin")).serving.revision, "b".repeat(40));
  const rollback = { operationId: three, expectedOperation: two, targetOperationId: one };
  assert.equal((await delivery.rollback(scope, "ci", rollback)).status, 404);
  assert.equal((await delivery.rollback(scope, "admin", rollback)).status, 200);
  assert.equal((await delivery.status(scope, "admin")).serving.revision, "a".repeat(40));
  assert.equal(observations.writes, 3);
});

test("same integration handles a second scope and denies wrong tenant or ref before artifact reads", async () => {
  const { delivery, observations } = fakeOriginal();
  assert.equal((await delivery.deploy(secondScope, "ci", intent(one))).status, 404);
  assert.equal((await delivery.deploy(scope, "ci", { ...intent(one), ref: "refs/heads/other" })).status, 404);
  assert.equal(observations.reads, 0);
  assert.equal((await delivery.deploy(scope, "ci", intent(one))).status, 200);
  assert.equal((await delivery.deploy(secondScope, "secondCi", intent(two, null, other))).status, 200);
  assert.equal((await delivery.rollback(secondScope, "secondAdmin", { operationId: three, expectedOperation: two, targetOperationId: one })).status, 404);
  assert.equal((await delivery.status(secondScope, "admin")).status, 404);
  assert.equal((await delivery.status(secondScope, "secondAdmin")).serving.operationId, two);
});

test("withdrawal at the original commit port leaves no serving effect", async () => {
  const { delivery, observations } = fakeOriginal();
  observations.revokeAfterRead = true;
  assert.equal((await delivery.deploy(scope, "ci", intent(one))).status, 404);
  assert.equal(observations.writes, 0);
  assert.deepEqual(await delivery.status(scope, "admin"), { status: 200, serving: null });
});
