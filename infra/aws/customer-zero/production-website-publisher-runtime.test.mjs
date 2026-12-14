import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createProductionWebsitePublisherRuntime } from "./production-website-publisher-runtime.mjs";

const account = "111122223333";
const functionArn = `arn:aws:lambda:us-east-2:${account}:function:paige-cloud-production-website-publisher:7`;
const clusterArn = `arn:aws:rds:us-east-2:${account}:cluster:cloud-primary`;
const credentialArn = `arn:aws:secretsmanager:us-east-2:${account}:secret:paige-cloud/github-production-website-publisher-A1b2C3`;
const config = { functionArn, clusterArn, credentialArn };
const scope = { organization: "310e7451-a68f-4cdb-8685-4bd805cce54b", project: "shop", application: "web", environment: "production" };
const pointer = { scope, operationId: "a9719202-8180-4420-9f55-da357b3876ed", workId: "91b1d35a-97c3-4d8b-adfd-6d65e0727d2c" };
const target = { scope, hostname: "shop.example.com", distributionId: "EXAMPLERELEASE",
  origin: "shop-releases.s3.us-east-2.amazonaws.com", stackId: `arn:aws:cloudformation:us-east-2:${account}:stack/release/9b35a1d0-0660-4105-9edd-438a3b47ea20` };
const event = { contract: "paige.cloud.production-website-work.v1", pointer };
const context = { invokedFunctionArn: functionArn, functionVersion: "7", getRemainingTimeInMillis: () => 59_000 };
const closed = async () => assert.fail("invalid or ineligible requests must not reach a release provider");
const ports = { executeStatement: closed, cloudFormation: closed, cloudFront: closed, s3: closed,
  releaseEvidence: { readPolicy: closed, openEvidenceReader: closed, verifyAttemptUpload: closed } };
const result = value => ({ records: [[value === null ? { isNull: true } : { stringValue: JSON.stringify(value) }]] });

test("production publisher confines its credential, immutable name and invocation", async () => {
  for (const invalid of [{ credentialArn: credentialArn.replace("publisher", "observer") },
    { credentialArn: credentialArn.replace(account, "222233334444") }, { functionArn: functionArn.replace(":7", ":latest") }]) {
    assert.throws(() => createProductionWebsitePublisherRuntime({ ...config, ...invalid }, ports), /publisher configuration/);
  }
  const worker = createProductionWebsitePublisherRuntime(config, ports);
  await assert.rejects(worker(event, { ...context, functionVersion: "8" }), /Invalid protected website job/);
  await assert.rejects(worker({ ...event, pointer: { ...pointer, attempt: 99 } }, context), /Invalid protected website job/);
});

test("production publisher binds the original Work attempt and fails closed without admission", async () => {
  const queries = [];
  let state = { ...pointer, target, action: "publish", attempt: 3, state: "ready" };
  const worker = createProductionWebsitePublisherRuntime(config, { ...ports,
    async executeStatement(input, signal) {
      queries.push(input);
      assert.deepEqual({ cluster: input.resourceArn, credential: input.secretArn, database: input.database },
        { cluster: clusterArn, credential: credentialArn, database: "paige_cloud" });
      assert.equal(Object.hasOwn(input, "transactionId"), false);
      assert.equal(signal.aborted, false);
      if (input.sql.includes("read_github_production_website_publisher_job_v1")) return result(state);
      assert.match(input.sql, /private.run_github_production_website_publisher_v1/);
      return result(null);
    },
  });
  assert.deepEqual(await worker(event, context), { status: "unavailable" });
  assert.deepEqual(Object.fromEntries(queries[1].parameters.map(parameter => [parameter.name, parameter.value])), {
    mode: { stringValue: "read_publish" }, tenant: { stringValue: scope.organization }, project: { stringValue: scope.project },
    application: { stringValue: scope.application }, operation: { stringValue: pointer.operationId },
    work: { stringValue: pointer.workId }, attempt: { longValue: 3 }, arguments: { stringValue: "{}" },
  });
  state = { ...state, state: "observing" };
  assert.deepEqual(await worker(event, context), { status: "observing" });
  state = { ...state, target: { ...target, stackId: target.stackId.replace(account, "222233334444") }, state: "ready" };
  await assert.rejects(worker(event, context), /outcome unconfirmed/);
  assert.equal(queries.length, 4);
});

test("the managed worker sends the exact rollback selection to native reservation before opening any provider port", async () => {
  const selected = { ...pointer, target, action: "rollback", attempt: 3,
    releaseId: "70adaf0b-adfa-48b0-b40e-661df02b54aa" };
  const calls = [];
  const worker = createProductionWebsitePublisherRuntime(config, { ...ports,
    async executeStatement(input) {
      if (input.sql.includes("read_github_production_website_publisher_job_v1")) {
        return result({ ...pointer, target, state: "ready", action: "rollback", attempt: 3 });
      }
      const parameters = Object.fromEntries(input.parameters.map(({ name, value }) => [name, value]));
      assert.deepEqual(parameters.work, { stringValue: pointer.workId });
      assert.deepEqual(parameters.attempt, { longValue: 3 });
      calls.push(parameters.mode.stringValue);
      if (parameters.mode.stringValue === "read_rollback") {
        return result({ status: "current", selection: selected, policyRevision: pointer.operationId });
      }
      assert.deepEqual(parameters.arguments, { stringValue: JSON.stringify({ selection: selected }) });
      return result(null);
    },
  });
  assert.deepEqual(await worker(event, context), { status: "unavailable" });
  assert.deepEqual(calls, ["read_rollback", "reserve_rollback"]);
});

