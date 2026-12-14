import assert from "node:assert/strict";
import test from "node:test";
import { createGitHubProductionReviewReceiver } from "./github-production-review-receiver.mjs";

const accountId = "111122223333";
const apiId = "abc1234def";
const stage = "$default";
const path = "/v1/github-production-review";
const routeKey = `POST ${path}`;
const functionArn = `arn:aws:lambda:us-east-2:${accountId}:function:paige-cloud-production-github-review:3`;
const context = { invokedFunctionArn: functionArn, functionVersion: "3" };
const reviewId = "00000000-0000-4000-8000-000000000032";
const authorActor = "00000000-0000-4000-8000-000000000033";
const reviewers = {
  coder: { roleName: "review-coder", roleId: `AROA${"A".repeat(17)}`, actor: "00000000-0000-4000-8000-000000000034" },
  ria: { roleName: "review-ria", roleId: `AROA${"B".repeat(17)}`, actor: "00000000-0000-4000-8000-000000000035" },
};
const claim = { reviewId, repositoryId: "63", pullNumber: "19", head: "a".repeat(40), tree: "b".repeat(40),
  decision: "approve" };
const scope = { organization: "00000000-0000-4000-8000-000000000036", project: "shop", application: "website",
  environment: "production" };

function eventFor(seat, body = claim) {
  const iam = { accountId, userId: `${seat.roleId}:review-fixture`,
    userArn: `arn:aws:sts::${accountId}:assumed-role/${seat.roleName}/review-fixture` };
  return { version: "2.0", routeKey, rawPath: path, rawQueryString: "", body: JSON.stringify(body),
    requestContext: { apiId, stage, routeKey, http: { method: "POST", path }, accountId, authorizer: { iam } } };
}

function fixture() {
  const reads = [];
  const writes = [];
  const target = { ...claim, scope, authorActor, state: "open",
    bindingId: "00000000-0000-4000-8000-000000000037", ref: "refs/heads/main" };
  const grants = Object.fromEntries(Object.entries(reviewers).map(([kind, seat], index) => [kind, {
    status: "current", id: `00000000-0000-4000-8000-00000000004${index}`, reviewId, scope,
    reviewerClass: kind, reviewerActor: seat.actor, reviewerRoleId: seat.roleId, validUntil: "2026-12-14T03:00:01Z",
  }]));
  delete target.decision;
  const configuration = { accountId, apiId, stage, functionArn, reviewers,
    clock: () => Date.parse("2026-12-14T03:00:00Z"),
    async readOriginalTarget(key, subject) { reads.push({ key, subject }); return { ...target, reviewerGrant: grants[subject.reviewerClass] }; },
    async recordOriginalDecision(decision) { writes.push(decision); return "recorded"; },
  };
  return { target, grants, reads, writes, configuration, receive: createGitHubProductionReviewReceiver(configuration) };
}

test("the original writer receives independent coder and RIA decisions from their own roles only", async () => {
  const f = fixture();
  assert.equal((await f.receive(eventFor(reviewers.coder), context)).statusCode, 204);
  assert.equal((await f.receive(eventFor(reviewers.ria), context)).statusCode, 204);
  assert.deepEqual(f.writes.map(x => [x.reviewerClass, x.reviewerActor, x.reviewerRoleId]),
    [["coder", reviewers.coder.actor, reviewers.coder.roleId], ["ria", reviewers.ria.actor, reviewers.ria.roleId]]);
  assert.equal(f.writes[0].head, claim.head);
  assert.equal(f.writes[0].bindingId, f.target.bindingId);
  assert.equal(f.writes[0].reviewerGrantId, f.grants.coder.id);
  assert.equal(f.writes[0].authorActor, authorActor);
  assert.equal(f.writes[0].observedAt, "2026-12-14T03:00:00.000Z");
  assert.equal((await f.receive(eventFor(reviewers.coder, { ...claim, reviewerClass: "ria" }), context)).statusCode, 400);
  assert.equal(f.writes.length, 2);
});

test("an IAM reviewer identity still needs its own current grant for the exact application and review", async () => {
  const f = fixture();
  const original = f.grants.coder;
  for (const deviation of [{ scope: { ...scope, application: "foreign" } }, { reviewerRoleId: reviewers.ria.roleId },
    { reviewId: authorActor }, { status: "withdrawn" }, { validUntil: "2026-12-14T03:00:00Z" }]) {
    f.grants.coder = { ...original, ...deviation };
    assert.equal((await f.receive(eventFor(reviewers.coder), context)).statusCode, 403);
  }
  assert.equal(f.writes.length, 0);
  f.grants.coder = original;
  assert.equal((await f.receive(eventFor(reviewers.coder), context)).statusCode, 204);
});

