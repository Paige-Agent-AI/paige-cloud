import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createSourceAdmissionPreparationClient } from "../../../owner-view/aws-accounts/source-admission-preparation-client.mjs";
import { createManagedSourcePreparationWorker } from "./source-admission-worker.mjs";

const id = suffix => "10000000-0000-4000-8000-" + String(suffix).padStart(12, "0");
const evidenceArn = "arn:aws:lambda:us-east-2:000000000001:function:protected-observation:6";
const workerArn = "arn:aws:lambda:us-east-2:000000000001:function:source-preparation:2";
const commit = "c".repeat(40);
const checksum = "a".repeat(64);
const archiveBucket = "protected-source-archive";
const archiveOwner = "000000000001";
const scope = { organization: id(2), project: "product", application: "app", environment: "preview" };
const request = { actor: id(1), scope, operationId: id(3), sourceCommit: commit };
const binding = { id: id(4), repositoryId: "123", ref: "refs/heads/customer",
  deliveryMethod: "github-actions-oidc.v1", workflowPath: ".github/workflows/source.yml" };
const approved = {
  repositoryId: binding.repositoryId, workflowRunId: "456", runAttempt: 2, rulesetId: "789",
  checkIntegrationId: "15368", checkContext: "validate-source", ref: binding.ref, workflowPath: binding.workflowPath,
  workflowCommit: "b".repeat(40), sourceCommit: commit, bucket: archiveBucket, key: "approved-input/" + commit + "/source.zip",
  versionId: "immutable-version", byteCount: "100", sha256: checksum,
};
const proof = {
  approved, branch: { repositoryId: 123, ref: binding.ref, head: approved.workflowCommit, rules: [
    ...["pull_request", "deletion", "non_fast_forward"].map(type => ({ type, ruleset_id: 789 })),
    { type: "required_status_checks", ruleset_id: 789, parameters: {
      strict_required_status_checks_policy: true,
      required_status_checks: [{ context: approved.checkContext, integration_id: 15368 }],
    } },
  ] },
  ruleset: { id: 789, target: "branch", enforcement: "active", bypass_actors: [] },
  run: { id: 456, run_attempt: 2, event: "push", status: "completed", conclusion: "success",
    head_branch: "customer", path: binding.workflowPath, head_sha: approved.workflowCommit,
    repository: { id: 123 }, head_repository: { id: 123 } },
};
const head = { VersionId: approved.versionId, ContentLength: 100, ChecksumType: "FULL_OBJECT",
  ChecksumSHA256: Buffer.from(checksum, "hex").toString("base64"), ServerSideEncryption: "AES256" };
const sqlResponse = value => ({ records: [[value === null ? { isNull: true } : { stringValue: JSON.stringify(value) }]] });

function fixture({ bindingState = () => binding, evidence = proof, envelopePatch = {}, responsePatch = {}, archive = head } = {}) {
  const calls = [];
  const config = {
    evidenceFunctionArn: evidenceArn, archiveBucket, archiveOwner, archivePrefix: "approved-input/",
    newObservationId: () => id(5),
    executeBinding: async input => {
      calls.push(["binding", input]);
      return sqlResponse(bindingState(calls.filter(call => call[0] === "binding").length));
    },
    invokeEvidence: async ({ functionArn, event }) => {
      calls.push(["evidence", { functionArn, event }]);
      const { bindingId, repositoryId, ref, workflowPath, sourceCommit, observationId } = event.request;
      const digest = createHash("sha256").update(JSON.stringify([
        event.contract, bindingId, repositoryId, ref, workflowPath, sourceCommit, observationId,
      ])).digest("hex");
      return { StatusCode: 200, ExecutedVersion: "6", ...responsePatch, Payload: Buffer.from(JSON.stringify({
        contract: event.contract, requestSha256: digest, evidence, ...envelopePatch,
      })) };
    },
    headArchive: async input => { calls.push(["archive", input]); return archive; },
  };
  const worker = createManagedSourcePreparationWorker(config);
  const client = createSourceAdmissionPreparationClient({
    functionArn: workerArn,
    async invoke({ event }) {
      return { StatusCode: 200, ExecutedVersion: "2", Payload: Buffer.from(JSON.stringify(await worker(event))) };
    },
  });
  return { config, calls, client, worker };
}