test("the production worker reads a large native staged receipt as JSON, keeping SQL NULL distinct from absence", async () => {
  const hash = value => createHash("sha256").update(value).digest("hex");
  const template = "AWSTemplateFormatVersion: '2010-09-09'\n";
  const registered = { ...target, siteKey: "test-site", templateDigest: hash(template) };
  const inventory = Array.from({ length: 700 }, (_, index) => ({
    path: `page-${String(index).padStart(3, "0")}.html`, bytes: 16, sha256: "d".repeat(64),
  }));
  const versions = inventory.map(({ path }) => ({ path, versionId: "retained-version-" + "x".repeat(80) }));
  const release = { ...pointer, target: registered, attempt: 3, action: "publish",
    fromRevision: "a".repeat(64), toRevision: hash(JSON.stringify(inventory)),
    source: { repositoryId: "21", ref: "refs/heads/main", commit: "b".repeat(40), workflowId: "7", runId: "3", runAttempt: "1" },
    artifact: { id: "5", sha256: "c".repeat(64) }, limits: { files: 701, bytes: 20_000 } };
  const base = { status: "staged", scope, operationId: pointer.operationId, workId: pointer.workId, attempt: 3,
    fromRevision: release.fromRevision, toRevision: release.toRevision, artifact: release.artifact, inventory, versions };
  let receipt = null;
  let checks = 0;
  let promotion = null;
  assert.ok(Buffer.byteLength(JSON.stringify(base)) > 64 * 1024);
  const worker = createProductionWebsitePublisherRuntime(config, { ...ports,
    async executeStatement(request) {
      const parameters = Object.fromEntries(request.parameters.map(({ name, value }) => [name, value]));
      if (request.sql.includes("read_github_production_website_publisher_job_v1")) {
        return result({ ...pointer, target: registered, action: "publish", attempt: 3, state: "ready" });
      }
      if (request.sql.includes("access_github_production_website_publisher_staged_receipt_v1")) {
        assert.equal(request.formatRecordsAs, "JSON");
        assert.deepEqual(parameters.mode, { stringValue: "read" });
        assert.deepEqual(parameters.versions, { isNull: true });
        assert.deepEqual(JSON.parse(parameters.selection.stringValue), release);
        assert.equal("transactionId" in request, false);
        return { formattedRecords: JSON.stringify([{ receipt: receipt === null ? null : JSON.stringify(receipt) }]) };
      }
      assert.equal(request.formatRecordsAs, undefined);
      if (parameters.mode.stringValue === "read_publish") {
        return result({ status: "current", selection: release, policyRevision: pointer.operationId });
      }
      if (parameters.mode.stringValue === "reserve_stage") {
        return result({ status: "stage_reserved", cutoff: new Date(Date.now() + 60_000).toISOString() });
      }
      if (parameters.mode.stringValue === "read_promotion") {
        assert.deepEqual(JSON.parse(parameters.arguments.stringValue), { selection: release });
        checks++;
        return result(promotion);
      }
      assert.equal(parameters.mode.stringValue, "current");
      return result({ status: "current" });
    },
    async cloudFormation(method) {
      if (method === "GetTemplate") return { TemplateBody: template };
      assert.equal(method, "DescribeStacks");
      return { Stacks: [{ StackId: registered.stackId, StackStatus: "UPDATE_COMPLETE",
        Parameters: Object.entries({ WebsiteReleaseRevision: release.fromRevision, CustomerHostname: registered.hostname,
          SiteKey: registered.siteKey, CertificateArn: "registered" }).map(([ParameterKey, ParameterValue]) => ({ ParameterKey, ParameterValue })) }] };
    },
    async cloudFront(method) {
      assert.equal(method, "GetDistribution");
      return { Distribution: { Id: registered.distributionId, Status: "Deployed", DistributionConfig: {
        Enabled: true, Aliases: { Quantity: 1, Items: [registered.hostname] }, DefaultCacheBehavior: { TargetOriginId: "release" },
        Origins: { Items: [{ Id: "release", DomainName: registered.origin, OriginPath: `/releases/${release.fromRevision}` }] },
      } } };
    },
  });
  assert.deepEqual(await worker(event, context), { status: "retry" });
  assert.equal(checks, 0);
  receipt = base;
  assert.deepEqual(await worker(event, context), { status: "unavailable" });
  promotion = { ...release, status: "current", policyRevision: pointer.operationId, mode: "manual",
    paused: false, requiredChecks: [], checks: [], toRevision: "a".repeat(64) };
  assert.deepEqual(await worker(event, context), { status: "unavailable" });
  promotion.toRevision = release.toRevision;
  promotion.policyRevision = release.workId;
  assert.deepEqual(await worker(event, context), { status: "unavailable" });
  promotion.policyRevision = pointer.operationId;
  assert.deepEqual(await worker(event, context), { status: "awaiting_promotion" });
  assert.equal(checks, 4);
});