test("substitution of session, role, route, or Lambda version stops before Trust is queried", async () => {
  const f = fixture();
  const changedRoleId = eventFor({ ...reviewers.coder, roleId: reviewers.ria.roleId });
  assert.equal((await f.receive(changedRoleId, context)).statusCode, 403);
  const changedRoute = eventFor(reviewers.coder);
  changedRoute.requestContext.stage = "test";
  assert.equal((await f.receive(changedRoute, context)).statusCode, 404);
  assert.equal((await f.receive({ ...eventFor(reviewers.coder), routeKey: `$default` }, context)).statusCode, 404);
  assert.equal((await f.receive({ ...eventFor(reviewers.coder), rawQueryString: "route=other" }, context)).statusCode, 404);
  const forged = eventFor(reviewers.coder);
  const claimedIam = forged.requestContext.authorizer.iam;
  forged.requestContext.authorizer = { jwt: { claims: claimedIam } };
  forged.headers = { "x-reviewer-role": claimedIam.userArn };
  assert.equal((await f.receive(forged, context)).statusCode, 403);
  assert.equal((await f.receive(eventFor(reviewers.coder), { ...context, functionVersion: "4" })).statusCode, 404);
  assert.equal(f.reads.length, 0);
});

test("the original author and stale revisions are refused, and approval cannot be backdated after merge", async () => {
  const f = fixture();
  f.target.authorActor = reviewers.ria.actor;
  assert.equal((await f.receive(eventFor(reviewers.coder), context)).statusCode, 409);
  f.target.authorActor = authorActor;
  f.target.head = "c".repeat(40);
  assert.equal((await f.receive(eventFor(reviewers.ria), context)).statusCode, 409);
  f.target.head = claim.head;
  f.target.state = "merged";
  assert.equal((await f.receive(eventFor(reviewers.ria), context)).statusCode, 409);
  assert.equal((await f.receive(eventFor(reviewers.ria, { ...claim, decision: "withdraw" }), context)).statusCode, 204);
  assert.deepEqual(f.writes.map(x => [x.reviewerClass, x.decision]), [["ria", "withdraw"]]);
});

test("configuration rejects a shared role identity or a shared reviewer actor", () => {
  const f = fixture();
  for (const field of ["roleId", "roleName", "actor"]) {
    const invalid = { coder: reviewers.coder, ria: { ...reviewers.ria, [field]: reviewers.coder[field] } };
    assert.throws(() => createGitHubProductionReviewReceiver({ ...f.configuration, reviewers: invalid }), /distinct authorized/);
  }
});

test("production review checks the open enrolled GitHub head and tree before Trust records a vote", async () => {
  const f = fixture();
  const endpoints = [];
  const root = "https://api.github.com/repos/Company/website";
  let pull = { number: 19, state: "open", merged: false, merged_at: null, draft: false,
    user: { id: 71 }, base: { ref: "main", repo: { id: 63, full_name: "Company/website" } }, head: { sha: claim.head } };
  let gitTree = claim.tree;
  const receive = createGitHubProductionReviewReceiver({ ...f.configuration, readOriginalTarget: undefined,
    async readEnrolledTarget(key, subject) {
      assert.deepEqual(key, { reviewId, repositoryId: "63", pullNumber: "19", head: claim.head, tree: claim.tree });
      assert.equal(subject.reviewerActor, reviewers.coder.actor);
      return { ...f.target, status: "current", scope, reviewerGrant: f.grants.coder, authorGitHubId: "71",
        repository: "Company/website", validUntil: "2026-12-14T03:01:00Z" };
    },
    async openEvidenceReader(policy) {
      assert.equal(policy.phase, "head_review");
      assert.equal(policy.reviewedHead, claim.head);
      assert.equal(policy.runId, undefined);
      assert.equal(policy.validUntil, "2026-12-14T03:00:01.000Z");
      return async url => {
        endpoints.push(url);
        if (url === root + "/pulls/19") return Response.json(pull);
        assert.equal(url, root + "/git/commits/" + claim.head);
        return Response.json({ sha: claim.head, tree: { sha: gitTree } });
      };
    },
  });
  const event = eventFor(reviewers.coder);
  const grant = f.grants.coder;
  for (const invalid of [{ ...grant, status: "withdrawn" }, { ...grant, scope: { ...scope, application: "foreign" } }]) {
    f.grants.coder = invalid;
    assert.equal((await receive(event, context)).statusCode, 409);
  }
  assert.deepEqual(endpoints, []);
  assert.deepEqual(f.writes, []);
  f.grants.coder = grant;
  assert.equal((await receive(event, context)).statusCode, 204);
  assert.equal(f.writes.length, 1);
  assert.deepEqual(new Set(endpoints), new Set([root + "/pulls/19", root + "/git/commits/" + claim.head]));
  const exact = pull;
  for (const changed of [{ draft: true }, { base: { ...exact.base, ref: "foreign" } },
    { user: { id: 72 } }, { head: { sha: "d".repeat(40) } }]) {
    pull = { ...exact, ...changed };
    assert.equal((await receive(event, context)).statusCode, 409);
  }
  pull = exact;
  gitTree = "d".repeat(40);
  assert.equal((await receive(event, context)).statusCode, 409);
  gitTree = claim.tree;
  pull = { ...exact, state: "closed", merged: true, merged_at: "2026-12-14T02:59:00Z" };
  assert.equal((await receive(event, context)).statusCode, 409);
  assert.equal(f.writes.length, 1);
  assert.equal((await receive(eventFor(reviewers.coder, { ...claim, decision: "withdraw" }), context)).statusCode, 204);
  assert.equal(f.writes.at(-1).decision, "withdraw");
});
