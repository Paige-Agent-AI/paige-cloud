import assert from "node:assert/strict";
import test from "node:test";
import { createSourceAdmissionWorkRegistration } from "./source-admission-work.mjs";
import { prepareSourceAdmissionIntent, prepareSourceAdmissionWorkProposal, sourceAdmissionIntentSha256 }
  from "./verify-protected-source.mjs";

const uuid = n => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const now = Date.parse("2026-12-06T02:40:00Z");
const deadline = "2026-12-06T02:45:00.000Z";
const fingerprint = "15d1493fb95c7e62";
const commit = "b".repeat(40);
const issueRequestId = uuid(10);
const claimRequestId = uuid(11);
const confirmation = uuid(12);

function fixture() {
  const scope = { organization: uuid(1), project: "paige-agent-ai", application: "solo", environment: "preview" };
  const target = { actor: uuid(2), scope, operationId: uuid(3), sourceCommit: commit };
  const approved = {
    repositoryId: "123", workflowRunId: "456", runAttempt: "2", rulesetId: "789",
    checkIntegrationId: "15368", checkContext: "validate-owner-view",
    ref: "refs/heads/proof/source", workflowPath: ".github/workflows/source.yml",
    workflowCommit: "a".repeat(40), sourceCommit: commit,
    bucket: "paige-fixture-archive", key: "proof/source.zip", versionId: "fixture-version",
    byteCount: "100", sha256: "c".repeat(64),
  };
  const provider = {
    approved,
    branch: { repositoryId: 123, ref: approved.ref, head: approved.workflowCommit, rules: [
      ...["pull_request", "deletion", "non_fast_forward"].map(type => ({ type, ruleset_id: 789 })),
      { type: "required_status_checks", ruleset_id: 789, parameters: {
        strict_required_status_checks_policy: true,
        required_status_checks: [{ context: approved.checkContext, integration_id: 15368 }],
      } },
    ] },
    ruleset: { id: 789, target: "branch", enforcement: "active", bypass_actors: [] },
    run: { id: 456, run_attempt: 2, event: "push", status: "completed", conclusion: "success",
      head_branch: "proof/source", path: approved.workflowPath, head_sha: approved.workflowCommit,
      repository: { id: 123 }, head_repository: { id: 123 } },
    archive: { bucket: approved.bucket, key: approved.key, head: {
      VersionId: approved.versionId, ContentLength: 100,
      ChecksumType: "FULL_OBJECT", ChecksumSHA256: Buffer.from(approved.sha256, "hex").toString("base64"),
      ServerSideEncryption: "AES256",
    } },
  };
  const request = { ...scope, operationId: target.operationId, requester: target.actor, bindingId: uuid(4),
    authorityDecisionId: uuid(5), railTenantId: uuid(6), railActorId: uuid(7) };
  request.claimedIntentSha256 = sourceAdmissionIntentSha256(prepareSourceAdmissionIntent(request, provider));
  const current = { state: "authorized", request, provider, sponsorId: uuid(8), fingerprint, validUntil: deadline };
  const proposal = prepareSourceAdmissionWorkProposal(request, provider);
  const issuedResult = { confirmation_id: confirmation, fingerprint, expires_at: deadline };
  const claimResult = { confirmation_id: confirmation, request_nonce: claimRequestId, fingerprint,
    args: proposal.args, replayed: false };
  const registerResult = { state: "registered", execution: "unavailable", operationId: target.operationId,
    workId: uuid(13), replayed: false };
  const calls = [];
  const native = (side, result) => async (sql, values) => {
    calls.push({ side, sql, values });
    return { rows: [{ result }] };
  };
  return { target, current, proposal, calls, deps: {
    readCurrentAuthority: async () => { calls.push({ side: "authority" }); return current; },
    issueQuery: native("issue", issuedResult), claimQuery: native("claim", claimResult),
    registrationQuery: native("register", registerResult), clock: () => now,
  }, issuedResult, claimResult, registerResult };
}

