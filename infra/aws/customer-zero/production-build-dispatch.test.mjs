import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { codeBuildStartNotSent, createPinnedOhioCodeBuildStart } from "./ask-preview-codebuild-start.mjs";
import { createProductionBuildCarrier } from "./production-build-carrier.mjs";
import { createProductionBuildDispatcher } from "./production-build-dispatch.mjs";

function fixture() {
  let now = Date.parse("2026-12-13T00:45:00Z");
  const accountId = "123456789012";
  const projectName = "qualified-production-build";
  const senderRole = "qualified-production-sender";
  const work = { operationId: "59d8edf5-dd4b-43a2-94da-0f6247e934be", workId: "c19b0c35-e846-462a-a953-bad8fef6d52e",
    markedVersion: "2", attempt: 1 };
  const scope = { organization: "4d5ca262-8292-4735-827c-2f5366a4c280", project: "example", application: "app",
    environment: "production", commit: "a".repeat(40) };
  const prefix = `managed-builds/${scope.organization}/example/app/production`;
  const archive = { bucket: "fixture-artifacts", key: `${prefix}/source/${scope.commit}.zip`, versionId: "exact-source-v1",
    sha256: "b".repeat(64), bytes: 4096 };
  const buildspec = "version: 0.2";
  const recipe = { kind: "codebuild-inline-buildspec.v1", sha256: createHash("sha256").update(buildspec).digest("hex") };
  const target = { projectArn: `arn:aws:codebuild:us-east-2:${accountId}:project/${projectName}`,
    serviceRoleArn: `arn:aws:iam::${accountId}:role/qualified-production-build`, senderRole, recipe };
  const project = { arn: target.projectArn, name: projectName, serviceRole: target.serviceRoleArn, projectVisibility: "PRIVATE",
    sourceVersion: archive.versionId, timeoutInMinutes: 10, queuedTimeoutInMinutes: 5, concurrentBuildLimit: 1, autoRetryLimit: 0,
    cache: { type: "NO_CACHE" }, encryptionKey: "alias/aws/s3",
    source: { type: "S3", location: `${archive.bucket}/${archive.key}`, buildspec },
    environment: { type: "LINUX_CONTAINER", computeType: "BUILD_GENERAL1_SMALL", image: "aws/codebuild/standard:8.0",
      imagePullCredentialsType: "CODEBUILD", privilegedMode: false,
      environmentVariables: [{ name: "PAIGE_SOURCE_VERSION", type: "PLAINTEXT", value: archive.versionId }] },
    artifacts: { type: "S3", location: archive.bucket, path: `${prefix}/runs`, namespaceType: "BUILD_ID", name: "web.zip",
      packaging: "ZIP", overrideArtifactName: false, encryptionDisabled: false },
    logsConfig: { cloudWatchLogs: { status: "ENABLED", groupName: `/aws/codebuild/${projectName}` }, s3Logs: { status: "DISABLED" } } };
  const request = { projectName, idempotencyToken: work.operationId.replaceAll("-", "") };
  const caller = { arn: `arn:aws:sts::${accountId}:assumed-role/${senderRole}/paige-work-${work.operationId}`,
    principalId: `AROAFIXTURE:paige-work-${work.operationId}`, accessKeyIdSha256: createHash("sha256").update("fixture-key").digest("hex") };
  const grant = { status: "claimed", work, scope, target, project, caller, request, sendId: "b042738c-9745-45b6-be22-ab5c2eb916c6",
    launch: { artifactOperationId: "200d2433-1f64-4b2c-b2fb-e1f3637f42d6", sourceArchive: archive, recipe },
    leaseUntil: new Date(now+20_000).toISOString(), sentNotBefore: now, sentNotAfter: now+5_000, providerCompletionNotAfter: now+65_000 };
  const id = projectName + ":10000000-0000-4000-8000-000000000099";
  const provider = { build: { id, arn: `arn:aws:codebuild:us-east-2:${accountId}:build/${id}` } };
  const calls = { claims: 0, transport: 0, settled: [] };
  const state = { grant, provider, lost: false, expired: false, deniedAtWire: false, unsafe: false };

  class Command { constructor(input) { this.input = input; } }
  class STSClient {
    async send() { return { Account: accountId, Arn: caller.arn, UserId: caller.principalId }; }
  }
  class CodeBuildClient {
    constructor(config) { assert.equal(config.maxAttempts, 1); this.handler = config.requestHandler; }
    async send({ input }, options) {
      return this.handler.handle({ protocol: "https:", hostname: "codebuild.us-east-2.amazonaws.com", method: "POST", path: "/",
        headers: { "x-amz-target": "CodeBuild_20161006.StartBuild" },
        body: JSON.stringify(state.unsafe ? { ...input, buildspecOverride: "other" } : input) }, options);
    }
  }
  const transport = { CodeBuildClient, STSClient,
    StartBuildCommand: Command, GetCallerIdentityCommand: Command, clock: () => now,
    getCredentials: async () => ({ accessKeyId: "fixture-key", secretAccessKey: "fixture", sessionToken: "fixture",
      expiration: new Date(now+30_000) }),
    async canSend(fence) {
      assert.deepEqual(fence.request, request);
      if (state.expired) now = grant.sentNotAfter;
      return !state.deniedAtWire;
    },
    httpHandler: { handle() {
      calls.transport++;
      if (state.lost) throw new Error("provider response lost");
      return state.provider;
    } },
  };
  const startBuild = createPinnedOhioCodeBuildStart({ accountId, projectName, senderRole, ...transport });
  const dispatch = createProductionBuildDispatcher({ clock: () => now, async claimSend(selection) {
    assert.deepEqual(selection, work);
    calls.claims++;
    return calls.claims === 1 ? grant : null;
  }, startBuild, async settle(receipt) { calls.settled.push(receipt); return true; } });
  return { dispatch, calls, state, work, startBuild, request, transport };
}

