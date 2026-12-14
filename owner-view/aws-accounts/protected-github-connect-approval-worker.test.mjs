import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createProtectedGitHubConnectApprovalWorker } from "./protected-github-connect-approval-worker.mjs";
import { createGitHubConnectApprovalIssuer } from "./github-connect-approval-issuer.mjs";

const id = value => `de315b00-0000-4000-8000-00000000000${value}`;
const scope = { organization: id(1), project: "sample", application: "sample", environment: "preview" };
const selection = { actor: id(2), scope, operationId: id(3), repositoryId: "441", ref: "refs/heads/main" };
const now = Date.parse("2026-12-11T02:20:00Z");
const commit = "b".repeat(40);
const app = { repository: "example/sample", installationId: "24" };

function fixture({ duringObserve, binding = false, loseResponse = false, rejectWrite = false } = {}) {
  let time = now;
  let recorded;
  let snapshot = { actor: selection.actor, scope, repositoryId: selection.repositoryId, ...app,
    consentReceiptId: id(4), expectedBindingId: null, accountsMembershipRevision: id(5),
    accountsProjectGrantRevision: id(6), consentExpiresAt: now + 60_000, internal: "withheld" };
  const calls = { provider: [], published: [], applied: [] };
  const host = createProtectedGitHubConnectApprovalWorker({ clock: () => time,
    readCurrentSnapshot: async () => snapshot,
    observeRef: async request => {
      calls.provider.push(request);
      duringObserve?.({ snapshot, unset: () => { snapshot = null; }, at: value => { time = value; } });
      return { ...request, status: "authorized", commit, providerValidUntil: new Date(now + 4_000).toISOString(),
        internal: "withheld" };
    },
    async publishDecision(decision) { calls.published.push(decision); return true; },
    ...(binding && {
      async readBinding(approval) {
        return approval.evidenceSha256 === recorded?.evidence &&
          approval.approvalId === recorded.approvalId && approval.claim.commit === recorded.commit
          ? recorded.connection : null;
      },
      async applyBinding(approval, validUntil) {
        calls.applied.push([approval, validUntil]);
        if (rejectWrite) return null;
        const { operationId, repositoryId, ref, commit: reviewed } = approval.claim;
        recorded = { approvalId: approval.approvalId, evidence: approval.evidenceSha256, commit: reviewed,
          connection: { operationId, repositoryId, ref } };
        if (loseResponse) throw new Error("response lost after commit");
        return recorded.connection;
      },
    }),
  });
  const envelope = (operation, request) => ({
    contract: "paige.cloud.github-connect-approval.invoke.v1", operation, request,
    requestDigest: createHash("sha256").update(JSON.stringify([operation, request])).digest("hex"),
  });
  const rpc = async (operation, request) => (await host(envelope(operation, request))).result;
  return { host, envelope, rpc, calls, unset: () => { snapshot = null; }, at: value => { time = value; } };
}

function decision() {
  const { scope: scopeClaim, ...selected } = selection;
  return { approvalId: id(7), claim: { ...scopeClaim, ...selected, ...app, commit, consentReceiptId: id(4),
    expectedBindingId: null, accountsMembershipRevision: id(5), accountsProjectGrantRevision: id(6) },
  evidenceSha256: "c".repeat(64), expiresAt: new Date(now + 60_000).toISOString() };
}

test("only current owner consent can enter the exact provider ref read", async () => {
  const f = fixture();
  for (const changes of [{ actor: id(8) }, { scope: { ...scope, organization: id(8) } },
    { repository: "foreign/repo" }, { repositoryId: "449" }, { installationId: "29" }]) {
    assert.deepEqual(await f.rpc("observe-review-ref", { ...selection, ...app, ...changes }), { status: "ineligible" });
  }
  assert.equal(f.calls.provider.length, 0);
  const proof = await f.rpc("observe-review-ref", { ...selection, ...app });
  assert.equal(proof.commit, commit);
  assert.equal(Object.hasOwn(proof, "internal"), false);
  assert.deepEqual(f.calls.provider, [{ ...app, repositoryId: selection.repositoryId, ref: selection.ref }]);
});

test("envelopes refuse mismatched digests, generic operations and unapproved extra inputs", async () => {
  const f = fixture();
  const bad = f.envelope("read-review-snapshot", selection);
  await assert.rejects(f.host({ ...bad, requestDigest: "d".repeat(64) }), /digest mismatch/);
  await assert.rejects(f.rpc("generic-sql", selection), /Invalid protected/);
  await assert.rejects(f.rpc("read-review-snapshot", { ...selection, credential: "fixture" }), /Invalid protected/);
  assert.equal(f.calls.provider.length, 0);
  assert.equal(f.calls.published.length, 0);
});

