import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createProductionStaticReleaseExecutor, prepareProductionStaticRelease } from "./production-static-release.mjs";
import { createProductionWebsiteAwsPorts } from "./production-website-aws.mjs";
import { createProductionWebsiteCarrier, createProductionWebsiteObserver } from "./production-website-carrier.mjs";
import { createProductionStaticWebsitePublisher, createProductionStaticWebsiteRetainedCheck, createProductionStaticWebsiteRollback,
  createProductionStaticWebsiteServingCheck,
  createProductionStaticWebsiteStager } from "./production-static-website-publisher.mjs";

const template = readFileSync(new URL("./production-https-edge.yaml", import.meta.url), "utf8");
const operationId = "a9719202-8180-4420-9f55-da357b3876ed";
const fromRevision = "1".repeat(64);
const toRevision = "2".repeat(64);
const scope = { organization: "310e7451-a68f-4cdb-8685-4bd805cce54b", project: "shop", application: "web", environment: "production" };
const target = { scope: { ...scope }, siteKey: "shop-web", hostname: "shop.customer.com",
  origin: "shop-releases.s3.us-east-2.amazonaws.com", distributionId: "EXAMPLERELEASE",
  stackId: "arn:aws:cloudformation:us-east-2:111122223333:stack/release/9b35a1d0-0660-4105-9edd-438a3b47ea20",
  templateDigest: createHash("sha256").update(template).digest("hex") };
const selection = { operationId, actor: "90dc0d3d-43a7-4848-a614-ac98fc6fb3ac", workId: "91b1d35a-97c3-4d8b-adfd-6d65e0727d2c",
  attempt: 1, action: "publish", scope, target, fromRevision, toRevision };
const freshClaim = () => ({ status: "fresh", cutoff: new Date(Date.now() + 60_000).toISOString() });
const stageReservation = () => ({ ...freshClaim(), status: "stage_reserved" });

test("rollback verifies the prior release's exact scoped inventory and versioned objects before use", async () => {
  const inventory = [{ path: "index.html", bytes: 2, sha256: createHash("sha256").update("ok").digest("hex") }];
  const revision = createHash("sha256").update(JSON.stringify(inventory)).digest("hex");
  const retained = { releaseId: operationId, revision, commit: "a".repeat(40), inventory };
  const rollback = { ...selection, action: "rollback", releaseId: retained.releaseId, toRevision: revision,
    source: { commit: retained.commit }, limits: { files: 2, bytes: 512 } };
  const response = { VersionId: "incumbent-version", ContentLength: 2,
    ChecksumSHA256: Buffer.from(inventory[0].sha256, "hex").toString("base64") };
  let release = retained;
  let object = response;
  let allowed = true;
  let heads = 0;
  let now = 100;
  const verify = createProductionStaticWebsiteRetainedCheck({
    clock: () => now,
    async readRelease(selected) { assert.deepEqual(selected, rollback); return release; },
    async requireCurrentRelease() { return allowed; },
    async headObject(request) {
      heads++;
      assert.deepEqual(request, { Bucket: "shop-releases", Key: `releases/${revision}/index.html`, ChecksumMode: "ENABLED" });
      return object;
    },
  });
  const signal = AbortSignal.timeout(2_000);
  const cutoff = 200;
  assert.equal(await verify(rollback, signal, cutoff), true);
  release = { ...retained, inventory: [{ ...inventory[0], path: "other.html" }] };
  assert.equal(await verify(rollback, signal, cutoff), false);
  release = { ...retained, commit: "b".repeat(40) };
  assert.equal(await verify(rollback, signal, cutoff), false);
  release = retained;
  allowed = false;
  assert.equal(await verify(rollback, signal, cutoff), false);
  assert.equal(heads, 1);
  allowed = true;
  now = cutoff;
  assert.equal(await verify(rollback, signal, cutoff), false);
  assert.equal(heads, 1);
  now = 100;
  object = { ...response, ChecksumSHA256: "other" };
  assert.equal(await verify(rollback, signal, cutoff), false);
  object = { ...response, VersionId: "null" };
  assert.equal(await verify(rollback, signal, cutoff), false);
});

function stack(revision = fromRevision) {
  return { StackId: target.stackId, StackStatus: "UPDATE_COMPLETE", Parameters: Object.entries({
    SiteKey: target.siteKey, CustomerHostname: target.hostname, TrafficMode: "live",
    WebsiteReleaseRevision: revision, HostedAccountAssetsRevision: "a".repeat(64),
  }).map(([ParameterKey, ParameterValue]) => ({ ParameterKey, ParameterValue })) };
}

function changeSet(request) {
  return { StackId: target.stackId, ChangeSetName: request.ChangeSetName, Status: "CREATE_COMPLETE", ExecutionStatus: "AVAILABLE",
    ChangeSetId: `arn:aws:cloudformation:us-east-2:111122223333:changeSet/${request.ChangeSetName}/2d0db35f-f520-4d9a-8e5f-7c7c39e1126e`,
    Changes: [{ Type: "Resource", ResourceChange: { Action: "Modify", LogicalResourceId: "Edge",
      PhysicalResourceId: target.distributionId, Replacement: "False", ResourceType: "AWS::CloudFront::Distribution",
      Scope: ["Properties"] } }], Parameters: structuredClone(request.Parameters) };
}

