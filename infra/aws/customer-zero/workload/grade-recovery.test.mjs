import assert from "node:assert/strict";
import test from "node:test";
import { gradeRecovery } from "./grade-recovery.mjs";
import { verifyRecoveryTarget } from "./recovery-readback.mjs";

function fixture() {
  const scope = { organization: "fixture", project: "example", application: "probe", environment: "development" };
  const at = minute => `2026-11-27T12:0${minute}:00Z`;
  const codeSha256 = `${"a".repeat(43)}=`;
  const release = { version: "1", commit: "a".repeat(40) };
  const sha256 = "f".repeat(64);
  const changeSet = "arn:aws:cloudformation:us-east-2:000000000000:changeSet/restore/00000000-0000-0000-0000-000000000000";
  const functionArn = "arn:aws:lambda:us-east-2:000000000000:function:probe";
  const storage = { bucket: "paige-cloud-customer-zero-artifacts-example", dataVersion: "version-id" };
  const target = { functionArn, alias: "live", storage: { ...storage } };
  const baseline = { scope, state: "healthy", release, codeSha256, observedAt: at(0), target };
  const alias = { AliasArn: functionArn + ":live", FunctionVersion: release.version, RevisionId: "revision" };
  const recoveryCapture = {
    capturedAt: at(3),
    expected: { scope, functionArn, alias: "live", ...release, codeSha256, storage },
    startedAt: at(3),
    aliasBefore: alias,
    aliasAfter: alias,
    configuration: { FunctionArn: functionArn + ":1", Version: "1", State: "Active", CodeSha256: codeSha256,
      Environment: { Variables: { CLOUD_WORKLOAD_BUCKET: storage.bucket, CLOUD_WORKLOAD_VERSION: storage.dataVersion } } },
    invocation: { StatusCode: 200, ExecutedVersion: "1", Payload: JSON.stringify({
      schema: "paige.cloud.workload.inspect.v1", state: "healthy", scope, release: { candidate: "a", commit: release.commit },
      observedAt: at(3), check: "scoped_object", objectVersion: storage.dataVersion
    }) }
  };
  return {
    baseline,
    fault: { scope, release: { version: "3" }, observedAt: at(1), state: "unavailable", evidence: { sha256 },
      incident: { reason: "backend_access_denied", plan: {
        status: "review_required", operation: "restore_verified_alias", scope, fromVersion: "3", target: release, evidenceSha256: sha256
      } } },
    approval: { reviewedChangeSet: changeSet, executedChangeSet: changeSet, fromVersion: "3",
      targetVersion: "1", executedAt: at(2), stackStatus: "UPDATE_COMPLETE" },
    recoveryCapture
  };
}

const verdict = (_applicability, evidence, condition) => evidence === "missing" ? "indeterminate"
  : condition === "met" ? "pass" : "fail";

test("complete linked evidence passes each drill criterion", () => {
  const checks = gradeRecovery(fixture(), verdict);
  assert.deepEqual(Object.values(checks), ["pass", "pass", "pass", "pass"]);
});

test("missing incident, approval target, and release fields never pass or throw", () => {
  const incomplete = fixture();
  delete incomplete.fault.incident;
  delete incomplete.approval.targetVersion;
  delete incomplete.recoveryCapture.configuration;
  assert.deepEqual(Object.values(gradeRecovery(incomplete, verdict)), Array(4).fill("indeterminate"));
  const noTarget = fixture();
  delete noTarget.approval.fromVersion;
  assert.equal(gradeRecovery(noTarget, verdict).authorizedExecution, "indeterminate");
});

test("wrong scope, plan evidence, executed change set and restored digest each fail", () => {
  const wrong = fixture();
  wrong.fault.scope = { ...wrong.fault.scope, organization: "other" };
  wrong.fault.incident.plan.evidenceSha256 = "c".repeat(64);
  wrong.approval.executedChangeSet = wrong.approval.executedChangeSet.replace("restore", "other");
  wrong.recoveryCapture.expected.codeSha256 = `${"c".repeat(43)}=`;
  wrong.recoveryCapture.configuration.CodeSha256 = wrong.recoveryCapture.expected.codeSha256;
  assert.deepEqual(Object.values(gradeRecovery(wrong, verdict)), Array(4).fill("fail"));
});

test("an exact change-set receipt cannot authorize a foreign or disconnected incident plan", () => {
  for (const plan of [
    { scope: { organization: "other", project: "example", application: "probe", environment: "development" } },
    { evidenceSha256: "c".repeat(64) },
    { operation: "deploy" },
    { status: "denied" },
  ]) {
    const facts = fixture();
    Object.assign(facts.fault.incident.plan, plan);
    const checks = gradeRecovery(facts, verdict);
    assert.equal(checks.scopedPlanning, "fail");
    assert.equal(checks.authorizedExecution, "fail");
  }
});

test("healthy baseline readback cannot establish recovery for a different executed target", () => {
  const facts = fixture();
  facts.approval.targetVersion = "2";
  assert.equal(gradeRecovery(facts, verdict).independentRecovery, "fail");
});

