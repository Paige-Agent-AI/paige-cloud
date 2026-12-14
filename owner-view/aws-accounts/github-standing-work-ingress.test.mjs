import assert from "node:assert/strict";
import test from "node:test";
import { createGitHubStandingWorkIngress } from "./github-standing-work-ingress.mjs";

const org = "10000000-0000-4000-8000-000000000001";
const otherOrg = "20000000-0000-4000-8000-000000000002";
const first = "30000000-0000-4000-8000-000000000003";
const second = "40000000-0000-4000-8000-000000000004";
const grantId = "50000000-0000-4000-8000-000000000005";
const workId = "60000000-0000-4000-8000-000000000006";
const secondWorkId = "70000000-0000-4000-8000-000000000007";
const push = { deliveryId: org, installationId: "42", repositoryId: "291", ref: "refs/heads/main",
  previousCommit: "a".repeat(40), commit: "b".repeat(40) };
const bind = { organization: org, bindingId: first, grantId, grantGeneration: "4", installationId: "42", repositoryId: "291",
  repository: "Example/Project", project: "team", application: "web", environment: "preview", ref: push.ref };
const other = { ...bind, organization: otherOrg, bindingId: second, project: "second-project" };

function fixture(overrides = {}) {
  const calls = [];
  const register = createGitHubStandingWorkIngress({
    async resolveBindings() { calls.push("resolved"); return { status: "authorized", bindings: [bind, other] }; },
    async readCurrentRepository(input) {
      calls.push("provider");
      assert.deepEqual(input, { installationId: "42", repositoryId: "291", repository: "Example/Project" });
      return { status: "authorized", ...input };
    },
    async admitVerifiedGitHubPush(request, ports) {
      assert.strictEqual(request, push);
      const grant = await ports.resolveStandingGrant(request);
      return ports.registerAuthorizedWork({ push: request, grant, operationId: grant.bindingId });
    },
    async registerAuthorizedWork({ grant }) {
      calls.push(grant.bindingId);
      return { organization: grant.organization, bindingId: grant.bindingId, workId: grant.bindingId === first ? workId : secondWorkId };
    },
    async reconcileBranchDeletion({ push: input, grant }) {
      assert.equal(input.commit, null);
      calls.push("delete");
      return { organization: grant.organization, bindingId: grant.bindingId, workId: grant.bindingId === first ? workId : secondWorkId };
    },
    ...overrides,
  });
  return { register, calls };
}

test("a shared GitHub repository uses one provider observation and native work per independent scope", async () => {
  const { register, calls } = fixture();
  assert.deepEqual(await register(push), { status: "accepted", workIds: [workId, secondWorkId] });
  assert.deepEqual(calls, ["resolved", "provider", first, second]);
});

test("missing, wrong and partial authority do not produce a positive webhook acknowledgment", async () => {
  const denied = fixture({ resolveBindings: async () => ({ status: "ineligible" }) });
  assert.deepEqual(await denied.register(push), { status: "ineligible" });
  assert.deepEqual(denied.calls, []);
  const mismatched = fixture({ resolveBindings: async () => ({ status: "authorized", bindings: [{ ...bind, repositoryId: "292" }] }) });
  assert.deepEqual(await mismatched.register(push), { status: "outcome_unknown" });
  assert.deepEqual(mismatched.calls, []);
  const unavailable = fixture({ readCurrentRepository: async () => ({ status: "unavailable" }) });
  assert.deepEqual(await unavailable.register(push), { status: "outcome_unknown" });
  assert.deepEqual(unavailable.calls, ["resolved"]);
  const partial = fixture({ registerAuthorizedWork: async ({ grant }) => grant.bindingId === first
    ? { organization: org, bindingId: first, workId } : null });
  assert.deepEqual(await partial.register(push), { status: "outcome_unknown" });
});

test("branch deletion uses original reconciliation and never registers build Work", async () => {
  const { register, calls } = fixture({ admitVerifiedGitHubPush: () => assert.fail("branch deletion must not start a build") });
  assert.deepEqual(await register({ ...push, commit: null }), { status: "accepted", workIds: [workId, secondWorkId] });
  assert.deepEqual(calls, ["resolved", "provider", "delete", "delete"]);
});

test("an unresolved first scope does not delay an independently authorized sibling", async () => {
  for (const reject of [false, true]) {
    const attempted = [];
    const { register } = fixture({ async registerAuthorizedWork({ grant }) {
      attempted.push(grant.bindingId);
      if (grant.bindingId === first) {
        if (reject) throw new Error("first scope registrar unavailable");
        return null;
      }
      return { organization: grant.organization, bindingId: grant.bindingId, workId: secondWorkId };
    } });
    assert.deepEqual(await register(push), { status: "outcome_unknown" });
    assert.deepEqual(attempted, [first, second]);
  }
});