function distribution(revision) {
  return { Id: target.distributionId, DomainName: "d1exampletest.cloudfront.net", Status: "Deployed", DistributionConfig: {
    Enabled: true, Aliases: { Quantity: 1, Items: [target.hostname] }, DefaultCacheBehavior: { TargetOriginId: "release" },
    Origins: { Items: [{ Id: "release", DomainName: target.origin, OriginPath: `/releases/${revision}` }] },
  } };
}

test("production publish and rollback change only the immutable release parameter", () => {
  const first = prepareProductionStaticRelease(selection, { stack: stack(), template });
  const retry = prepareProductionStaticRelease(selection, { stack: stack(), template });
  assert.deepEqual(first.request, retry.request);
  assert.equal(first.request.UsePreviousTemplate, true);
  assert.deepEqual(first.request.Parameters.filter(item => !item.UsePreviousValue),
    [{ ParameterKey: "WebsiteReleaseRevision", ParameterValue: toRevision }]);
  assert.equal(first.verifyChangeSet(changeSet(first.request), template), true);

  const rollback = prepareProductionStaticRelease({ ...selection, action: "rollback", fromRevision: toRevision,
    toRevision: fromRevision, operationId: "13c85864-2e1a-4dd7-a113-5badf6234a78" }, { stack: stack(toRevision), template });
  assert.notEqual(rollback.request.ClientToken, first.request.ClientToken);
  assert.equal(rollback.verifyChangeSet(changeSet(rollback.request), template), true);
  assert.equal(rollback.edgeMatches(distribution(fromRevision), fromRevision), true);
});

test("stale or foreign releases cannot prepare an update", () => {
  assert.equal(prepareProductionStaticRelease(selection, { stack: stack(toRevision), template }), null);
  assert.equal(prepareProductionStaticRelease({ ...selection, scope: { ...scope, application: "other" } },
    { stack: stack(), template }), null);
  assert.equal(prepareProductionStaticRelease(selection, { stack: stack(), template: `${template}\n` }), null);
  assert.equal(prepareProductionStaticRelease(selection, { stack: { ...stack(), StackStatus: "UPDATE_IN_PROGRESS" }, template }), null);
});

test("the original four-parameter static stack is supported without opening verification stacks", () => {
  const legacy = stack();
  legacy.Parameters = legacy.Parameters.filter(item => !["TrafficMode", "HostedAccountAssetsRevision"].includes(item.ParameterKey));
  legacy.Parameters.push({ ParameterKey: "CertificateArn", ParameterValue: "existing" });
  const prepared = prepareProductionStaticRelease(selection, { stack: legacy, template });
  assert.equal(prepared.request.Parameters.length, 4);
  assert.equal(prepared.verifyChangeSet(changeSet(prepared.request), template), true);
  legacy.Parameters.push({ ParameterKey: "TrafficMode", ParameterValue: "verification" });
  assert.equal(prepareProductionStaticRelease(selection, { stack: legacy, template }), null);
});

test("an altered or incomplete change set cannot be accepted", () => {
  const prepared = prepareProductionStaticRelease(selection, { stack: stack(), template });
  for (const change of [
    candidate => { candidate.NextToken = "another-page"; },
    candidate => { candidate.ChangeSetId = candidate.ChangeSetId.replace("111122223333", "111122223334"); },
    candidate => { candidate.ExecutionStatus = "OBSOLETE"; },
    candidate => { candidate.Changes[0].ResourceChange.Replacement = "Conditional"; },
    candidate => { candidate.Changes.push({ Type: "Resource" }); },
    candidate => { candidate.Parameters.find(item => item.ParameterKey === "CustomerHostname").ParameterValue = "foreign.customer.com"; },
  ]) {
    const candidate = changeSet(prepared.request);
    change(candidate);
    assert.equal(prepared.verifyChangeSet(candidate, template), false);
  }
  assert.equal(prepared.verifyChangeSet(changeSet(prepared.request), `${template}\n`), false);
});

test("the deployed edge must serve the selected revision from the registered origin", () => {
  const prepared = prepareProductionStaticRelease(selection, { stack: stack(), template });
  assert.equal(prepared.edgeMatches(distribution(toRevision), toRevision), true);
  assert.equal(prepared.edgeMatches(distribution(fromRevision), toRevision), false);
  assert.equal(prepared.edgeMatches({ ...distribution(toRevision), Status: "InProgress" }, toRevision), false);
  const wrongBucket = distribution(toRevision);
  wrongBucket.DistributionConfig.Origins.Items[0].DomainName = "another-bucket.s3.us-east-2.amazonaws.com";
  assert.equal(prepared.edgeMatches(wrongBucket, toRevision), false);
});

