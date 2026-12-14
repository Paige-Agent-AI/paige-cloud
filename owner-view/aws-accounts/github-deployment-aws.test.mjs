import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import test from "node:test";
import { createProductionGitHubConnectionPorts, createProductionGitHubWorkflowReceiver, loadGitHubDeploymentPorts } from "./github-deployment-aws.mjs";
import { createGitHubDeliveryAuthorization } from "./github-delivery-authorization.mjs";
import { createGitHubProductionRunLocator, createGitHubProductionRunWorker } from "./github-production-run-ingress.mjs";

const origin = "https://cloud.example.test";
const hostVersionArn = "arn:aws:lambda:us-east-2:111111111111:function:protected-delivery:2";
const secretArn = "arn:aws:secretsmanager:us-east-2:111111111111:secret:github-deployment-test";
const webhookSecret = "repository-delivery-test-key-over-thirty-two-characters";
const workId = "10000000-0000-4000-8000-000000000001";

function webhook(type, payload) {
  const body = JSON.stringify(payload);
  return { body, headers: { "x-github-event": type, "x-github-delivery": workId,
    "x-hub-signature-256": "sha256=" + createHmac("sha256", webhookSecret).update(body).digest("hex") } };
}

test("signed production workflow reaches only the pinned worker and exact attempt locator", async () => {
  const expected = { installationId: "42", repositoryId: "291", ref: "refs/heads/release", commit: "b".repeat(40),
    workflowId: "61", runId: "51", runAttempt: "2" };
  const repo = { id: 291 };
  const notification = webhook("workflow_run", { action: "completed", installation: { id: 42 }, repository: repo,
    workflow: { id: 61 }, workflow_run: { id: 51, workflow_id: 61, run_attempt: 2, event: "push", status: "completed",
      conclusion: "success", head_sha: expected.commit, head_branch: "release", repository: repo, head_repository: repo } });
  let reads = 0;
  let invoked = 0;
  let version = "2";
  let wire;
  const locate = createGitHubProductionRunLocator(async (sql, parameters) => {
    assert.match(sql, /find_github_production_workflow_review_v1/);
    assert.deepEqual(parameters, expected);
    reads++;
    return reads === 1 ? "accepted" : "duplicate";
  });
  const handle = createGitHubProductionRunWorker(({ installationId, ...event }) =>
    locate({ ...event, evidenceInstallationId: installationId }));
  const receiver = createProductionGitHubWorkflowReceiver({
    clusterArn: "arn:aws:rds:us-east-2:111111111111:cluster:accounts", functionArn: hostVersionArn, secretArn,
    secrets: { async send(command) {
      assert.deepEqual(command.input, { SecretId: secretArn, VersionStage: "AWSCURRENT" });
      return { ARN: secretArn, VersionStages: ["AWSCURRENT"], SecretString: JSON.stringify({ webhookSecret }) };
    } },
    lambda: { async send(command) {
      invoked++;
      assert.equal(command.input.FunctionName, hostVersionArn);
      wire = JSON.parse(Buffer.from(command.input.Payload).toString("utf8"));
      return { StatusCode: 200, ExecutedVersion: version, Payload: Buffer.from(JSON.stringify(await handle(wire))) };
    } },
  });

  assert.equal(await receiver({ ...notification, body: notification.body + " " }), 401);
  assert.equal(invoked, 0);
  assert.equal(await receiver(notification), 202);
  assert.equal(await receiver({ ...notification, headers: { ...notification.headers,
    "x-github-delivery": "10000000-0000-4000-8000-000000000002" } }), 202);
  assert.equal(reads, 2);
  await assert.rejects(handle({ ...wire, event: { ...wire.event, runAttempt: "3" } }), /Invalid protected/);
  assert.equal(reads, 2);
  version = "3";
  assert.equal(await receiver(notification), 503);
});

test("AWS wiring requires a scoped secret and a same-account immutable protected version", async () => {
  const secrets = { send: () => assert.fail("misconfiguration must be rejected before a secret read") };
  for (const version of [hostVersionArn.replace(/:2$/, ""), hostVersionArn.replace("111111111111", "222222222222"),
    hostVersionArn.replace(/:2$/, ":$LATEST"), hostVersionArn.replace(/:2$/, ":live")]) {
    await assert.rejects(loadGitHubDeploymentPorts({ origin, secretArn, hostVersionArn: version, secrets }), /protected host version/);
  }
});

