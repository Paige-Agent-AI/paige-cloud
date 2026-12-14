import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import test from "node:test";
import { loadGitHubDeploymentPorts } from "./github-deployment-aws.mjs";
import { createProtectedGitHubDeploymentWorker } from "./protected-github-deployment-worker.mjs";

const contract = "paige.cloud.github-delivery.v1";
const setupContract = "paige.cloud.delivery-setup.invoke.v1";
const id = "10000000-0000-4000-8000-000000000001";
const other = "20000000-0000-4000-8000-000000000002";
const operationId = "30000000-0000-4000-8000-000000000003";
const scope = { organization: id, project: "team", application: "web", environment: "preview" };
const expiresAt = "2026-12-10T15:45:00.000Z";
const secret = "protect-github-deployment-example-test-secret";
const proof = { actor: id, scope, operationId, installationId: "42", witness: "a".repeat(64), expiresAt };
const push = { deliveryId: id, installationId: "42", repositoryId: "291", ref: "refs/heads/main",
  previousCommit: "a".repeat(40), commit: "b".repeat(40) };

function envelope(operation, request) {
  return { contract, operation, request,
    requestDigest: createHash("sha256").update(JSON.stringify([operation, request])).digest("hex") };
}

function fixture(overrides = {}) {
  const calls = [];
  const worker = createProtectedGitHubDeploymentWorker({
    async setupWorker(event) {
      calls.push(["setup", event]);
      return { contract: setupContract, result: { status: 404 } };
    },
    async queryOne(sql, args) {
      calls.push([sql, args]);
      if (args.actor !== id || args.organization !== id) return null;
      if (sql.includes("read_github_repository_installation_scope_v1")) {
        return { repository: "example/web", repositoryId: "291", witness: proof.witness, extra: "withhold" };
      }
      return sql.includes("record_github_repository_installation_v1")
        ? { operationId, replayed: false, extra: "withhold" }
        : { operationId, installationId: "42", repositoryId: "291", repository: "example/web", extra: "withhold" };
    },
    async registerPush(event) {
      calls.push(["push", event]);
      return { status: event.deliveryId === id ? "accepted" : "duplicate", workIds: [operationId] };
    },
    async reconcileInstallation(event) {
      calls.push(["installation", event]);
      return { status: "accepted", workIds: [other] };
    },
    ...overrides,
  });
  return { worker, calls };
}

test("protected receiver delegates setup unchanged and projects only the fixed Accounts consent methods", async () => {
  const { worker, calls } = fixture();
  const setup = { contract: setupContract, request: { actor: id, scope, intent: null } };
  assert.equal((await worker(setup)).result.status, 404);
  assert.strictEqual(calls[0][1], setup);

  const registration = envelope("read-registration", { actor: id, scope });
  assert.deepEqual(await worker(registration), { contract, operation: registration.operation,
    requestDigest: registration.requestDigest, result: { repository: "example/web", repositoryId: "291", witness: proof.witness } });
  assert.deepEqual((await worker(envelope("read-consent", proof))).result,
    { operationId, repositoryId: "291", installationId: "42", repository: "example/web" });
  assert.deepEqual((await worker(envelope("record-consent", { ...proof, repositoryId: "291", repository: "example/web", githubUserId: "137" }))).result,
    { operationId, replayed: false });
  assert.equal((await worker(envelope("read-registration", { actor: other, scope }))).result, null);
  assert.match(calls[3][0], /record_github_repository_installation_v1/);
  assert.equal(calls[3][1].expiresAt, expiresAt);
});

test("invalid digests, extra authority and malformed provider input cause no original call", async () => {
  const { worker, calls } = fixture();
  const cases = [
    { ...envelope("accept-push", push), requestDigest: "0".repeat(64) },
    envelope("accept-push", { ...push, organization: id }),
    envelope("accept-push", { ...push, ref: "refs/tags/main" }),
    envelope("accept-push", { ...push, commit: "0".repeat(40) }),
    envelope("read-consent", { ...proof, expiresAt: "2026-02-30T00:00:00.000Z" }),
    envelope("read-registration", { actor: other, scope: { ...scope, environment: "production" } }),
    envelope("reconcile-installation", { deliveryId: id, installationId: "42", type: "installation", action: "deleted", repositoryIds: ["291"] }),
    envelope("reconcile-installation", { deliveryId: id, installationId: "42", type: "installation_repositories", action: "removed", repositoryIds: ["291", "291"] }),
  ];
  for (const event of cases) await assert.rejects(worker(event), /Invalid protected|digest mismatch/);
  assert.deepEqual(calls, []);
});

test("exact AWS caller and protected receiver compose for push, duplicate, removal and uncertain Work", async () => {
  const { worker, calls } = fixture();
  const origin = "https://cloud.example.test";
  const ports = await loadGitHubDeploymentPorts({ origin,
    secretArn: "arn:aws:secretsmanager:us-east-2:111111111111:secret:github-test",
    hostVersionArn: "arn:aws:lambda:us-east-2:111111111111:function:protected-delivery:2",
    secrets: { async send() { return { SecretString: JSON.stringify({ appSlug: "paige-deployments",
      clientId: "Iv1.example-fixture", clientSecret: "x".repeat(32), stateKey: "a".repeat(64), webhookSecret: secret }) }; } },
    lambda: { async send(command) { return { StatusCode: 200, ExecutedVersion: "2",
      Payload: Buffer.from(JSON.stringify(await worker(JSON.parse(Buffer.from(command.input.Payload).toString())))) }; } },
  });

  function signedEvent(type, body, deliveryId = id) {
    const text = JSON.stringify(body);
    const signature = createHmac("sha256", secret).update(text).digest("hex");
    return { body: text, headers: { "x-github-event": type, "x-github-delivery": deliveryId, "x-hub-signature-256": `sha256=${signature}` } };
  }
  const source = { installation: { id: 42 }, repository: { id: 291 }, ref: push.ref, deleted: false,
    before: push.previousCommit, after: push.commit };
  assert.equal(await ports.githubDeploymentEvents(signedEvent("push", source)), 202);
  assert.equal(await ports.githubDeploymentEvents(signedEvent("push", source, other)), 202);
  assert.equal(await ports.githubDeploymentEvents(signedEvent("installation_repositories", {
    installation: { id: 42 }, action: "removed", repositories_removed: [{ id: 291 }],
  })), 202);
  assert.deepEqual(calls.map(([op]) => op), ["push", "push", "installation"]);
  assert.equal(calls[1][1].commit, calls[0][1].commit);
  const missing = fixture({ registerPush: async () => ({ status: "accepted", workIds: [] }) });
  assert.deepEqual((await missing.worker(envelope("accept-push", { ...push }))).result, { status: "outcome_unknown" });
});