test("the AWS publisher reopens a lost change-set creation on the registered site before the sole execution", async () => {
  const calls = [];
  let retained;
  let currentAuthority = false;
  let nativeClaim = false;
  const provider = createProductionWebsiteAwsPorts({ target,
    async requireCurrentRelease() { return currentAuthority; },
    async cloudFormation(action, request) {
      assert.equal(request.StackName, target.stackId);
      calls.push(action);
      if (action === "DescribeStacks") return { Stacks: [stack()] };
      if (action === "GetTemplate") return { TemplateBody: template };
      if (action === "DescribeChangeSet") {
        if (retained) return retained;
        throw Object.assign(new Error("not yet scheduled"), { name: "ChangeSetNotFound" });
      }
      if (action === "CreateChangeSet") {
        retained = changeSet(request);
        throw new Error("create acknowledgement lost");
      }
      assert.equal(action, "ExecuteChangeSet");
      assert.equal(request.ClientRequestToken, retained.ChangeSetName);
      assert.equal(nativeClaim, true);
      return {};
    },
    async cloudFront(action, { Id }) {
      assert.deepEqual([action, Id], ["GetDistribution", target.distributionId]);
      return { Distribution: distribution(fromRevision) };
    },
    async s3() { assert.fail("this transition should not write site bytes"); },
  });
  const signal = new AbortController().signal;
  const request = prepareProductionStaticRelease(selection, await provider.readCurrent(selection, signal)).request;
  assert.equal(await provider.ensureChangeSet(selection, request, signal), null);
  assert.equal(calls.includes("CreateChangeSet"), false);
  currentAuthority = true;
  assert.equal(await provider.ensureChangeSet({ ...selection, target: { ...target, distributionId: "EFOREIGN" } }, request, signal), null);
  assert.equal(await provider.ensureChangeSet(selection, request, signal), null);
  assert.equal(await provider.ensureChangeSet(selection, request, signal, async () => false), null);
  assert.equal(calls.includes("CreateChangeSet"), false);
  const id = await provider.ensureChangeSet(selection, request, signal, async () => true);
  assert.equal(id, await provider.ensureChangeSet(selection, request, signal));
  assert.equal(calls.filter(action => action === "CreateChangeSet").length, 1);
  const executeRelease = createProductionStaticReleaseExecutor({ ...provider,
    async readExecution() { return nativeClaim ? "prior" : "unclaimed"; },
    async claimExecution() { nativeClaim = true; return freshClaim(); },
  });
  assert.deepEqual(await executeRelease({ selection, changeSetId: id }, signal), { status: "accepted" });
  assert.deepEqual(await executeRelease({ selection, changeSetId: id }, signal), { status: "reconcile" });
  assert.equal(calls.filter(action => action === "ExecuteChangeSet").length, 1);
});

test("website asset storage requires the immutable prefix and the registered AWS account", async () => {
  const calls = [];
  const never = () => assert.fail("a website asset call must not reach an edge service");
  const storage = createProductionWebsiteAwsPorts({ target, requireCurrentRelease: never, cloudFormation: never, cloudFront: never,
    async s3(method, input) {
      calls.push({ method, ...input });
      if (method === "HeadObject") throw Object.assign(new Error("missing exact key"),
        { name: "NotFound", $metadata: { httpStatusCode: 404 } });
      return { VersionId: "retained" };
    },
  });
  const signal = new AbortController().signal;
  const object = { Bucket: "shop-releases", Key: `releases/${toRevision}/index.html` };
  const Body = Buffer.from("<!doctype html><title>Store</title>");
  const write = { ...object, Body, ContentType: "text/html; charset=utf-8", IfNoneMatch: "*", ServerSideEncryption: "AES256",
    ChecksumSHA256: createHash("sha256").update(Body).digest("base64") };
  assert.equal(await storage.headObject({ ...object, ChecksumMode: "ENABLED" }, signal), null);
  await assert.rejects(storage.headObject({ ...object, Bucket: "foreign-customer", ChecksumMode: "ENABLED" }, signal), /outside/);
  await assert.rejects(storage.putObject({ ...write, Key: "index.html" }, signal), /outside/);
  await assert.rejects(storage.putObject({ ...write, Body: Buffer.from("different bytes") }, signal), /checksummed/);
  const written = await storage.putObject({ ...write, ACL: "public-read" }, signal);
  assert.equal(written.VersionId, "retained");
  assert.equal(Object.hasOwn(calls[1], "ACL"), false);
  assert.deepEqual(calls.map(x => [x.method, x.Key, x.ExpectedBucketOwner]),
    [["HeadObject", object.Key, "111122223333"], ["PutObject", object.Key, "111122223333"]]);
});

test("provider observation attributes only the latest stack and distribution update to the claimed send", async () => {
  const token = `paige-release-${operationId}`;
  const id = changeSet({ ChangeSetName: token }).ChangeSetId;
  const root = { StackId: target.stackId, ResourceType: "AWS::CloudFormation::Stack", PhysicalResourceId: target.stackId,
    ResourceStatus: "UPDATE_COMPLETE", ClientRequestToken: token, EventId: "root-complete" };
  const edge = { StackId: target.stackId, ResourceType: "AWS::CloudFront::Distribution", LogicalResourceId: "Edge",
    PhysicalResourceId: target.distributionId, ResourceStatus: "UPDATE_COMPLETE", ClientRequestToken: token, EventId: "edge-complete" };
  let events;
  const never = () => assert.fail("the observer has one bounded read path");
  const provider = createProductionWebsiteAwsPorts({ target, s3: never, cloudFront: never, requireCurrentRelease: never,
    async cloudFormation(method, args) {
      assert.deepEqual([method, args], ["DescribeStackEvents", { StackName: target.stackId }]);
      return { StackEvents: events };
    },
  });
  const signal = new AbortController().signal;
  const verify = () => provider.observeExecution(selection, id, signal);
  events = [root, edge];
  assert.equal(await verify(), true);
  events = [root, { ...edge, ClientRequestToken: "manual-update" }, edge];
  assert.equal(await verify(), false);
  events = [{ ...root, ResourceStatus: "UPDATE_ROLLBACK_COMPLETE" }, root, edge];
  assert.equal(await verify(), false);
  events = [root, { ...edge, StackId: "different" }];
  assert.equal(await verify(), false);
});