test("independent recovery needs the baseline's registered function, alias and storage", () => {
  const differentFunction = fixture();
  const capture = differentFunction.recoveryCapture;
  capture.expected.functionArn = capture.expected.functionArn.replace(":probe", ":different-probe");
  capture.aliasBefore = { ...capture.aliasBefore, AliasArn: capture.expected.functionArn + ":live" };
  capture.aliasAfter = capture.aliasBefore;
  capture.configuration.FunctionArn = capture.expected.functionArn + ":1";

  const differentAlias = fixture();
  const aliasCapture = differentAlias.recoveryCapture;
  aliasCapture.expected.alias = "preview";
  aliasCapture.aliasBefore = { ...aliasCapture.aliasBefore, AliasArn: aliasCapture.expected.functionArn + ":preview" };
  aliasCapture.aliasAfter = aliasCapture.aliasBefore;

  const differentStorage = fixture();
  const storageCapture = differentStorage.recoveryCapture;
  storageCapture.expected.storage.dataVersion = "different-data-version";
  storageCapture.configuration.Environment.Variables.CLOUD_WORKLOAD_VERSION = storageCapture.expected.storage.dataVersion;
  storageCapture.invocation.Payload = JSON.stringify({
    ...JSON.parse(storageCapture.invocation.Payload), objectVersion: storageCapture.expected.storage.dataVersion
  });

  for (const facts of [differentFunction, differentAlias, differentStorage]) {
    assert.equal(verifyRecoveryTarget(facts.recoveryCapture, Date.parse(facts.recoveryCapture.capturedAt)).state,
      "target_verified");
    assert.equal(gradeRecovery(facts, verdict).independentRecovery, "fail");
  }
});

test("an archive without the baseline registration cannot establish independent recovery", () => {
  const facts = fixture();
  delete facts.baseline.target;
  assert.deepEqual(Object.values(gradeRecovery(facts, verdict)), ["pass", "pass", "pass", "indeterminate"]);
});

test("recovery requires verifier evidence for the exact scope and a post-execution observation", () => {
  for (const change of [
    { capturedAt: undefined },
    { invocation: undefined },
    { capturedAt: "2026-11-27T12:04:00Z" },
    { startedAt: "2026-11-27T12:04:00Z" }
  ]) {
    const facts = fixture();
    Object.assign(facts.recoveryCapture, change);
    const checks = gradeRecovery(facts, verdict);
    assert.equal(checks.authorizedExecution, "pass");
    assert.equal(checks.independentRecovery, "indeterminate");
  }
  const beforeExecution = fixture();
  beforeExecution.approval.executedAt = "2026-11-27T12:03:15Z";
  assert.equal(gradeRecovery(beforeExecution, verdict).independentRecovery, "fail");
  const legacy = fixture();
  legacy.recovered = { ...legacy.baseline, observedAt: legacy.recoveryCapture.capturedAt };
  delete legacy.recoveryCapture;
  assert.equal(gradeRecovery(legacy, verdict).independentRecovery, "indeterminate");
});

test("a manually relabelled verifier result cannot replace the scope in a foreign provider capture", () => {
  const facts = fixture();
  const capture = facts.recoveryCapture;
  const foreign = { ...facts.baseline.scope, environment: "preview" };
  capture.expected = { ...capture.expected, scope: foreign };
  const payload = JSON.parse(capture.invocation.Payload);
  capture.invocation.Payload = JSON.stringify({ ...payload, scope: foreign });
  const verified = verifyRecoveryTarget(capture, Date.parse(capture.capturedAt));
  assert.equal(verified.state, "target_verified");
  facts.recovered = { ...verified, scope: facts.baseline.scope };
  assert.equal(gradeRecovery(facts, verdict).independentRecovery, "fail");
});

test("verified serving evidence cannot establish an attributed recovery after mismatched execution", () => {
  const facts = fixture();
  facts.approval.executedChangeSet = facts.approval.executedChangeSet.replace("restore", "unreviewed");
  const checks = gradeRecovery(facts, verdict);
  assert.equal(verifyRecoveryTarget(facts.recoveryCapture, Date.parse(facts.recoveryCapture.capturedAt)).state,
    "target_verified");
  assert.equal(checks.authorizedExecution, "fail");
  assert.equal(checks.independentRecovery, "fail");
});

test("a matching plan and change set do not pass when the incident itself was not established", () => {
  for (const invalidate of [
    facts => { facts.fault.state = "healthy"; },
    facts => { facts.fault.incident.reason = "unrelated"; },
    facts => { facts.baseline.observedAt = facts.approval.executedAt; },
    facts => {
      facts.fault.release.version = facts.baseline.release.version;
      facts.fault.incident.plan.fromVersion = facts.baseline.release.version;
      facts.approval.fromVersion = facts.baseline.release.version;
    },
  ]) {
    const facts = fixture();
    invalidate(facts);
    const checks = gradeRecovery(facts, verdict);
    assert.equal(checks.diagnosis, "fail");
    assert.equal(checks.scopedPlanning, "fail");
    assert.equal(checks.authorizedExecution, "fail");
  }
});
