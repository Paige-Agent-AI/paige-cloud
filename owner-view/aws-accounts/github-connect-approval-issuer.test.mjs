import assert from "node:assert/strict";
import test from "node:test";
import { createGitHubConnectApprovalIssuer } from "./github-connect-approval-issuer.mjs";

const id = suffix => `ed3b4000-0000-4000-8000-00000000000${suffix}`;
const actor = id(1);
const scope = { organization: id(2), project: "sample", application: "sample", environment: "preview" };
const commit = "b".repeat(40);
const initialTime = Date.parse("2026-12-10T23:00:00Z");

function fixture() {
  let now = initialTime;
  let active = true;
  let current = true;
  const published = [];
  const input = { actor, scope, operationId: id(3), repositoryId: "123", ref: "refs/heads/main",
    sessionBinding: "d".repeat(64), revalidate: async () => active };
  const snapshot = { actor, scope, repositoryId: "123", repository: "example/sample", installationId: "891",
    expectedBindingId: null, consentReceiptId: id(4), accountsMembershipRevision: id(5),
    accountsProjectGrantRevision: id(6), consentExpiresAt: now + 60_000 };
  const proof = { status: "authorized", repository: "Example/Sample", repositoryId: "123", installationId: "891",
    ref: input.ref, commit, providerValidUntil: new Date(now + 4_000).toISOString() };
  const issuer = createGitHubConnectApprovalIssuer({ reviewKey: "a".repeat(64),
    readCurrentSnapshot: async () => current ? snapshot : null, readRepositoryAccess: async () => proof,
    publishDecision: async decision => { published.push(decision); return true; }, clock: () => now });
  const confirm = (review, fields) => issuer.approve({
    ...input, reviewedCommit: commit, reviewToken: review.reviewToken, ...fields,
  });
  return { issuer, published, input, snapshot, proof, confirm,
    expire: () => { now = snapshot.consentExpiresAt; }, revoke: () => { current = false; },
    signOut: () => { active = false; } };
}

test("an explicit confirmation publishes an exact, stable approval, while review performs no write", async () => {
  const f = fixture();
  const review = await f.issuer.prepare(f.input);
  assert.equal(review.status, 200);
  assert.equal(review.commit, commit);
  assert.equal(review.expiresAt, new Date(f.snapshot.consentExpiresAt).toISOString());
  assert.equal(f.published.length, 0);
  const first = await f.confirm(review);
  assert.deepEqual(await f.confirm(review), first);
  assert.equal(first.status, 200);
  assert.deepEqual(f.published[0], f.published[1]);
  assert.deepEqual(f.published[0].claim, {
    ...scope, actor, operationId: f.input.operationId, repositoryId: "123", ref: "refs/heads/main", commit,
    repository: "example/sample", installationId: "891", expectedBindingId: null,
    consentReceiptId: id(4), accountsMembershipRevision: id(5), accountsProjectGrantRevision: id(6),
  });
  assert.match(f.published[0].evidenceSha256, /^[a-f0-9]{64}$/);
});

test("another session, actor, branch, operation or commit cannot use a review", async () => {
  const f = fixture();
  const review = await f.issuer.prepare(f.input);
  for (const fields of [{ actor: id(9) }, { sessionBinding: "e".repeat(64) }, { ref: "refs/heads/other" },
    { operationId: id(9) }, { reviewedCommit: "c".repeat(40) }, { reviewToken: review.reviewToken + "b" }]) {
    assert.equal((await f.confirm(review, fields)).status, 404);
  }
  assert.equal(f.published.length, 0);
});

test("consent, Accounts revision drift, sign-out and deadline each prevent publication", async () => {
  for (const invalidate of [f => f.revoke(), f => f.signOut(), f => f.expire(),
    f => { f.snapshot.accountsMembershipRevision = id(9); },
    f => { f.snapshot.expectedBindingId = id(9); }]) {
    const f = fixture();
    const review = await f.issuer.prepare(f.input);
    invalidate(f);
    assert.equal((await f.confirm(review)).status, 404);
    assert.equal(f.published.length, 0);
  }
});

test("a provider proof for a different repo or ref cannot produce a review", async () => {
  for (const change of [{ repositoryId: "999" }, { ref: "refs/heads/other" },
    { providerValidUntil: new Date(initialTime).toISOString() }]) {
    const f = fixture();
    Object.assign(f.proof, change);
    assert.equal((await f.issuer.prepare(f.input)).status, 503);
    assert.equal(f.published.length, 0);
  }
});