test("the production worker rejects other environments before any provider or database call", async () => {
  const never = () => assert.fail("A request for another environment reached a protected port");
  const worker = createProtectedGitHubConnectApprovalWorker({ environment: "production",
    clock: () => now, readCurrentSnapshot: async selected => {
      assert.equal(selected.scope.environment, "production");
      return null;
    }, observeRef: never, publishDecision: never, readBinding: never, applyBinding: never });
  const { envelope } = fixture();
  assert.equal((await worker(envelope("read-review-snapshot", { ...selection, scope: { ...scope, environment: "production" } }))).result, null);
  for (const environment of ["preview", "staging"]) {
    const foreign = { ...selection, scope: { ...scope, environment } };
    const approval = decision();
    approval.claim.environment = environment;
    for (const [operation, request] of [["read-review-snapshot", foreign], ["observe-review-ref", { ...foreign, ...app }],
      ["publish-reviewed-decision", approval], ["connect-reviewed-decision", approval]]) {
      await assert.rejects(worker(envelope(operation, request)), /Invalid protected Connect approval operation/);
    }
  }
});

test("withdrawal, consent rotation or expiry during the provider read withholds the ref", async () => {
  for (const change of [({ unset }) => unset(),
    ({ snapshot }) => { snapshot.accountsMembershipRevision = id(9); },
    ({ at, snapshot }) => at(snapshot.consentExpiresAt)]) {
    const f = fixture({ duringObserve: change });
    assert.deepEqual(await f.rpc("observe-review-ref", { ...selection, ...app }), { status: "ineligible" });
    assert.equal(f.calls.provider.length, 1);
  }
});

test("an expired provider proof is withheld even with current Accounts consent", async () => {
  const f = fixture({ duringObserve: ({ at }) => at(now + 4_000) });
  assert.deepEqual(await f.rpc("observe-review-ref", { ...selection, ...app }), { status: "unavailable" });
  assert.equal(f.calls.provider.length, 1);
});

test("original session issuer publishes only after explicit approval and a current snapshot", async () => {
  const f = fixture();
  const issuer = createGitHubConnectApprovalIssuer({ reviewKey: "a".repeat(64), clock: () => now,
    readCurrentSnapshot: request => f.rpc("read-review-snapshot", request),
    readRepositoryAccess: request => f.rpc("observe-review-ref", request),
    publishDecision: request => f.rpc("publish-reviewed-decision", request),
  });
  const input = { ...selection, sessionBinding: "c".repeat(64), revalidate: async () => true };
  const review = await issuer.prepare(input);
  assert.equal(review.status, 200);
  assert.equal(f.calls.published.length, 0);
  const confirmation = { ...input, reviewToken: review.reviewToken, reviewedCommit: commit };
  assert.equal((await issuer.approve(confirmation)).status, 200);
  assert.equal(f.calls.published.length, 1);
  assert.equal(f.calls.published[0].claim.commit, commit);
  f.unset();
  assert.equal((await issuer.approve(confirmation)).status, 404);
  assert.equal(f.calls.published.length, 1);
});

test("connects only the exact approved revision and reopens the original receipt after lost acknowledgement", async () => {
  const f = fixture({ binding: true, loseResponse: true });
  const approval = decision();
  await assert.rejects(f.rpc("connect-reviewed-decision", approval), /response lost after commit/);
  assert.equal(f.calls.provider.length, 1);
  assert.equal(f.calls.applied.length, 1);
  assert.equal(f.calls.applied[0][0], approval);
  f.at(now + 61_000);
  f.unset();
  const { operationId, repositoryId, ref } = selection;
  assert.deepEqual(await f.rpc("connect-reviewed-decision", approval),
    { status: "connected", connection: { operationId, repositoryId, ref } });
  for (const drift of [{ approvalId: id(8) }, { evidenceSha256: "d".repeat(64) },
    { claim: { ...approval.claim, commit: "e".repeat(40) } }]) {
    assert.deepEqual(await f.rpc("connect-reviewed-decision", { ...approval, ...drift }), { status: "ineligible" });
  }
  assert.equal(f.calls.applied.length, 1);
  assert.equal(f.calls.provider.length, 1);
});

test("withholds stale ownership, commit drift and provider expiry before the writer", async () => {
  for (const [options, mutate, expected, providerReads] of [
    [{}, a => { a.claim.accountsMembershipRevision = id(9); }, "ineligible", 0],
    [{}, a => { a.claim.commit = "f".repeat(40); }, "changed", 1],
    [{ duringObserve: ({ at }) => at(now + 4_000) }, () => {}, "unavailable", 1],
  ]) {
    const f = fixture({ binding: true, ...options });
    const approval = decision();
    mutate(approval);
    assert.deepEqual(await f.rpc("connect-reviewed-decision", approval), { status: expected });
    assert.equal(f.calls.provider.length, providerReads);
    assert.equal(f.calls.applied.length, 0);
  }
});

test("a refused native effect cannot project a connected result", async () => {
  const f = fixture({ binding: true, rejectWrite: true });
  assert.deepEqual(await f.rpc("connect-reviewed-decision", decision()), { status: "unavailable" });
  assert.equal(f.calls.applied.length, 1);
  assert.equal(f.calls.published.length, 0);
});
