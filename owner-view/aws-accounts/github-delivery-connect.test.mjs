import assert from "node:assert/strict";
import test from "node:test";
import { createGitHubDeliveryConnect } from "./github-delivery-connect.mjs";

const actor = "10000000-0000-4000-8000-000000000001";
const organization = "10000000-0000-4000-8000-000000000002";
const operationId = "10000000-0000-4000-8000-000000000003";
const bindingId = "10000000-0000-4000-8000-000000000004";
const approvalReceiptId = "10000000-0000-4000-8000-000000000005";
const consentReceiptId = "10000000-0000-4000-8000-000000000006";
const choice = { operationId, repositoryId: "1474828190", ref: "refs/heads/main" };
const scope = { organization, project: "ask-paige", application: "ask-paige", environment: "preview" };
const commit = "a".repeat(40);
const start = Date.parse("2026-12-10T18:00:00.000Z");
const deadline = new Date(start + 4_000).toISOString();

function fixture({ tenant = scope, approvalFields, providerFields, afterProvider = evidence => evidence, loseReply = false,
  allow = () => true } = {}) {
  const calls = { reads: [], approvals: [], provider: [], writes: [] };
  let recorded;
  let now = start;
  const connect = createGitHubDeliveryConnect({
    clock: () => now,
    async readConnectApproval(request) {
      calls.approvals.push(request);
      const evidence = { ...request, approvalReceiptId, consentReceiptId, expectedBindingId: null, repository: "Paige-Agent-AI/ask-paige",
        installationId: "42", reviewedCommit: commit, evidenceSha256: "b".repeat(64), ...approvalFields };
      return calls.provider.length ? afterProvider(evidence) ?? null : evidence;
    },
    async readRepositoryAccess(request) {
      calls.provider.push(request);
      return { status: "authorized", ...request, repository: "paige-agent-ai/ask-paige", commit,
        providerValidUntil: deadline, ...providerFields };
    },
    async queryOne(sql, args) {
      if (sql.includes("read_github_current_binding_receipt_v1")) {
        calls.reads.push(args);
        return recorded;
      }
      assert.match(sql, /record_approved_github_connect_v1\(/);
      calls.writes.push(args);
      recorded = { operationId: args.operationId, repositoryId: args.repositoryId, ref: args.ref };
      if (loseReply) throw new Error("response lost after commit");
      return { operationId: args.operationId, bindingId, replayed: false, connection: recorded };
    },
  });
  const run = (extra = {}) => connect({ actor, scope: tenant, intent: { action: "connect", ...choice },
    revalidate: allow, ...extra });
  return { run, calls, setNow: value => { now = value; } };
}

test("Connect forwards the exact observed deadline to the original writer and returns the current receipt", async () => {
  const second = { organization: "20000000-0000-4000-8000-000000000002", project: "team", application: "app", environment: "preview" };
  for (const tenant of [scope, second]) {
    const { run, calls } = fixture({ tenant });
    assert.deepEqual(await run(), { status: 200, connection: choice });
    assert.deepEqual(calls.reads, [{ actor, ...tenant }, { actor, ...tenant }]);
    assert.deepEqual(calls.writes, [{
      actor, ...tenant, ...choice, repository: "Paige-Agent-AI/ask-paige", installationId: "42",
      consentReceiptId, approvalReceiptId, evidenceSha256: "b".repeat(64), expectedBindingId: null,
      reviewedCommit: commit, providerValidUntil: deadline,
    }]);
  }
});

test("Connect withholds a foreign approval, unverified provider identity and moved branch", async () => {
  const foreign = fixture({ approvalFields: { scope: { ...scope, organization: actor } } });
  assert.deepEqual(await foreign.run(), { status: 404 });
  assert.equal(foreign.calls.provider.length, 0);
  const mismatch = fixture({ providerFields: { installationId: "99" } });
  assert.deepEqual(await mismatch.run(), { status: 503 });
  assert.equal(mismatch.calls.writes.length, 0);
  const moved = fixture({ providerFields: { commit: "c".repeat(40) } });
  assert.deepEqual(await moved.run(), { status: 409 });
  assert.equal(moved.calls.writes.length, 0);
});

test("expiry or withdrawal during the final authority read prevents the write", async () => {
  const expired = fixture();
  let checks = 0;
  const revalidate = async () => {
    if (++checks === 2) expired.setNow(start + 4_000);
    return true;
  };
  assert.deepEqual(await expired.run({ revalidate }), { status: 503 });
  assert.equal(expired.calls.writes.length, 0);

  const withdrawn = fixture();
  checks = 0;
  assert.deepEqual(await withdrawn.run({ async revalidate() { return ++checks === 1; } }), { status: 404 });
  assert.equal(withdrawn.calls.writes.length, 0);
});

test("lost commit reply recovers the same current receipt without another write or provider observation", async () => {
  const { run, calls } = fixture({ loseReply: true });
  assert.deepEqual(await run(), { status: 503 });
  assert.deepEqual(await run(), { status: 200, connection: choice });
  assert.deepEqual(await run({ intent: { action: "connect", ...choice, ref: "refs/heads/release" } }), { status: 409 });
  assert.equal(calls.approvals.length, 2);
  assert.equal(calls.provider.length, 1);
  assert.equal(calls.writes.length, 1);
});

test("a live session cannot write after the original Connect approval or consent changes during the provider read", async () => {
  for (const afterProvider of [
    () => null,
    evidence => ({ ...evidence, approvalReceiptId: bindingId }),
    evidence => ({ ...evidence, consentReceiptId: bindingId }),
    evidence => ({ ...evidence, evidenceSha256: "d".repeat(64) }),
  ]) {
    const { run, calls } = fixture({ afterProvider });
    assert.ok([404, 503].includes((await run()).status));
    assert.equal(calls.provider.length, 1);
    assert.equal(calls.approvals.length, 2);
    assert.equal(calls.writes.length, 0);
  }
});

test("the final approval read cannot extend GitHub's branch deadline", async () => {
  const expired = fixture({ afterProvider(evidence) {
    expired.setNow(start + 4_000);
    return evidence;
  } });
  assert.deepEqual(await expired.run(), { status: 503 });
  assert.equal(expired.calls.writes.length, 0);
});