test("one original sender produces one CodeBuild request and acknowledges its exact identity", async () => {
  const f = fixture();
  const [first, retry] = await Promise.all([f.dispatch(f.work), f.dispatch(f.work)]);
  assert.deepEqual(first, { status: "provider_acknowledged", id: f.state.provider.build.id, arn: f.state.provider.build.arn });
  assert.equal(retry.status, "outcome_unknown");
  assert.equal(f.calls.transport, 1);
  assert.equal(f.calls.settled.length, 1);
});

test("an ambiguous response after transport never becomes not-sent or a second invocation", async () => {
  const f = fixture();
  f.state.lost = true;
  assert.equal((await f.dispatch(f.work)).status, "outcome_unknown");
  assert.equal((await f.dispatch(f.work)).status, "outcome_unknown");
  assert.equal(f.calls.transport, 1);
  assert.deepEqual(f.calls.settled, []);
});

test("project, recipe, scope and wire drift are each denied before a provider effect", async () => {
  const failures = [
    f => { f.state.grant.project.sourceVersion = "different"; },
    f => { f.state.grant.project.source.buildspec = "different"; },
    f => { f.state.grant.scope.organization = "81188080-cccc-4388-9fdf-2902063d0da3"; },
    f => { f.state.grant.project.autoRetryLimit = 1; },
    f => { f.state.deniedAtWire = true; },
    f => { f.state.expired = true; },
    f => { f.state.unsafe = true; },
  ];
  for (const alter of failures) {
    const f = fixture();
    alter(f);
    assert.equal((await f.dispatch(f.work)).status, "not_sent", alter.toString());
    assert.equal(f.calls.transport, 0);
    assert.equal(f.calls.settled[0].id, null);
  }
});

test("the transport cannot be redirected by a caller selecting an alternate provider project", async () => {
  const f = fixture();
  const altered = { ...f.request, projectName: "different-production-project" };
  assert.equal(await f.startBuild(altered, f.state.grant), codeBuildStartNotSent);
  assert.equal(f.calls.transport, 0);
});

