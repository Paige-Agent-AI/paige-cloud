import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createAskPreviewBuildDispatcher } from "./ask-preview-build-dispatch.mjs";
import { prepareAskPreviewBuildLaunch } from "./ask-preview-build-launch.mjs";
import { codeBuildStartNotSent } from "./ask-preview-codebuild-start.mjs";

const resultUnknown = { status: "outcome_unknown" };
const time = Date.parse("2026-12-10T18:00:00Z");
const account = "915087794461";
const name = "paige-cloud-ask-preview-build-runner";
const id = `${name}:3982c023-5f3a-463d-ae28-84411e9519db`;
const arn = `arn:aws:codebuild:us-east-2:${account}:build/${id}`;
const template = readFileSync(new URL("./ask-preview-build-runner.yaml", import.meta.url), "utf8")
  .replaceAll("\r\n", "\n");
const buildspec = template.split("        BuildSpec: |\n")[1].split("      SourceVersion:")[0]
  .replace(/^ {10}/gm, "");

function fixture() {
  const work = { operationId: "b3214a2e-9c56-4e81-827d-83a5ff7ce85c",
    workId: "1dd01c90-63da-4bbb-9b39-20ba21a4bcab", markedVersion: "2", attempt: 1 };
  const projectArn = `arn:aws:codebuild:us-east-2:${account}:project/${name}`;
  const serviceRoleArn = `arn:aws:iam::${account}:role/ask-preview-build`;
  const commit = "306728536cb8c53a321f43b7172e8042846c7453";
  const bucket = "paige-cloud-customer-zero-artifacts-artifacts-ncciq1oiqdup";
  const key = `managed-builds/ask-paige/preview/source/${commit}.zip`;
  const versionId = "immutable-test-version";
  const publication = {
    organization: "e5e8967a-215f-4716-8daa-3b6346e08c0d", project: "ask-paige",
    application: "ask-paige", environment: "preview", repositoryId: "1491701857",
    ref: "refs/heads/ask-preview-reviewed", commit, projectArn, serviceRoleArn,
    lockfileSha256: "df4e1bce95cddbce6bce68669a04562ac988a6818115192b4ca8c0b57e5cb105",
    artifactOperationId: "9bb72680-e31b-43f8-ba5d-8beff735f603",
    sourceArchive: { bucket, key, versionId, sha256: "9".repeat(64), bytes: 4096 },
  };
  const project = {
    name, arn: projectArn, serviceRole: serviceRoleArn, projectVisibility: "PRIVATE", sourceVersion: versionId,
    timeoutInMinutes: 10, queuedTimeoutInMinutes: 5, concurrentBuildLimit: 1,
    autoRetryLimit: 0, cache: { type: "NO_CACHE" }, encryptionKey: "alias/aws/s3",
    logsConfig: { cloudWatchLogs: { status: "ENABLED", groupName: `/aws/codebuild/${name}` },
      s3Logs: { status: "DISABLED" } },
    source: { type: "S3", location: `${bucket}/${key}`, buildspec },
    environment: {
      type: "LINUX_CONTAINER", computeType: "BUILD_GENERAL1_SMALL",
      image: "aws/codebuild/standard:8.0", imagePullCredentialsType: "CODEBUILD", privilegedMode: false,
      environmentVariables: [{ name: "PAIGE_SOURCE_VERSION", type: "PLAINTEXT", value: versionId }],
    },
    artifacts: {
      type: "S3", location: bucket, path: "managed-builds/ask-paige/preview/runs",
      namespaceType: "BUILD_ID", name: "web.zip", packaging: "ZIP",
      overrideArtifactName: false, encryptionDisabled: false,
    },
  };
  const launch = prepareAskPreviewBuildLaunch(publication, project);
  const starting = {
    projectArn, serviceRoleArn, caller: { arn: `arn:aws:sts::${account}:assumed-role/sender/test-session`,
      principalId: "TESTSESSION:test-session", accessKeyIdSha256: "b".repeat(64) },
    sentNotBefore: time - 20, sentNotAfter: time + 100, providerCompletionNotAfter: time + 500,
    request: { projectName: name, idempotencyToken: "retained-token" },
    sourceArchive: { ...publication.sourceArchive }, recipe: { ...launch.markerPayload.recipe },
  };
  return { status: "claimed", work, sendId: "731bd77c-a924-4a36-8312-1f2cdcd5b98b",
    leaseUntil: new Date(time + 120).toISOString(), publication, project, starting };
}