test("the fixed executor sends once across a lost acknowledgement and a fresh worker", async () => {
  const inspected = changeSet(prepareProductionStaticRelease(selection, { stack: stack(), template }).request);
  let retained;
  const effects = [];
  const ports = {
    readExecution: async request => retained?.changeSetId === request.changeSetId ? "prior" : "unclaimed",
    readCurrent: async () => {
      assert.equal(Boolean(retained), false, "replay is resolved before rereading the serving revision");
      return { stack: stack(), template, distribution: distribution(fromRevision) };
    },
    readChangeSet: async () => ({ changeSet: inspected, template }),
    claimExecution: async record => {
      if (retained) {
        assert.deepEqual(record, retained);
        return { status: "prior" };
      }
      retained = record;
      return freshClaim();
    },
    execute: async request => { effects.push(request); throw new Error("acknowledgement lost"); },
  };
  const input = { selection, changeSetId: inspected.ChangeSetId };
  assert.deepEqual(await createProductionStaticReleaseExecutor(ports)(input, new AbortController().signal), { status: "reconcile" });
  assert.deepEqual(effects, [{ ChangeSetName: inspected.ChangeSetId, StackName: target.stackId,
    ClientRequestToken: `paige-release-${operationId}`, DisableRollback: false }]);

  const executorModule = JSON.stringify(new URL("./production-static-release.mjs", import.meta.url).href);
  const restarted = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { readFileSync } from "node:fs";
    import { isDeepStrictEqual } from "node:util";
    import { createProductionStaticReleaseExecutor } from ${executorModule};

    const { retained, input } = JSON.parse(readFileSync(0, "utf8"));
    let unexpectedCalls = 0;
    const unexpected = async () => { unexpectedCalls++; throw new Error("Recovery may only read the claimed Work"); };
    const resume = createProductionStaticReleaseExecutor({
      readExecution: async request => isDeepStrictEqual(request.selection, retained.selection) &&
        request.changeSetId === retained.changeSetId ? "prior" : null,
      readCurrent: unexpected, readChangeSet: unexpected, claimExecution: unexpected, execute: unexpected,
    });
    const signal = new AbortController().signal;
    const result = await resume(input, signal);
    const foreignAttempt = await resume({ ...input, selection: { ...input.selection, attempt: input.selection.attempt + 1 } }, signal);
    console.log(JSON.stringify({ result, foreignAttempt, unexpectedCalls }));
  `], { input: JSON.stringify({ retained, input }), encoding: "utf8", timeout: 10_000, windowsHide: true });
  assert.equal(restarted.status, 0, restarted.error?.message ?? restarted.stderr);
  assert.deepEqual(JSON.parse(restarted.stdout), {
    result: { status: "reconcile" }, foreignAttempt: { status: "unavailable" }, unexpectedCalls: 0,
  });
});

test("the fixed executor asks the current journal only for an exact deployed source and qualified plan", async () => {
  const inspected = changeSet(prepareProductionStaticRelease(selection, { stack: stack(), template }).request);
  let current = distribution(toRevision);
  let claims = 0;
  const executeRelease = createProductionStaticReleaseExecutor({
    readExecution: async () => "unclaimed",
    readCurrent: async () => ({ stack: stack(), template, distribution: current }),
    readChangeSet: async () => ({ changeSet: inspected, template }),
    claimExecution: async () => { claims++; return { status: "withdrawn" }; },
    execute: async () => { assert.fail("a stale or revoked operation cannot execute"); },
  });
  const signal = new AbortController().signal;
  assert.deepEqual(await executeRelease({ selection: { ...selection, actor: undefined }, changeSetId: inspected.ChangeSetId }, signal),
    { status: "unavailable" });
  assert.deepEqual(await executeRelease({ selection, changeSetId: inspected.ChangeSetId }, signal), { status: "stale" });
  current = distribution(fromRevision);
  assert.deepEqual(await executeRelease({ selection, changeSetId: inspected.ChangeSetId + "0" }, signal), { status: "unavailable" });
  assert.equal(claims, 0);
  assert.deepEqual(await executeRelease({ selection, changeSetId: inspected.ChangeSetId }, signal), { status: "unavailable" });
  assert.equal(claims, 1);
});

test("committed claim with no live transport window reconciles without a provider send", async () => {
  const inspected = changeSet(prepareProductionStaticRelease(selection, { stack: stack(), template }).request);
  const now = Date.parse("2026-12-13T20:00:00Z");
  let cutoff;
  let sends = 0;
  const executeRelease = createProductionStaticReleaseExecutor({
    clock: () => now,
    readExecution: async () => "unclaimed",
    readCurrent: async () => ({ stack: stack(), template, distribution: distribution(fromRevision) }),
    readChangeSet: async () => ({ changeSet: inspected, template }),
    claimExecution: async () => ({ status: "fresh", cutoff }),
    execute: async (_, __, confirmedCutoff) => { assert.equal(confirmedCutoff, now + 5000); sends++; },
  });
  const signal = new AbortController().signal;
  for (cutoff of [undefined, "2026-12-13T20:00:00", "2026-12-13T19:59:59+00:00", "2026-12-13T20:00:00Z"]) {
    assert.deepEqual(await executeRelease({ selection, changeSetId: inspected.ChangeSetId }, signal), { status: "reconcile" });
  }
  assert.equal(sends, 0);
  cutoff = "2026-12-13T20:00:05+00:00";
  assert.deepEqual(await executeRelease({ selection, changeSetId: inspected.ChangeSetId }, signal), { status: "accepted" });
  assert.equal(sends, 1);
});

test("an enrolled website publishes its exact attested package once, then reconciles the same Work", async () => {
  const body = Buffer.from("<!doctype html><title>Customer storefront</title>");
  const sha256 = createHash("sha256").update(body).digest("hex");
  const revision = createHash("sha256").update(JSON.stringify([{ path: "index.html", bytes: body.length, sha256 }])).digest("hex");
  const source = { repositoryId: "902", ref: "refs/heads/customer-release", commit: "b".repeat(40),
    workflowId: "31", runId: "50", runAttempt: "2" };
  const artifact = { id: "9", sha256: "c".repeat(64) };
  const held = { ...selection, toRevision: revision, source, artifact, limits: { files: 2, bytes: 1024 } };
  const providerObjects = new Map();
  let durable = false;
  let withdrawn = false;
  let writes = 0;
  let executions = 0;
  let staged;
  let downloads = 0;
  let mayReserve = false;
  const policyRevision = "436c0da4-c71f-40d9-ae46-f58718bdaa51";
  const gate = { ...held, status: "current", policyRevision, mode: "manual", paused: false,
    requiredChecks: ["Smoke test"], checks: [] };
  let prepared;
  const requireCurrentRelease = async candidate => candidate.scope.organization === scope.organization && !withdrawn;
  const stageObjects = createProductionStaticWebsiteStager({ requireCurrentRelease,
    async headObject({ Bucket, Key }) {
      assert.equal(Bucket, "shop-releases");
      return providerObjects.get(Key) ?? null;
    },
    async putObject(request) {
      writes++;
      assert.equal(request.IfNoneMatch, "*");
      assert.deepEqual(request.Body, body);
      assert.equal(request.Key, `releases/${revision}/index.html`);
      providerObjects.set(request.Key, { VersionId: "retained-object-version", ContentType: request.ContentType,
        ContentLength: body.length, ChecksumSHA256: request.ChecksumSHA256 });
      throw new Error("upload acknowledgement lost");
    },
  });
  let files;
  let observedArtifact;
  const publisher = createProductionStaticWebsitePublisher({ requireCurrentRelease, stageObjects,
    async readAdmittedWork() { return durable ? { status: "reconcile" } : { status: "current", selection: held, policyRevision }; },
    async reserveStage() { return mayReserve ? stageReservation() : null; },
    async readStagedRelease() { return staged ?? { status: "absent" }; },
    async recordStagedRelease(candidate, receipt) {
      assert.deepEqual(receipt, { inventory: [{ path: "index.html", bytes: body.length, sha256 }],
        versions: [{ path: "index.html", versionId: "retained-object-version" }] });
      staged = { ...candidate, ...receipt, status: "staged" };
      return true;
    },
    async readPromotionGate() { return gate; },
    async readVerifiedPackage(selectedRun, selectedArtifact) {
      downloads++;
      assert.deepEqual(selectedRun, source);
      assert.deepEqual(selectedArtifact, artifact);
      return { source, artifact: observedArtifact ?? artifact, files: files ?? [{ path: "index.html", bytes: body }] };
    },
    async readCurrent() { return { stack: stack(), template, distribution: distribution(fromRevision) }; },
    async ensureChangeSet(candidate, request) {
      assert.equal(candidate.workId, selection.workId);
      assert.equal(providerObjects.size, 1);
      prepared = changeSet(request);
      return prepared.ChangeSetId;
    },
    async readChangeSet() { return { changeSet: prepared, template }; },
    async readExecution() { return durable ? "prior" : "unclaimed"; },
    async claimExecution({ selection: candidate, promotion }) {
      if (!await requireCurrentRelease(candidate)) return "withdrawn";
      assert.equal(promotion.policyRevision, policyRevision);
      assert.equal(promotion.approvalId, gate.githubPromotion.id);
      assert.equal(promotion.resumeAutomatic, true);
      durable = true;
      return freshClaim();
    },
    async execute() { executions++; throw new Error("edge acknowledgement lost"); },
  });

  const pointer = { workId: selection.workId, attempt: selection.attempt };
  const signal = new AbortController().signal;
  assert.deepEqual(await publisher(pointer, signal), { status: "unavailable" });
  assert.equal(downloads, 0);
  assert.equal(writes, 0);
  mayReserve = true;
  observedArtifact = { ...artifact, id: "8" };
  assert.deepEqual(await publisher(pointer, signal), { status: "unavailable" });
  observedArtifact = null;
  files = [{ path: "index.html", bytes: body }, { path: "signup.html", bytes: body }];
  assert.deepEqual(await publisher(pointer, signal), { status: "unavailable" });
  files = null;
  withdrawn = true;
  assert.deepEqual(await publisher(pointer, signal), { status: "unavailable" });
  assert.equal(writes, 0);
  withdrawn = false;
  assert.deepEqual(await publisher(pointer, signal), { status: "waiting_for_checks" });
  const previousDownloads = downloads;
  gate.checks = [{ name: "Smoke test", status: "failed" }];
  assert.deepEqual(await publisher(pointer, signal), { status: "checks_failed" });
  gate.checks = [{ name: "Smoke test", status: "passed" }];
  assert.deepEqual(await publisher(pointer, signal), { status: "awaiting_promotion" });
  gate.mode = "automatic";
  gate.paused = true;
  assert.deepEqual(await publisher(pointer, signal), { status: "promotion_paused" });
  gate.githubPromotion = { ...held, id: "436c0da4-c71f-40d9-ae46-f58718bdaa52", policyRevision, commit: "e".repeat(40) };
  assert.deepEqual(await publisher(pointer, signal), { status: "promotion_paused" });
  assert.equal(executions, 0);
  gate.githubPromotion.commit = source.commit;
  assert.deepEqual(await publisher(pointer, signal), { status: "reconcile" });
  assert.deepEqual(await publisher(pointer, signal), { status: "reconcile" });
  assert.equal(downloads, previousDownloads);
  assert.equal(writes, 1);
  assert.equal(executions, 1);
});

test("staging requires live reservation before a HEAD, PUT, or lost-response HEAD", async () => {
  const object = { key: "releases/current/index.html", body: Buffer.from("fixture"),
    contentType: "text/html", sha256: "a".repeat(64) };
  const signal = new AbortController().signal;
  let time = 100;
  let authorityChecks = 0;
  let reads = 0;
  let writes = 0;
  const stage = createProductionStaticWebsiteStager({ clock: () => time,
    async requireCurrentRelease() { authorityChecks++; return true; },
    async headObject() { reads++; return null; },
    async putObject() { writes++; time = 200; throw new Error("acknowledgement lost"); },
  });

  assert.deepEqual(await stage(selection, [object], signal, undefined), { status: "unavailable" });
  assert.deepEqual([reads, writes, authorityChecks], [0, 0, 0]);
  assert.deepEqual(await stage(selection, [object], signal, 200), { status: "reconcile" });
  assert.deepEqual([reads, writes, authorityChecks], [1, 1, 2]);
  assert.deepEqual(await stage(selection, [object], signal, 200), { status: "unavailable" });
  assert.deepEqual([reads, writes, authorityChecks], [1, 1, 2]);
});

test("rollback reuses only the qualified retained release and pauses automatic promotion at its claim", async () => {
  const policyRevision = "436c0da4-c71f-40d9-ae46-f58718bdaa51";
  const qualified = { ...selection, action: "rollback", releaseId: "ab4c1180-f992-4044-bcd2-74fd94fd376d" };
  let retained = false;
  let inspected;
  let prior = false;
  let sent = 0;
  let reservation;
  let preflights = 0;
  const rollback = createProductionStaticWebsiteRollback({
    async readAdmittedRollback() { return prior ? { status: "reconcile" } : { status: "current", selection: qualified, policyRevision }; },
    async reserveRollback(selected) { assert.deepEqual(selected, qualified); return reservation; },
    async verifyRetainedWebsite() { return retained; },
    async requireCurrentRelease() { return true; },
    async readCurrent() { preflights++; return { stack: stack(), template, distribution: distribution(fromRevision) }; },
    async ensureChangeSet(_, request) { inspected = changeSet(request); return inspected.ChangeSetId; },
    async readChangeSet() { return { changeSet: inspected, template }; },
    async readExecution() { return "unclaimed"; },
    async claimExecution({ promotion }) {
      assert.deepEqual(promotion, { policyRevision, pauseAutomatic: true });
      prior = true;
      return freshClaim();
    },
    async execute() { sent++; },
  });
  const signal = new AbortController().signal;
  const pointer = { workId: selection.workId, attempt: selection.attempt };
  assert.deepEqual(await rollback(pointer, signal), { status: "unavailable" });
  reservation = { status: "rollback_reserved", cutoff: new Date(Date.now() - 1000).toISOString() };
  assert.deepEqual(await rollback(pointer, signal), { status: "unavailable" });
  assert.equal(preflights, 0);
  reservation = { status: "rollback_reserved", cutoff: new Date(Date.now() + 60_000).toISOString() };
  assert.deepEqual(await rollback(pointer, signal), { status: "unavailable" });
  retained = true;
  assert.deepEqual(await rollback(pointer, signal), { status: "accepted" });
  assert.deepEqual(await rollback(pointer, signal), { status: "reconcile" });
  assert.equal(sent, 1);
});

test("an automatic production release with current checks sends without a manual handoff", async () => {
  const policyRevision = "436c0da4-c71f-40d9-ae46-f58718bdaa51";
  const inventory = [{ path: "index.html", bytes: 7, sha256: "a".repeat(64) }];
  const revision = createHash("sha256").update(JSON.stringify(inventory)).digest("hex");
  const release = { ...selection, toRevision: revision, source: { repositoryId: "902", ref: "refs/heads/customer-release", commit: "b".repeat(40),
    workflowId: "31", runId: "50", runAttempt: "1" }, artifact: { id: "9", sha256: "c".repeat(64) } };
  let inspected;
  let policyMatches = false;
  let effects = 0;
  let versionId = "null";
  const publish = createProductionStaticWebsitePublisher({
    async readAdmittedWork() { return { status: "current", selection: release, policyRevision }; },
    async reserveStage() { return stageReservation(); },
    async readStagedRelease() { return { ...release, status: "staged", inventory, versions: [{ path: "index.html", versionId }] }; },
    async readVerifiedPackage() { assert.fail("do not rebuild an already staged production release"); },
    async stageObjects() { assert.fail("do not rewrite an already staged release"); },
    async recordStagedRelease() { assert.fail("do not duplicate the staging receipt"); },
    async readPromotionGate() { return { ...release, status: "current", policyRevision, mode: "automatic", paused: false,
      requiredChecks: ["Smoke test"], checks: [{ name: "Smoke test", status: "passed" }] }; },
    async requireCurrentRelease() { return true; },
    async readCurrent() { return { stack: stack(), template, distribution: distribution(fromRevision) }; },
    async ensureChangeSet(_, request) { inspected = changeSet(request); return inspected.ChangeSetId; },
    async readChangeSet() { return { changeSet: inspected, template }; },
    async readExecution() { return "unclaimed"; },
    async claimExecution({ promotion }) {
      assert.deepEqual(promotion, { status: "ready", policyRevision, approvalId: null, resumeAutomatic: false });
      return policyMatches ? freshClaim() : { status: "withdrawn" };
    },
    async execute() { effects++; },
  });
  const pointer = { workId: selection.workId, attempt: selection.attempt };
  const signal = new AbortController().signal;
  assert.deepEqual(await publish(pointer, signal), { status: "reconcile" });
  assert.equal(effects, 0);
  versionId = "fixture-version";
  assert.deepEqual(await publish(pointer, signal), { status: "unavailable" });
  assert.equal(effects, 0);
  policyMatches = true;
  assert.deepEqual(await publish(pointer, signal), { status: "accepted" });
  assert.equal(effects, 1);
});

test("a deployment is live only when the canonical HTTPS content matches the retained GitHub release", async () => {
  const inventory = [{ path: "index.html", bytes: 300, sha256: "a".repeat(64) }];
  const revision = createHash("sha256").update(JSON.stringify(inventory)).digest("hex");
  const candidate = { ...selection, toRevision: revision, source: { commit: "b".repeat(40), runId: "50", runAttempt: "2" },
    artifact: { id: "9", sha256: "c".repeat(64) } };
  let observed = "d".repeat(64);
  let providerConfirmed = false;
  let movedDuringRead = false;
  let recorded;
  const confirm = createProductionStaticWebsiteServingCheck({
    async readRetainedRelease() { return { status: "claimed", changeSetId: "held-change-set", selection: candidate, inventory }; },
    async readCurrent() { return { stack: stack(revision), template, distribution: distribution(revision) }; },
    async observeExecution(selected, changeSetId) {
      assert.deepEqual(selected, candidate);
      assert.equal(changeSetId, "held-change-set");
      return providerConfirmed;
    },
    async observePublicFiles(query) {
      assert.deepEqual(query, { hostname: target.hostname, distributionHostname: "d1exampletest.cloudfront.net",
        files: [{ path: "/", bytes: 300 }] });
      if (movedDuringRead) providerConfirmed = false;
      return { hostname: target.hostname, files: [{ url: `https://${target.hostname}/`, status: 200,
        bytes: 300, sha256: observed }] };
    },
    async recordServing(_, receipt) { recorded = receipt; return true; },
  });
  const pointer = { workId: selection.workId, attempt: selection.attempt };
  const signal = new AbortController().signal;
  assert.deepEqual(await confirm(pointer, signal), { status: "unconfirmed" });
  assert.equal(recorded, undefined);
  providerConfirmed = true;
  assert.deepEqual(await confirm(pointer, signal), { status: "unconfirmed" });
  observed = inventory[0].sha256;
  movedDuringRead = true;
  assert.deepEqual(await confirm(pointer, signal), { status: "unconfirmed" });
  movedDuringRead = false;
  providerConfirmed = true;
  assert.deepEqual(await confirm(pointer, signal), { status: "live", receipt: recorded });
  assert.equal(recorded.servingRevision, revision);
  assert.equal(recorded.releaseId, selection.operationId);
  assert.equal(recorded.rollbackRevision, fromRevision);
  assert.equal(recorded.githubRunId, "50");
});

