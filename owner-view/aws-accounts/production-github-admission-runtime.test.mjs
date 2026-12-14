import assert from "node:assert/strict";
import test from "node:test";
import { createGitHubProductionRunClient } from "./github-production-run-ingress.mjs";
import { createProductionDeploymentClient } from "./production-deployment-worker.mjs";
import { createProductionGitHubAdmissionRuntime } from "./production-github-admission-runtime.mjs";

const accountId = "111122223333";
const functionArn = `arn:aws:lambda:us-east-2:${accountId}:function:production-website-admission:7`;
const actor = "310e7451-a68f-4cdb-8685-4bd805cce54b";
const reviewId = "610e7451-a68f-4cdb-8685-4bd805cce54b";
const scope = { organization: "510e7451-a68f-4cdb-8685-4bd805cce54b",
  project: "example", application: "site", environment: "production" };
const unexpected = async () => assert.fail("Unexpected provider or privileged call");
const evidence = { accountId, signingSecretArn: `arn:aws:secretsmanager:us-east-2:${accountId}:secret:paige-cloud-github-release-evidence-signing-A1b2C3`,
  appId: "32", sourceAppId: "32", clientId: "client-fixture", secrets: { send: unexpected } };
const workflow = { accountId, stateMachineArn: `arn:aws:states:us-east-2:${accountId}:stateMachine:production-website:5`,
  client: { send: unexpected } };
const configuration = { functionArn, accountId, managedReleaseEvidence: evidence,
  productionWebsiteWorkflow: workflow, readAgentReviewEvidence: unexpected, queryWork: unexpected };

function invoke(handle, arn = functionArn) {
  return async (selected, event) => {
    assert.equal(selected, functionArn);
    const result = await handle(event, { invokedFunctionArn: arn, functionVersion: "7" });
    return { StatusCode: 200, ExecutedVersion: "7", Payload: Buffer.from(JSON.stringify(result)) };
  };
}

test("GitHub worker sends the exact authenticated run tuple to the original protected lookup", async () => {
  let calls = 0;
  const handle = createProductionGitHubAdmissionRuntime({ ...configuration, mode: "event", recordCompletedRun: unexpected,
    async loadCompletedRunPolicy() { return null; }, async queryAccounts(sql, args) {
    assert.match(sql, /find_github_production_delivery_run_v1/);
    assert.deepEqual(args, { installation: "87", repository: "42", ref: "refs/heads/main", commit: "a".repeat(40),
      workflow: "301", run: "951", attempt: "2" });
    calls++;
    return { status: "ineligible" };
  } });
  const event = { deliveryId: reviewId, installationId: "87", repositoryId: "42", ref: "refs/heads/main",
    commit: "a".repeat(40), workflowId: "301", runId: "951", runAttempt: "2" };
  const client = createGitHubProductionRunClient({ functionArn, accountId, invoke: invoke(handle) });
  assert.equal(await client(event), "ineligible");
  const unpinned = createGitHubProductionRunClient({ functionArn, accountId, invoke: invoke(handle, functionArn.replace(/:7$/, ":live")) });
  assert.equal(await unpinned(event), "outcome_unknown");
  assert.equal(await client({ ...event, runId: "0" }), "ineligible");
  assert.equal(calls, 1);
});

test("redelivery cannot wake a historical Work withheld by the confined event reader", async () => {
  const operationId = "af5b6586-7b82-4f35-8b55-69ce1270e53e";
  const event = { deliveryId: reviewId, installationId: "87", repositoryId: "42", ref: "refs/heads/main",
    commit: "a".repeat(40), workflowId: "301", runId: "951", runAttempt: "2" };
  const { deliveryId, installationId, ...run } = event;
  const source = { ...scope, installationId, repositoryId: run.repositoryId, ref: run.ref, commit: run.commit,
    bindingId: "3cba8133-e7d6-42d4-a39d-72da5e815138" };
  let eventReads = 0;
  const handle = createProductionGitHubAdmissionRuntime({ ...configuration, mode: "event",
    loadCompletedRunPolicy: unexpected, recordCompletedRun: unexpected,
    async queryAccounts(sql) {
      if (sql.includes("find_github_production_delivery_run_v1")) return { status: "current", operationId, actor, reviewId, scope,
        run: { ...run, evidenceInstallationId: installationId } };
      if (sql.includes("can_access_github_production_delivery_v1")) return true;
      assert.match(sql, /read_github_production_delivery_binding_v1/);
      return { status: "current", actor, reviewId, operationId, nativeActor: actor, source };
    },
    async queryWork(sql, args) {
      assert.match(sql, /read_github_production_website_event_work_v1/);
      assert.equal(args.operationId, operationId);
      assert.deepEqual(JSON.parse(args.source), source);
      eventReads++;
      return null;
    },
  });
  const client = createGitHubProductionRunClient({ functionArn, accountId, invoke: invoke(handle) });
  assert.equal(await client(event), "outcome_unknown");
  assert.equal(eventReads, 1);
});

test("customer worker applies current scope, exposes observed release and rejects a direct start", async () => {
  let access = true;
  let reads = 0;
  const live = { releaseId: reviewId, workId: null, commit: "a".repeat(40), hostname: "site.example.com" };
  const handle = createProductionGitHubAdmissionRuntime({ ...configuration, mode: "customer",
    async queryAccounts(sql, args) {
      assert.match(sql, /can_access_github_production_delivery_v1/);
      assert.deepEqual(args, { actor, tenant: scope.organization, project: "example", application: "site", action: "lifecycle" });
      return access;
    },
    async queryWork(sql, args) {
      assert.match(sql, /read_github_production_website_lifecycle_v1/);
      assert.deepEqual(args, { organization: scope.organization, project: "example", application: "site" });
      reads++;
      return { ref: "refs/heads/main", mode: "automatic", paused: false, live, candidate: null, rollback: null };
    },
  });
  const client = createProductionDeploymentClient({ functionArn, accountId, invoke: invoke(handle) });
  const identity = { actor, scope, revalidate: async () => true };
  assert.deepEqual((await client.lifecycle(identity)).deployment.live, live);
  assert.equal((await client.start({ ...identity, reviewId, commit: live.commit })).status, 404);
  access = false;
  assert.equal((await client.lifecycle(identity)).status, 404);
  assert.equal(reads, 1);
});

test("the worker requires the original Accounts and Work readers", () => {
  assert.throws(() => createProductionGitHubAdmissionRuntime({ ...configuration, mode: "event",
    queryAccounts: undefined, readAgentReviewEvidence: undefined }), /original protected ports/);
  assert.throws(() => createProductionGitHubAdmissionRuntime({ ...configuration, mode: "event",
    queryAccounts: unexpected, loadCompletedRunPolicy: unexpected }), /original protected ports/);
  assert.throws(() => createProductionGitHubAdmissionRuntime({ ...configuration, mode: "event",
    queryAccounts: unexpected, recordCompletedRun: unexpected }), /original protected ports/);
  assert.equal(typeof createProductionGitHubAdmissionRuntime({ ...configuration, mode: "event",
    queryAccounts: unexpected, loadCompletedRunPolicy: unexpected, recordCompletedRun: unexpected,
    readAgentReviewEvidence: undefined }), "function");
});