test("calls the original issue, claim and registration under distinct scoped ports", async () => {
  const { target, proposal, deps, calls, registerResult } = fixture();
  const flow = createSourceAdmissionWorkRegistration(deps);
  const issued = await flow.issue(target, issueRequestId);
  assert.deepEqual(await flow.register(target, issued, claimRequestId), registerResult);
  assert.deepEqual(calls.map(call => call.side), ["authority", "issue", "authority", "claim", "authority", "register"]);
  const [issue, claim, register] = calls.filter(call => call.sql);
  const { args, tenantId } = proposal;
  assert.match(issue.sql, /private\.issue_cloud_source_admission_confirmation_v1/);
  assert.deepEqual(issue.values, [tenantId, args.requester_id, uuid(8), target.operationId,
    issueRequestId, fingerprint, JSON.stringify(args.cloudSourceAdmissionV2), deadline]);
  assert.match(claim.sql, /private\.claim_cloud_source_admission_confirmation_v1/);
  assert.deepEqual(claim.values, [tenantId, args.requester_id, uuid(8), target.operationId, confirmation,
    claimRequestId, fingerprint, JSON.stringify(args.cloudSourceAdmissionV2), deadline]);
  assert.match(register.sql, /private\.register_cloud_source_admission_work_v1/);
  assert.deepEqual(register.values, [tenantId, args.requester_id, target.operationId, confirmation,
    claimRequestId, fingerprint, JSON.stringify(args.cloudSourceAdmissionV2)]);
});

test("denies wrong caller scope and expired or missing authority before native mutation", async () => {
  for (const alter of [
    current => { current.state = "denied"; },
    current => { current.request.requester = uuid(20); },
    current => { current.request.environment = "production"; },
    current => { current.validUntil = "infinity"; },
    current => { current.validUntil = "2026-12-06T02:40:00.000Z"; },
  ]) {
    const { target, current, deps, calls } = fixture();
    alter(current);
    await assert.rejects(createSourceAdmissionWorkRegistration(deps).issue(target, issueRequestId));
    assert.deepEqual(calls.map(call => call.side), ["authority"]);
  }
});

test("preserves the original nonce and prevents a changed claim from reaching Work", async () => {
  const { target, deps, calls, claimResult } = fixture();
  const flow = createSourceAdmissionWorkRegistration(deps);
  const issued = await flow.issue(target, issueRequestId);
  await assert.rejects(flow.register(target, issued, issueRequestId));
  claimResult.request_nonce = uuid(20);
  await assert.rejects(flow.register(target, issued, claimRequestId));
  assert.deepEqual(calls.map(call => call.side), ["authority", "issue", "authority", "claim"]);
});

test("rechecks original authority after claim and holds any change or shortened deadline", async () => {
  for (const revise of [
    current => { current.request.railActorId = uuid(20); },
    current => { current.request.authorityDecisionId = uuid(20); },
    current => { current.validUntil = "2026-12-06T02:44:00.000Z"; },
    current => { current.validUntil = "2026-12-06T02:39:00.000Z"; },
  ]) {
    const { target, deps, calls, current } = fixture();
    const claim = deps.claimQuery;
    deps.claimQuery = async (...args) => {
      const value = await claim(...args);
      revise(current);
      return value;
    };
    const flow = createSourceAdmissionWorkRegistration(deps);
    const issued = await flow.issue(target, issueRequestId);
    await assert.rejects(flow.register(target, issued, claimRequestId));
    assert.ok(!calls.some(call => call.side === "register"));
  }
});

test("a lost, canceled or malformed claim does not auto-retry or register work", async () => {
  for (const fail of [async () => { throw new Error("read unavailable"); }, async () => ({ rows: [] })]) {
    const { target, deps, calls } = fixture();
    deps.claimQuery = async () => { calls.push({ side: "claim" }); return fail(); };
    const flow = createSourceAdmissionWorkRegistration(deps);
    const issued = await flow.issue(target, issueRequestId);
    await assert.rejects(flow.register(target, issued, claimRequestId));
    assert.deepEqual(calls.map(call => call.side), ["authority", "issue", "authority", "claim"]);
  }
});