test("signed pushes and lifecycle events ACK only a matching authoritative Work receipt", async () => {
  const operations = [];
  let outcome = "accepted";
  const ports = await loadGitHubDeploymentPorts({ origin, secretArn, hostVersionArn,
    secrets: { async send(command) {
      assert.deepEqual(command.input, { SecretId: secretArn, VersionStage: "AWSCURRENT" });
      return { SecretString: JSON.stringify({ appSlug: "paige-deployments", clientId: "Iv1.example-fixture",
        clientSecret: "x".repeat(32), stateKey: "a".repeat(64), webhookSecret }) };
    } },
    lambda: { async send(command) {
      assert.equal(command.input.FunctionName, hostVersionArn);
      const { contract, operation, request, requestDigest } = JSON.parse(Buffer.from(command.input.Payload).toString());
      operations.push({ operation, request });
      assert.equal(requestDigest, createHash("sha256").update(JSON.stringify([operation, request])).digest("hex"));
      const result = operation === "read-registration" ? null : { status: "accepted", workIds: outcome === "no_work" ? [] : [workId] };
      return { StatusCode: 200, ExecutedVersion: outcome === "version" ? "3" : "2",
        Payload: Buffer.from(JSON.stringify({ contract, operation, requestDigest: outcome === "mismatch" ? "b".repeat(64) : requestDigest, result })) };
    } },
  });
  const push = webhook("push", { installation: { id: 42 }, repository: { id: 291 }, ref: "refs/heads/main",
    deleted: false, before: "a".repeat(40), after: "b".repeat(40), head_commit: { message: "ignored" } });
  assert.equal(await ports.githubDeploymentEvents(push), 202);
  assert.equal(operations[0].operation, "accept-push");
  assert.deepEqual(Object.keys(operations[0].request), ["deliveryId", "installationId", "repositoryId", "ref", "previousCommit", "commit"]);
  assert.equal(await ports.githubDeploymentEvents(webhook("installation", { action: "deleted", installation: { id: 42 } })), 202);
  assert.equal(operations[1].operation, "reconcile-installation");
  outcome = "no_work";
  assert.equal(await ports.githubDeploymentEvents(push), 503);
  const scope = { organization: workId, project: "product", application: "web", environment: "preview" };
  for (const [failure, expected] of [["mismatch", /Invalid protected GitHub deployment receipt/], ["version", /deployment host unavailable/]]) {
    outcome = failure;
    await assert.rejects(ports.githubDeploymentEvents(push), expected);
    await assert.rejects(ports.githubDeliveryAuthorization.begin({ scope, actor: workId, sessionBinding: workId }), expected);
    assert.equal(operations.at(-1).operation, "read-registration");
  }
});

const productionConfig = {
  origin, hostVersionArn, secretArn,
  clusterArn: "arn:aws:rds:us-east-2:111111111111:cluster:accounts",
  approvalVersionArn: "arn:aws:lambda:us-east-2:111111111111:function:protected-approval:5",
};
const productionScope = { organization: workId, project: "product", application: "web", environment: "production" };
const previewScope = { ...productionScope, environment: "preview" };
const requester = { actor: workId, scope: productionScope, sessionBinding: "b".repeat(64) };
const registration = { repository: "example/product", repositoryId: "291", witness: "b".repeat(64) };
const reviewRequest = { ...requester, operationId: workId, repositoryId: "291", ref: "refs/heads/ask-production",
  revalidate: async () => true };

test("production GitHub wiring requires distinct numeric Ohio workers and the Accounts database account", () => {
  for (const change of [
    { approvalVersionArn: hostVersionArn.replace(/:2$/, ":3") },
    { approvalVersionArn: productionConfig.approvalVersionArn.replace(/:5$/, ":live") },
    { hostVersionArn: `${hostVersionArn}\n` },
    { secretArn: secretArn.replace("111111111111", "222222222222") },
    { clusterArn: productionConfig.clusterArn.replace("us-east-2", "us-east-1") },
  ]) {
    assert.throws(() => createProductionGitHubConnectionPorts({ ...productionConfig, ...change,
      secrets: { send: () => assert.fail("configuration must be validated before a credential read") },
      lambda: { send: () => assert.fail("configuration must be validated before invoking AWS") },
    }), /Separate same-account Ohio production GitHub worker versions/);
  }
});

