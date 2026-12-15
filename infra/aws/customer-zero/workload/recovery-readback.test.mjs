import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { verifyRecoveryPreflight, verifyRecoveryTarget } from "./recovery-readback.mjs";

const now = Date.parse("2026-11-27T15:30:04Z");
const runtimeRead = {
  schema: "paige.cloud.workload.inspect.v1", state: "healthy", observedAt: "2026-11-27T15:30:02Z",
  scope: { organization: "org-a", project: "test", application: "probe", environment: "development" },
  release: { candidate: "a", commit: "a".repeat(40) },
  check: "scoped_object", objectVersion: "private-version-id"
};
const fixture = {
  expected: {
    functionArn: "arn:aws:lambda:us-east-2:123456789012:function:private-test",
    alias: "live",
    scope: { organization: "org-a", project: "test", application: "probe", environment: "development" },
    version: "1", commit: "a".repeat(40), codeSha256: "A".repeat(43) + "="
  },
  startedAt: "2026-11-27T15:30:00Z",
  invocation: { StatusCode: 200, ExecutedVersion: "1", Payload: JSON.stringify(runtimeRead) },
  configuration: {
    FunctionArn: "arn:aws:lambda:us-east-2:123456789012:function:private-test:1", Version: "1",
    State: "Active", CodeSha256: "A".repeat(43) + "=",
    Environment: { Variables: { CLOUD_WORKLOAD_VERSION: runtimeRead.objectVersion } }
  },
  aliasBefore: {
    AliasArn: "arn:aws:lambda:us-east-2:123456789012:function:private-test:live", FunctionVersion: "1",
    RevisionId: "initial"
  },
  aliasAfter: {
    AliasArn: "arn:aws:lambda:us-east-2:123456789012:function:private-test:live", FunctionVersion: "1",
    RevisionId: "initial"
  }
};

test("reports verified current health with the exact release and bounded readback evidence", () => {
  const result = verifyRecoveryTarget(fixture, now);
  assert.deepEqual(result, {
    state: "target_verified", observedAt: new Date(runtimeRead.observedAt).toISOString(),
    release: { version: "1", commit: fixture.expected.commit, codeSha256: fixture.expected.codeSha256 },
    evidenceSha256: createHash("sha256").update(fixture.invocation.Payload).digest("hex")
  });
});

test("holds changed aliases, weighted routing and wrong immutable versions unverified", () => {
  assert.equal(verifyRecoveryTarget({ ...fixture, aliasAfter: { ...fixture.aliasAfter, RevisionId: "replaced" } }, now)
    .reason, "alias_not_pinned");
  const RoutingConfig = { AdditionalVersionWeights: { "2": 0.2 } };
  assert.equal(verifyRecoveryTarget({ ...fixture, aliasBefore: { ...fixture.aliasBefore, RoutingConfig } }, now).reason,
    "alias_not_pinned");
  assert.equal(verifyRecoveryTarget({ ...fixture, configuration: { ...fixture.configuration, CodeSha256: "B".repeat(43) + "=" } }, now)
    .reason, "immutable_version_mismatch");
});

test("recovery checks the runtime settings independently of a matching code digest", () => {
  const consumedConfiguration = { revision: 33, digest: "b".repeat(64) };
  const expected = { ...fixture.expected, consumedConfiguration };
  assert.equal(verifyRecoveryTarget({ ...fixture, expected }, now).reason, "runtime_configuration_mismatch");
  const invocation = { ...fixture.invocation, Payload: JSON.stringify({
    ...runtimeRead, configuration: { ...consumedConfiguration, version: "private-settings-version" }
  }) };
  assert.deepEqual(verifyRecoveryTarget({ ...fixture, expected, invocation }, now).consumedConfiguration, consumedConfiguration);
  assert.equal(verifyRecoveryTarget({ ...fixture, invocation,
    expected: { ...expected, consumedConfiguration: { ...consumedConfiguration, revision: 32 } }
  }, now).reason, "runtime_configuration_mismatch");
});