async function exerciseCarrier({ driftAtWire = false, responseLost = true } = {}) {
  const f = fixture();
  const { grant, provider } = f.state;
  const { work, request } = f;
  const { scope, target, launch, caller, sendId, sentNotBefore, sentNotAfter, providerCompletionNotAfter } = grant;
  const actor = "1a987fac-763f-452b-a989-a70c6dbb03d5";
  const claim = { ...scope, bindingId: "0b26db01-06e7-44a8-ae8c-eff62e3d35fb" };
  const eventId = "bad261e8-4b57-4ea6-9576-f034623413d5";
  const calls = [];
  let consumed = false;
  let settled = null;
  let reads = 0;
  let auditReads = 0;
  let terminalReads = 0;
  let auditTokenAvailable = false;
  let providerPhase = { buildComplete: false, buildStatus: "IN_PROGRESS" };
  let terminalReceipt;
  const carrier = createProductionBuildCarrier({ actor, claim, launch, target, transport: f.transport,
    async readCaller() { return caller; },
    async readProject(arn) {
      assert.equal(arn, target.projectArn);
      reads++;
      return driftAtWire && reads === 2 ? { ...grant.project, sourceVersion: "substituted-at-wire" } : grant.project;
    },
    async queryWork(sql, parameters) {
      assert.match(sql, /private\.mark_and_record_github_standing_work_start_v1/);
      assert.equal(parameters.version, "1");
      assert.equal(parameters.work, work.workId);
      calls.push("mark");
      return { operationId: work.operationId, workId: work.workId, workVersion: "2", attempt: 1, dispatchMarked: true };
    },
    async queryAccounts(sql, parameters) {
      assert.equal(parameters.operation, work.operationId);
      if (sql.includes("record_github_production_build_source_v1")) {
        assert.equal(parameters.version, "1");
        assert.deepEqual(JSON.parse(parameters.archive), launch.sourceArchive);
        calls.push("source");
        return true;
      }
      if (sql.includes("claim_github_production_build_send_v1")) {
        if (consumed) return null;
        consumed = true;
        return { target, request, sendId, caller, sentNotBefore, sentNotAfter, providerCompletionNotAfter, leaseUntil: grant.leaseUntil };
      }
      if (sql.includes("can_send_github_production_build_v1")) return true;
      if (sql.includes("read_github_production_build_send_v1")) return { projectArn: target.projectArn, serviceRoleArn: target.serviceRoleArn,
        sendId, caller, sentNotBefore, sentNotAfter, providerCompletionNotAfter, request, sourceArchive: launch.sourceArchive,
        recipe: launch.recipe, buildId: settled, disposition: settled && "acknowledged" };
      if (sql.includes("release_github_production_build_capacity_v1")) {
        assert.equal(parameters.build, provider.build.id);
        assert.equal(parameters.send, sendId);
        terminalReceipt = JSON.parse(parameters.terminal);
        return true;
      }
      assert.match(sql, /settle_github_production_build_send_v1/);
      settled = parameters.build;
      return true;
    },
    async lookupEvents() {
      auditReads++;
      return { Events: [{ EventId: eventId, CloudTrailEvent: JSON.stringify({ eventSource: "codebuild.amazonaws.com", eventName: "StartBuild",
        requestParameters: auditTokenAvailable ? request : { projectName: request.projectName },
        eventTime: new Date(sentNotBefore).toISOString(), eventID: eventId,
        awsRegion: "us-east-2", recipientAccountId: "123456789012", eventType: "AwsApiCall", managementEvent: true,
        userIdentity: { type: "AssumedRole", arn: caller.arn, principalId: caller.principalId, accessKeyId: "fixture-key" },
        responseElements: { build: provider.build } }) }] };
    },
    async batchGetBuilds(region, input) {
      assert.equal(region, "us-east-2");
      assert.deepEqual(input, { ids: [provider.build.id] });
      terminalReads++;
      return { builds: [{ ...provider.build, projectName: request.projectName, serviceRole: target.serviceRoleArn,
        sourceVersion: launch.sourceArchive.versionId, source: grant.project.source, startTime: new Date(sentNotBefore), ...providerPhase }] };
    },
  });
  assert.equal(await carrier.recordSource({ ...work, workVersion: "1" }), true);
  assert.equal((await carrier.markWork({ ...work, workVersion: "1" })).workVersion, "2");
  assert.deepEqual(calls, ["source", "mark"]);
  f.state.lost = responseLost;
  if (driftAtWire) {
    assert.equal((await carrier.dispatch(work)).status, "not_sent");
    assert.equal(f.calls.transport, 0);
    assert.equal(reads, 2);
    return;
  }
  assert.equal((await carrier.dispatch(work)).status, responseLost ? "outcome_unknown" : "provider_acknowledged");
  assert.equal((await carrier.dispatch(work)).status, "outcome_unknown");
  assert.equal(f.calls.transport, 1);
  if (responseLost) {
    assert.equal((await carrier.releaseCapacity(work)).status, "outcome_unknown");
    assert.equal(auditReads, 1);
    assert.equal(terminalReads, 0);
    assert.equal(settled, null);
    auditTokenAvailable = true;
    assert.equal((await carrier.reconcile(work)).id, provider.build.id);
    auditTokenAvailable = false;
  }
  assert.equal(settled, provider.build.id);
  const auditReadsAfterAcknowledgement = auditReads;
  assert.equal((await carrier.releaseCapacity(work)).status, "outcome_unknown");
  assert.equal(terminalReceipt, undefined);
  providerPhase = { buildComplete: true, buildStatus: "SUCCEEDED", endTime: new Date(sentNotBefore),
    autoRetryConfig: { autoRetryNumber: 1 } };
  assert.equal((await carrier.releaseCapacity(work)).status, "outcome_unknown");
  delete providerPhase.autoRetryConfig;
  providerPhase.sourceVersion = "different";
  assert.equal((await carrier.releaseCapacity(work)).status, "outcome_unknown");
  assert.equal(terminalReceipt, undefined);
  delete providerPhase.sourceVersion;
  assert.deepEqual(await carrier.releaseCapacity(work), { status: "capacity_released", buildId: provider.build.id });
  assert.equal(terminalReceipt.status, "SUCCEEDED");
  assert.match(terminalReceipt.evidenceSha256, /^[a-f0-9]{64}$/);
  assert.equal(auditReads, auditReadsAfterAcknowledgement);
  assert.equal(f.calls.transport, 1);
}

test("the production carrier records an exact source, marks once, and recovers a lost provider response by readback", () => exerciseCarrier());
test("an acknowledged send releases its capacity from exact terminal readback without a CloudTrail token", () => exerciseCarrier({ responseLost: false }));
test("the production carrier withholds the signed request if the CodeBuild project changes before the wire call", () => exerciseCarrier({ driftAtWire: true }));