test("the immutable Accounts worker reads the current owner twice and verifies the exact immutable source object", async () => {
  const { client, calls } = fixture();
  const result = await client.prepare(request);
  assert.equal(result.status, 200);
  assert.equal(result.result.artifactSha256, checksum);
  assert.deepEqual(calls.map(call => call[0]), ["binding", "evidence", "archive", "binding"]);
  assert.match(calls[0][1].sql, /read_source_admission_binding_v1/);
  assert.deepEqual(calls[0][1].parameters.map(p => [p.name, p.value.stringValue]), Object.entries({ actor: request.actor, ...scope }));
  assert.equal(calls[1][1].functionArn, evidenceArn);
  assert.equal(calls[1][1].event.request.observationId, id(5));
  assert.deepEqual(calls[2][1], { Bucket: archiveBucket, Key: approved.key, VersionId: approved.versionId,
    ExpectedBucketOwner: archiveOwner, ChecksumMode: "ENABLED" });
  assert.deepEqual(Object.keys(result.result), ["state", "operationId", "sourceCommit", "artifactSha256", "intentSha256"]);
});

test("foreign and revoked ownership never yields prepared evidence", async () => {
  const foreign = fixture({ bindingState: () => null });
  assert.deepEqual(await foreign.client.prepare(request), { status: 404 });
  assert.deepEqual(foreign.calls.map(call => call[0]), ["binding"]);
  const revoked = fixture({ bindingState: read => read === 1 ? binding : null });
  assert.deepEqual(await revoked.client.prepare(request), { status: 404 });
  const replaced = fixture({ bindingState: read => read === 1 ? binding : { ...binding, id: id(6) } });
  assert.deepEqual(await replaced.client.prepare(request), { status: 409 });
});

test("a wrong evidence version, old response or foreign archive is rejected before S3", async () => {
  for (const fixtureConfig of [
    { responsePatch: { ExecutedVersion: "5" } },
    { envelopePatch: { requestSha256: "0".repeat(64) } },
    { evidence: { ...proof, approved: { ...approved, repositoryId: "124" } } },
    { evidence: { ...proof, approved: { ...approved, versionId: "null" } } },
    { evidence: { ...proof, approved: { ...approved, key: "unapproved/source.zip" } } },
    { evidence: { ...proof, approved: { ...approved, bucket: "foreign-source-archive" } } },
  ]) {
    const { client, calls } = fixture(fixtureConfig);
    assert.deepEqual(await client.prepare(request), { status: 503 });
    assert.deepEqual(calls.map(call => call[0]), ["binding", "evidence", "binding"]);
  }
});

test("the provider proof requires the exact bytes and a visible empty bypass list", async () => {
  for (const fixtureConfig of [
    { archive: { ...head, ChecksumSHA256: Buffer.alloc(32).toString("base64") } },
    { evidence: { ...proof, ruleset: { ...proof.ruleset, bypass_actors: undefined } } },
  ]) {
    const { client } = fixture(fixtureConfig);
    assert.deepEqual(await client.prepare(request), { status: 409 });
  }
});

test("an alias evidence target and injected request authority fail closed", async () => {
  const { config, worker, calls } = fixture();
  assert.throws(() => createManagedSourcePreparationWorker({ ...config, evidenceFunctionArn: evidenceArn.replace(/:6$/, ":live") }),
    /Qualified source preparation/);
  await assert.rejects(worker({
    contract: "paige.cloud.source-admission-preparation.v1", request: { ...request, approved },
  }), /Invalid source preparation request/);
  assert.deepEqual(calls, []);
});

test("worker promotion retains the pinned version and its exact prior permissions during cutover", async () => {
  const template = await readFile(new URL("./source-preparation-worker.yaml", import.meta.url), "utf8");
  const version = template.slice(template.indexOf("  SourcePreparationVersion:"), template.indexOf("Outputs:"));
  assert.match(version, /DeletionPolicy: Retain/);
  assert.match(version, /UpdateReplacePolicy: Retain/);
  assert.match(version, /Description:.*!Ref WorkerConfigurationRevision/);
  for (const [condition, resource] of [
    ["KeepPriorCluster", "PriorPreparationClusterArn"],
    ["KeepPriorReaderSecret", "PriorPreparationReaderSecretArn"],
    ["KeepPriorEvidenceVersion", "PriorProtectedEvidenceVersionArn"],
  ]) {
    assert.match(template, new RegExp(condition + "[\\s\\S]+Resource: !Ref " + resource + "\\n\\s+- !Ref AWS::NoValue"));
  }
  assert.match(template, /PriorProtectedArchiveBucket}\/\$\{PriorProtectedArchivePrefix}\*/);
});