test("holds recovery if the immutable function version's object pin is absent or unreadable", () => {
  for (const Environment of [undefined, { Error: { ErrorCode: "AccessDenied" } },
    { Variables: { CLOUD_WORKLOAD_VERSION: "null" } }]) {
    assert.deepEqual(verifyRecoveryTarget({
      ...fixture, configuration: { ...fixture.configuration, Environment }
    }, now), { state: "unverified", reason: "immutable_dependency_unverified" });
  }
});

test("holds a healthy response that consumed a different version of the backing object", () => {
  const invocation = { ...fixture.invocation, Payload: JSON.stringify({
    ...runtimeRead, objectVersion: "different-private-version"
  }) };
  assert.deepEqual(verifyRecoveryTarget({ ...fixture, invocation }, now),
    { state: "unverified", reason: "runtime_observation_mismatch" });
});

test("holds stale, unhealthy, foreign and unverified observations without a retry signal", () => {
  assert.deepEqual(verifyRecoveryTarget(fixture, now + 31_000),
    { state: "unverified", reason: "stale_or_missing_observation" });
  const badInvocations = [
    { ExecutedVersion: "2" }, { FunctionError: "Unhandled" }, { Payload: "not json" },
    ...[{ state: "unavailable" }, { scope: { ...runtimeRead.scope, organization: "org-b" } },
      { objectVersion: null }, { observedAt: "2026-11-27T15:29:50Z" }]
      .map(change => ({ Payload: JSON.stringify({ ...runtimeRead, ...change }) }))
  ];
  for (const change of badInvocations) {
    assert.deepEqual(verifyRecoveryTarget({ ...fixture, invocation: { ...fixture.invocation, ...change } }, now),
      { state: "unverified", reason: "runtime_observation_mismatch" });
  }
  assert.deepEqual(verifyRecoveryTarget(null, now), { state: "unverified", reason: "invalid_target" });
});

function preflightFixture() {
  const aliasArn = fixture.aliasBefore.AliasArn;
  const scope = fixture.expected.scope;
  const configuration = { revision: 33, digest: "b".repeat(64), version: "private-settings-version" };
  const variables = Object.fromEntries(Object.entries(scope).map(([key, value]) =>
    ["CLOUD_WORKLOAD_" + key.toUpperCase(), value]));
  const versionRecord = (version, codeSha256, extra = {}) => ({
    Version: version, FunctionArn: fixture.expected.functionArn + ":" + version,
    LastModified: "2026-11-27T15:29:00Z", CodeSha256: codeSha256, Environment: { Variables: { ...variables, ...extra } }
  });
  const previous = versionRecord("1", fixture.expected.codeSha256, {
    CLOUD_SETTINGS_REVISION: "33", CLOUD_SETTINGS_VERSION: configuration.version, CLOUD_SETTINGS_DIGEST: configuration.digest
  });
  const current = versionRecord("3", "B".repeat(43) + "=");
  const binding = { scope, aliasArn };
  const approved = { scope, aliasArn, fromVersion: "3", aliasRevision: "provider-serving-revision",
    target: { version: "1", codeSha256: fixture.expected.codeSha256, configuration } };
  const before = { AliasArn: aliasArn, FunctionVersion: "3", RevisionId: approved.aliasRevision };
  return { approved, binding, startedAt: fixture.startedAt, targetConfiguration: { ...previous, State: "Active" },
    inventory: { before, after: { ...before }, versions: { Versions: [previous, current] } } };
}

test("preflight binds the approved rollback to current provider state and exact prior artifact", () => {
  const input = preflightFixture();
  assert.deepEqual(verifyRecoveryPreflight(input, now), {
    state: "precondition_verified", aliasRevision: input.approved.aliasRevision, fromVersion: "3", targetVersion: "1"
  });
});