test("one protected send writes the acknowledgement for the original marked attempt", async () => {
  const grant = fixture();
  let claimed = false;
  let sends = 0;
  const dispatch = createAskPreviewBuildDispatcher({
    clock: () => time,
    recordNotSent: () => assert.fail("a provider send cannot be settled as not sent"),
    async claimSend(work) {
      assert.deepEqual(work, grant.work);
      if (claimed) return null;
      claimed = true;
      return grant;
    },
    async startBuild(request, context) {
      sends++;
      assert.deepEqual(request, grant.starting.request);
      assert.deepEqual(context, { work: grant.work, sendId: grant.sendId, caller: grant.starting.caller,
        sentNotAfter: grant.starting.sentNotAfter });
      return { build: { id, arn } };
    },
    async recordAcknowledgement(record) {
      assert.deepEqual(record, { work: grant.work, sendId: grant.sendId, id, arn });
      return true;
    },
  });
  assert.deepEqual(await Promise.all([dispatch(grant.work), dispatch(grant.work)]),
    [{ status: "provider_acknowledged", id, arn }, resultUnknown]);
  assert.equal(sends, 1);
});

for (const [description, drift, settle, findTime = () => time] of [
  ["the sender was not claimed", grant => { grant.status = "busy"; }, false],
  ["the marked version changed", grant => { grant.work = { ...grant.work, markedVersion: "3" }; }, false],
  ["the active lease ended while awaiting the claim", () => {}, true, () => time + 100],
  ["the send window extends beyond the marked Work lease", grant => { grant.starting.sentNotAfter = time + 121; }, true],
  ["the recovery reader would reject the send start", grant => { grant.starting.sentNotBefore = 0; }, true],
  ["the approved project readback changed", grant => { grant.project.name += "-other"; }, true],
  ["the request included a provider override", grant => { grant.starting.request.buildspecOverride = "other"; }, true],
  ["the source version changed", grant => { grant.starting.sourceArchive.versionId = "other"; }, true],
  ["the acting provider account changed", grant => { grant.starting.caller.arn = "arn:aws:sts::111122223333:assumed-role/role/session"; }, true],
  ["the issued credential binding is missing", grant => { delete grant.starting.caller.accessKeyIdSha256; }, true],
]) {
  test(`withholds CodeBuild when ${description}`, async () => {
    const grant = fixture();
    const work = structuredClone(grant.work);
    let sends = 0;
    const settlements = [];
    const dispatch = createAskPreviewBuildDispatcher({
      clock: findTime,
      claimSend: async () => { drift(grant); return grant; },
      recordNotSent: async details => { settlements.push(details); return true; },
      startBuild: async () => { sends++; return { build: { id, arn } }; },
      recordAcknowledgement: async () => true,
    });
    assert.deepEqual(await dispatch(work), settle ? { status: "not_sent" } : resultUnknown);
    assert.equal(sends, 0);
    assert.deepEqual(settlements, settle ? [{ work, sendId: grant.sendId }] : []);
  });
}

test("a lost pre-transport settlement response keeps the exact claim unresolved", async () => {
  const grant = fixture();
  const dispatch = createAskPreviewBuildDispatcher({
    clock: () => grant.starting.sentNotAfter,
    claimSend: async () => grant,
    startBuild: () => assert.fail("the send deadline has already passed"),
    recordAcknowledgement: () => assert.fail("no provider acknowledgement exists"),
    recordNotSent: async () => { throw new Error("response lost"); },
  });
  assert.deepEqual(await dispatch(grant.work), resultUnknown);
});

test("a proven wire refusal settles only through the exact original sender claim", async () => {
  const grant = fixture();
  for (const recorded of [true, false]) {
    const settlements = [];
    const dispatch = createAskPreviewBuildDispatcher({
      clock: () => time,
      claimSend: () => grant,
      startBuild: () => codeBuildStartNotSent,
      recordNotSent(details) { settlements.push(details); return recorded; },
      recordAcknowledgement: () => assert.fail("no provider acknowledgement exists"),
    });
    assert.deepEqual(await dispatch(grant.work), recorded ? { status: "not_sent" } : resultUnknown);
    assert.deepEqual(settlements, [{ work: grant.work, sendId: grant.sendId }]);
  }
});

for (const [description, send, acknowledge, expectedWrites] of [
  ["a lost send response", async () => { throw new Error("timeout"); }, async () => true, 0],
  ["a wrong provider resource", async () => ({ build: { id, arn: arn + "-other" } }), async () => true, 0],
  ["a lost acknowledgement", async () => ({ build: { id, arn } }), async () => { throw new Error("timeout"); }, 1],
]) {
  test(`leaves the consumed attempt unresolved after ${description}`, async () => {
    const grant = fixture();
    let sends = 0;
    let writes = 0;
    let claimed = false;
    const dispatch = createAskPreviewBuildDispatcher({
      clock: () => time,
      recordNotSent: () => assert.fail("once sent, the outcome cannot be settled as not sent"),
      async claimSend() {
        if (claimed) return null;
        claimed = true;
        return grant;
      },
      startBuild: async () => { sends++; return send(); },
      recordAcknowledgement: async () => { writes++; return acknowledge(); },
    });
    assert.deepEqual(await dispatch(grant.work), resultUnknown);
    assert.deepEqual(await dispatch(grant.work), resultUnknown);
    assert.equal(sends, 1);
    assert.equal(writes, expectedWrites);
  });
}