test("production GitHub uses only its exact worker versions and recovers a temporary credential failure", async () => {
  const now = Date.parse("2026-12-12T03:00:00Z");
  const secretText = { appSlug: "paige-deployments", clientId: "Iv1.example-fixture",
    clientSecret: "x".repeat(32), stateKey: "a".repeat(64) };
  const commit = "c".repeat(40);
  const calls = [];
  let credentials = 0;
  let validSecret = false;
  let validConnectVersion = true;
  const ports = createProductionGitHubConnectionPorts({ ...productionConfig, clock: () => now,
    secrets: { async send(command) {
      credentials++;
      assert.deepEqual(command.input, { SecretId: secretArn, VersionStage: "AWSCURRENT" });
      return { ARN: secretArn, VersionStages: validSecret ? ["AWSCURRENT"] : ["AWSPREVIOUS"], SecretString: JSON.stringify(secretText) };
    } },
    lambda: { async send(command) {
      const { FunctionName, InvocationType, Payload } = command.input;
      const { contract, operation, request, requestDigest } = JSON.parse(Payload.toString());
      const approval = contract === "paige.cloud.github-connect-approval.invoke.v1";
      assert.equal(InvocationType, "RequestResponse");
      assert.equal(FunctionName, approval ? productionConfig.approvalVersionArn : hostVersionArn);
      assert.equal(request.scope?.environment ?? request.claim?.environment, "production");
      assert.equal(requestDigest, createHash("sha256").update(JSON.stringify([operation, request])).digest("hex"));
      calls.push(operation);
      const results = {
        "read-registration": registration,
        "read-production-setup": { phase: "review_required", repository: { name: registration.repository, id: "291" } },
        "read-review-snapshot": { ...request, repository: registration.repository, installationId: "42", consentReceiptId: workId,
          expectedBindingId: null, accountsMembershipRevision: workId, accountsProjectGrantRevision: workId, consentExpiresAt: now + 60_000 },
        "observe-review-ref": { status: "authorized", repository: registration.repository, installationId: "42", repositoryId: "291",
          ref: reviewRequest.ref, commit, providerValidUntil: new Date(now + 45_000).toISOString() },
        "publish-reviewed-decision": true,
        "connect-reviewed-decision": { status: "connected", connection: { operationId: workId, repositoryId: "291", ref: reviewRequest.ref } },
      };
      assert.ok(Object.hasOwn(results, operation));
      return { StatusCode: 200, ExecutedVersion: approval ? (validConnectVersion ? "5" : "6") : "2",
        Payload: Buffer.from(JSON.stringify({ contract, operation, requestDigest, result: results[operation] })) };
    } },
  });
  const preview = { ...requester, scope: previewScope };
  const delivery = ports.productionGitHubDeliveryAuthorization;
  assert.equal(ports.githubDeploymentEvents, undefined);
  assert.equal(ports.githubDeliveryAuthorization, undefined);
  assert.equal(await delivery.begin(preview), null);
  assert.deepEqual(await ports.productionRepositoryConnect.prepare(preview), { status: 404 });
  assert.equal(credentials, 0);
  await assert.rejects(delivery.begin(requester), /credential receipt required/);
  assert.deepEqual(calls, []);

  validSecret = true;
  const [auth, setup] = await Promise.all([
    delivery.begin(requester), delivery.readProductionSetup(requester),
  ]);
  assert.equal(new URL(auth).origin, "https://github.com");
  assert.equal(setup.phase, "review_required");
  assert.equal(credentials, 2);
  const oldAuthorization = createGitHubDeliveryAuthorization({ origin, ...secretText,
    stateKey: Buffer.from(secretText.stateKey, "hex"), clock: () => now,
    readRegistration: async () => registration, readAuthorization: async () => null, recordAuthorization: async () => false });
  const oldUrl = new URL(await oldAuthorization.begin(preview));
  const operationsBeforeCallback = calls.length;
  assert.equal(await delivery.resume({ actor: workId, sessionBinding: requester.sessionBinding, stage: "callback",
    query: new URLSearchParams({ state: oldUrl.searchParams.get("state"), code: "fixture" }), currentSession: async () => true }), null);
  assert.equal(calls.length, operationsBeforeCallback);

  const review = await ports.productionRepositoryConnect.prepare(reviewRequest);
  assert.equal(review.commit, commit);
  assert.equal(calls.includes("publish-reviewed-decision"), false);
  const confirmed = { ...reviewRequest, reviewedCommit: commit, reviewToken: review.reviewToken };
  assert.equal((await ports.productionRepositoryConnect.approve(confirmed)).status, 200);
  validConnectVersion = false;
  assert.deepEqual(await ports.productionRepositoryConnect.connect(confirmed), { status: 503 });
  validConnectVersion = true;
  const connected = await ports.productionRepositoryConnect.connect(confirmed);
  assert.equal(connected.connection.operationId, workId);
  assert.equal(calls.filter(operation => operation === "publish-reviewed-decision").length, 1);
  assert.equal(credentials, 2);
});
