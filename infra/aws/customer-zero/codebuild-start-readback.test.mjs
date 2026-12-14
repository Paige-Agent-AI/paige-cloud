import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createCodeBuildStartReadback } from "./codebuild-start-readback.mjs";

const account = "915087794461";
const region = "us-east-2";
const name = "ask-preview-test";
const eventId = "731bd77c-a924-4a36-8312-1f2cdcd5b98b";
const id = `${name}:3982c023-5f3a-463d-ae28-84411e9519db`;
const arn = `arn:aws:codebuild:${region}:${account}:build/${id}`;
const buildspec = "version: 0.2\n";
const time = Date.parse("2026-12-01T11:22:33Z");
const unknown = { status: "outcome_unknown" };
const accessKeyId = "ASIAFIXTUREKEY";

function fixture() {
  const starting = {
    projectArn: `arn:aws:codebuild:${region}:${account}:project/${name}`,
    caller: { arn: `arn:aws:sts::${account}:assumed-role/build-dispatch/attempt-session`,
      principalId: "TESTSESSION:attempt-session", accessKeyIdSha256: createHash("sha256").update(accessKeyId).digest("hex") },
    serviceRoleArn: `arn:aws:iam::${account}:role/ask-build`,
    sentNotBefore: time + 500,
    sentNotAfter: time + 5000,
    providerCompletionNotAfter: time + 10000,
    request: { projectName: name, idempotencyToken: "retained-test-work-attempt" },
    sourceArchive: { bucket: "protected-test-source", key: "source/commit.zip", versionId: "pinned-test-version" },
    recipe: { kind: "codebuild-inline-buildspec.v1",
      sha256: createHash("sha256").update(buildspec).digest("hex") },
  };
  const event = {
    eventID: eventId, eventName: "StartBuild", eventSource: "codebuild.amazonaws.com",
    eventType: "AwsApiCall", managementEvent: true, eventTime: "2026-12-01T11:22:33Z",
    awsRegion: region, recipientAccountId: account, userIdentity: { type: "AssumedRole",
      arn: starting.caller.arn, principalId: starting.caller.principalId, accessKeyId },
    requestParameters: { ...starting.request }, responseElements: { build: { id, arn } },
  };
  const build = {
    id, arn, projectName: name, serviceRole: starting.serviceRoleArn,
    sourceVersion: starting.sourceArchive.versionId,
    source: { type: "S3", location: "protected-test-source/source/commit.zip", buildspec },
  };
  return { starting, event, build };
}

const row = event => ({ EventId: event.eventID, CloudTrailEvent: JSON.stringify(event) });

test("recovers the exact provider build across event pages long after the send window", async () => {
  const { starting, event, build } = fixture();
  const calls = [];
  const read = createCodeBuildStartReadback({
    async lookupEvents(target, filters) {
      assert.equal(target, region);
      assert.deepEqual(filters.StartTime, new Date(time));
      assert.deepEqual(filters.EndTime, new Date(starting.providerCompletionNotAfter));
      calls.push(filters.NextToken);
      return filters.NextToken ? { Events: [row(event)] } :
        { Events: [row({ ...event, requestParameters: { projectName: name, idempotencyToken: "other" } })],
          NextToken: "second-page" };
    },
    async batchGetBuilds(target, request) {
      assert.equal(target, region);
      assert.deepEqual(request, { ids: [id] });
      return { builds: [build], buildsNotFound: [] };
    },
  });
  assert.deepEqual(await read(starting), { status: "build_found", id, arn, eventId });
  assert.deepEqual(calls, [undefined, "second-page"]);
});

test("a provider completion after the send cutoff can recover a build", async () => {
  const { starting, event, build } = fixture();
  event.eventTime = "2026-12-01T11:22:40Z";
  const read = createCodeBuildStartReadback({
    lookupEvents: async () => ({ Events: [row(event)] }),
    batchGetBuilds: async () => ({ builds: [build] }),
  });
  assert.deepEqual(await read(starting), { status: "build_found", id, arn, eventId });
});

for (const [description, change, expectedBuildReads] of [
  ["an unobserved attempt", values => { values.event.requestParameters.idempotencyToken = "another-token"; }, 0],
  ["a different caller session", values => { values.event.userIdentity.principalId += "-other"; }, 0],
  ["a different credential issued for the same caller session name", values => { values.event.userIdentity.accessKeyId += "-other"; }, 0],
  ["an event without the issued credential identity", values => { delete values.event.userIdentity.accessKeyId; }, 0],
  ["an event outside the completion window", values => { values.event.eventTime = "2026-12-01T11:22:44Z"; }, 0],
  ["a completion horizon before the send cutoff", values => { values.starting.providerCompletionNotAfter = time; }, 0],
  ["an unapproved override", values => { values.event.requestParameters.timeoutInMinutesOverride = 60; }, 0],
  ["a provider error", values => { values.event.errorCode = "ResourceNotFoundException"; }, 0],
  ["a foreign build ARN", values => { values.event.responseElements.build.arn += "-other"; }, 0],
  ["a substituted source version", values => { values.build.sourceVersion = "other-version"; }, 1],
  ["a substituted inline recipe", values => { values.build.source.buildspec += "# changed"; }, 1],
  ["a substituted service role", values => { values.build.serviceRole += "-other"; }, 1],
]) {
  test(`the Work start remains unresolved for ${description}`, async () => {
    const values = fixture();
    change(values);
    let reads = 0;
    const read = createCodeBuildStartReadback({
      lookupEvents: async () => ({ Events: [row(values.event)] }),
      batchGetBuilds: async () => { reads++; return { builds: [values.build] }; },
    });
    assert.deepEqual(await read(values.starting), unknown);
    assert.equal(reads, expectedBuildReads);
  });
}

test("a second provider event for the same attempt or an incomplete lookup preserves unknown", async () => {
  const { starting, event } = fixture();
  const second = { ...event, eventID: "10b2a026-c9ca-4d87-a1b0-19ff25284956" };
  for (const page of [
    { Events: [row(event), row(second)] },
    { Events: [row(event)], NextToken: "repeated-cursor" },
  ]) {
    const read = createCodeBuildStartReadback({
      lookupEvents: async () => page,
      batchGetBuilds: () => assert.fail("ambiguous audit records cannot be resolved by reading the build"),
    });
    assert.deepEqual(await read(starting), unknown);
  }
});