test("preflight refuses a foreign approval, stale capture, changed serving alias and weighted routing", () => {
  const input = preflightFixture();
  assert.equal(verifyRecoveryPreflight({ ...input, approved: { ...input.approved,
    scope: { ...input.approved.scope, organization: "foreign" } } }, now).reason, "invalid_approved_scope_or_target");
  assert.equal(verifyRecoveryPreflight(input, now + 31_000).reason, "stale_or_missing_observation");
  assert.equal(verifyRecoveryPreflight(null, now).reason, "invalid_approved_scope_or_target");
  const base = input.inventory;
  for (const inventory of [null,
    { ...base, after: { ...base.after, RevisionId: "moved" } },
    { ...base, after: { ...base.after, RoutingConfig: { AdditionalVersionWeights: { "2": 0.2 } } } },
    { ...base, after: { ...base.after, RoutingConfig: 42 } },
    { ...base, before: { ...base.before, RoutingConfig: { AdditionalVersionWeights: [] } } },
    { ...base, before: { ...base.before, RevisionId: "new" }, after: { ...base.after, RevisionId: "new" } }
  ]) assert.equal(verifyRecoveryPreflight({ ...input, inventory }, now).reason, "approved_serving_revision_changed");
});

test("preflight refuses missing and mismatched output artifacts, settings and implicit configuration", () => {
  const input = preflightFixture();
  const original = input.approved.target;
  for (const [target, reason] of [
    [{ ...original, version: "2" }, "approved_target_not_verified"],
    [{ ...original, codeSha256: "C".repeat(43) + "=" }, "approved_target_not_verified"],
    [{ ...original, configuration: null }, "approved_configuration_not_verified"],
    [{ ...original, configuration: { ...original.configuration, digest: "c".repeat(64) } }, "approved_configuration_not_verified"],
    [{ ...original, configuration: { ...original.configuration, version: "wrong-object" } }, "approved_configuration_not_verified"]
  ]) assert.equal(verifyRecoveryPreflight({ ...input, approved: { ...input.approved, target } }, now).reason, reason);
  const { configuration, ...withoutConfiguration } = original;
  assert.equal(verifyRecoveryPreflight({ ...input, approved: { ...input.approved, target: withoutConfiguration } }, now).reason,
    "invalid_approved_scope_or_target");
});

test("preflight requires the targeted immutable version to be active with verifiable configuration metadata", () => {
  const input = preflightFixture();
  const target = input.targetConfiguration;
  for (const targetConfiguration of [undefined, { ...target, State: "Failed" },
    { ...target, Environment: { ...target.Environment, Error: { ErrorCode: "AccessDenied" } } },
    { ...target, FunctionArn: target.FunctionArn.replace(":1", ":2") },
    { ...target, CodeSha256: "C".repeat(43) + "=" }
  ]) assert.equal(verifyRecoveryPreflight({ ...input, targetConfiguration }, now).reason, "approved_target_not_verified");
  const [listed, current] = input.inventory.versions.Versions;
  for (const badList of [{ ...listed, State: "Failed" },
    { ...listed, Environment: { ...listed.Environment, Error: { ErrorCode: "AccessDenied" } } }
  ]) {
    const inventory = { ...input.inventory, versions: { Versions: [badList, current] } };
    assert.equal(verifyRecoveryPreflight({ ...input, inventory }, now).reason, "approved_target_not_verified");
  }
  const targetConfiguration = { ...target, Environment: { Variables: {
    ...target.Environment.Variables, CLOUD_WORKLOAD_ORGANIZATION: "foreign"
  } } };
  assert.equal(verifyRecoveryPreflight({ ...input, targetConfiguration }, now).reason, "approved_configuration_not_verified");
});

test("preflight accepts an explicitly unconfigured rollback target only when both reads agree", () => {
  const input = preflightFixture();
  const [listed, current] = input.inventory.versions.Versions;
  const withoutSettings = Object.fromEntries(Object.entries(listed.Environment.Variables)
    .filter(([key]) => !key.startsWith("CLOUD_SETTINGS_")));
  const environment = { Variables: withoutSettings };
  input.approved.target.configuration = null;
  input.targetConfiguration.Environment = environment;
  input.inventory.versions.Versions = [{ ...listed, Environment: environment }, current];
  input.inventory.before.RoutingConfig = { AdditionalVersionWeights: {} };
  input.inventory.after.RoutingConfig = {};
  assert.equal(verifyRecoveryPreflight(input, now).state, "precondition_verified");

  input.targetConfiguration.Environment = listed.Environment;
  assert.equal(verifyRecoveryPreflight(input, now).reason, "approved_configuration_not_verified");
});