test("the connected website carrier reopens one send and settles only through its independent observer", async () => {
  const body = Buffer.from("ok");
  const inventory = [{ path: "index.html", bytes: body.length, sha256: createHash("sha256").update(body).digest("hex") }];
  const revision = createHash("sha256").update(JSON.stringify(inventory)).digest("hex");
  const source = { repositoryId: "12", ref: "refs/heads/main", commit: "d".repeat(40), workflowId: "8", runId: "45", runAttempt: "1" };
  const release = { ...selection, toRevision: revision, source, artifact: { id: "90", sha256: "f".repeat(64) },
    limits: { files: 2, bytes: 1024 } };
  let change;
  let journal;
  let serving;
  let sends = 0;
  let observed = false;
  let staged = null;
  let object;
  let downloads = 0;
  let stagedWrites = 0;
  const never = () => assert.fail("unexpected carrier effect");
  async function readStack(method) {
    if (method === "DescribeStacks") return { Stacks: [stack(sends ? revision : fromRevision)] };
    if (method === "GetTemplate") return { TemplateBody: template };
    assert.equal(method, "DescribeStackEvents");
    if (!observed) return { StackEvents: [] };
    const event = { StackId: target.stackId, ClientRequestToken: change.ChangeSetName, ResourceStatus: "UPDATE_COMPLETE" };
    return { StackEvents: [{ ...event, ResourceType: "AWS::CloudFormation::Stack", PhysicalResourceId: target.stackId, EventId: "root" },
      { ...event, ResourceType: "AWS::CloudFront::Distribution", LogicalResourceId: "Edge", PhysicalResourceId: target.distributionId,
        EventId: "edge" }] };
  }
  const observer = createProductionWebsiteObserver({ target, cloudFormation: readStack,
    async cloudFront() { return { Distribution: distribution(sends ? revision : fromRevision) }; },
    async queryObserver(sql, args) {
      assert.equal(args.tenant, scope.organization);
      assert.equal(args.work, selection.workId);
      if (sql.includes("read_github_production_website_observer_effect_v1")) return journal;
      assert.match(sql, /record_github_production_website_observer_serving_v1/);
      assert.equal(args.project, scope.project);
      assert.equal(args.application, scope.application);
      serving = JSON.parse(args.receipt);
      return true;
    },
    async observePublicFiles() { return { hostname: target.hostname,
      files: [{ url: `https://${target.hostname}/`, status: 200, ...inventory[0] }] }; },
  });
  let executionRead;
  let claims = 0;
  const service = createProductionWebsiteCarrier({ target,
    job: { scope, operationId, workId: selection.workId, attempt: selection.attempt },
    async queryPublisher(sql, args) {
      assert.equal(args.tenant, scope.organization);
      assert.equal(args.work, selection.workId);
      if (sql.includes("access_github_production_website_publisher_staged_receipt_v1")) {
        assert.deepEqual(JSON.parse(args.selection), release);
        if (args.mode === "read") {
          assert.equal(args.versions, null);
          return staged;
        }
        assert.equal(args.mode, "record");
        const versions = JSON.parse(args.versions);
        assert.deepEqual(versions, [{ path: "index.html", versionId: "fixture-version" }]);
        stagedWrites++;
        const { operationId, workId, attempt, scope, fromRevision, toRevision, artifact } = release;
        staged = { status: "staged", operationId, workId, attempt, scope, fromRevision, toRevision, artifact, inventory, versions };
        return { status: "recorded" };
      }
      assert.match(sql, /private.run_github_production_website_publisher_v1/);
      const value = JSON.parse(args.arguments);
      if (args.mode === "read_publish") return journal ? { status: "reconcile" } : { status: "current", selection: release,
        policyRevision: "436c0da4-c71f-40d9-ae46-f58718bdaa51" };
      assert.deepEqual(value.selection, release);
      if (args.mode === "reserve_stage") return stageReservation();
      if (args.mode === "current") return { status: "current" };
      if (args.mode === "read_promotion") return { ...release, status: "current",
        policyRevision: "436c0da4-c71f-40d9-ae46-f58718bdaa51", mode: "automatic", paused: false,
        requiredChecks: ["CI"], checks: [{ name: "CI", status: "passed" }] };
      assert.equal(value.changeSetId, change.ChangeSetId);
      if (args.mode === "read_execution") return executionRead;
      assert.equal(args.mode, "claim");
      assert.deepEqual(Object.keys(value), ["selection", "changeSetId", "promotion"]);
      claims++;
      journal = { status: "claimed", selection: release, inventory, changeSetId: value.changeSetId };
      return freshClaim();
    },
    verifyRetainedWebsite: never,
    async readVerifiedPackage() {
      downloads++;
      return { source, artifact: release.artifact, files: [{ path: "index.html", bytes: body }] };
    },
    async s3(method, request) {
      if (method === "HeadObject") {
        if (!object) throw Object.assign(new Error("Missing object"), { name: "NotFound", $metadata: { httpStatusCode: 404 } });
        return object;
      }
      assert.equal(method, "PutObject");
      assert.equal(object, undefined);
      object = { VersionId: "fixture-version", ContentType: request.ContentType, ContentLength: body.length,
        ChecksumSHA256: request.ChecksumSHA256 };
    },
    async cloudFormation(method, request) {
      if (method === "DescribeChangeSet") return change;
      if (method === "CreateChangeSet") { change = changeSet(request); return {}; }
      if (method === "ExecuteChangeSet") { sends++; throw new Error("Response lost"); }
      assert.notEqual(method, "DescribeStackEvents");
      return readStack(method);
    },
    async cloudFront() { return { Distribution: distribution(sends ? revision : fromRevision) }; },
  });
  const signal = new AbortController().signal;
  const pointer = { workId: selection.workId, attempt: 1 };
  assert.deepEqual(Object.keys(observer), ["observe"]);
  assert.deepEqual(Object.keys(service), ["publish", "rollback"]);
  assert.deepEqual(await service.publish(pointer, signal), { status: "reconcile" });
  assert.equal(downloads, 0);
  staged = { status: "absent" };
  assert.deepEqual(await service.publish(pointer, signal), { status: "unavailable" });
  assert.equal(stagedWrites, 1);
  assert.equal(claims, 0);
  const exact = staged;
  staged = { ...exact, fromRevision: undefined };
  assert.deepEqual(await service.publish(pointer, signal), { status: "reconcile" });
  assert.equal(claims, 0);
  staged = exact;
  executionRead = { status: "unclaimed" };
  assert.deepEqual(await service.publish(pointer, signal), { status: "reconcile" });
  assert.deepEqual(await service.publish(pointer, signal), { status: "reconcile" });
  assert.equal(sends, 1);
  assert.equal(downloads, 1);
  assert.equal(stagedWrites, 1);
  assert.deepEqual(await observer.observe(pointer, signal), { status: "unconfirmed" });
  observed = true;
  assert.deepEqual(await observer.observe(pointer, signal), { status: "live", receipt: serving });
  assert.equal(serving.commit, source.commit);
  assert.equal(serving.hostname, target.hostname);
});
