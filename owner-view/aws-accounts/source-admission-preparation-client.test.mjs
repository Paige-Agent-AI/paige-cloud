import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test from "node:test";
import { createSourceAdmissionPreparationClient, createSourceAdmissionPreparationWorker } from "./source-admission-preparation-client.mjs";

const functionArn = "arn:aws:lambda:us-east-2:123456789012:function:source-preparation:7";
const request = {
  actor: "00000000-0000-4000-8000-000000000001",
  scope: { organization: "00000000-0000-4000-8000-000000000002",
    project: "workspace", application: "sample-app", environment: "preview" },
  operationId: "00000000-0000-4000-8000-000000000003",
  sourceCommit: "a".repeat(40)
};
const prepared = { status: 200, result: { state: "source_intent_prepared", operationId: request.operationId,
  sourceCommit: request.sourceCommit, artifactSha256: "b".repeat(64), intentSha256: "c".repeat(64) } };

function invoked(envelope, overrides) {
  return { StatusCode: 200, ExecutedVersion: "7", Payload: Buffer.from(JSON.stringify(envelope)), ...overrides };
}

test("the pinned worker serves only the exact scoped preparation result", async () => {
  for (const result of [prepared, { status: 404 }, { status: 409 }, { status: 503 }]) {
    const worker = createSourceAdmissionPreparationWorker({ async prepare(input) {
      assert.deepEqual(input, request);
      return result;
    } });
    const client = createSourceAdmissionPreparationClient({ functionArn, async invoke(input) {
      assert.equal(input.functionArn, functionArn);
      return invoked(await worker(input.event));
    } });
    assert.deepEqual(await client.prepare(request), result);
  }
});

test("different scope for the same operation and malformed receipts never return prepared evidence", async () => {
  const worker = createSourceAdmissionPreparationWorker({ async prepare() { return prepared; } });
  for (const makeReply of [
    async event => invoked(await worker({ ...event, request: { ...request, scope: { ...request.scope, environment: "other" } } })),
    async event => invoked(await worker(event), { ExecutedVersion: "8" }),
    async event => invoked(await worker(event), { FunctionError: "Unhandled" }),
    async () => invoked(null, { Payload: Buffer.alloc(1025) }),
    async event => invoked({ ...await worker(event), result: { ...prepared, privateEvidence: "not for Accounts" } }),
    async event => invoked({ ...await worker(event), result: { ...prepared, result: { ...prepared.result, sourceCommit: "d".repeat(40) } } }),
    async () => { throw new Error("private provider diagnostics"); }
  ]) {
    let calls = 0;
    const client = createSourceAdmissionPreparationClient({ functionArn, async invoke({ event }) {
      calls++;
      return makeReply(event);
    } });
    assert.deepEqual(await client.prepare(request), { status: 503 });
    assert.equal(calls, 1);
  }
});

test("unversioned configuration and invalid request fields fail before invocation", async () => {
  const invoke = assert.fail;
  assert.throws(() => createSourceAdmissionPreparationClient({ functionArn: functionArn.replace(/:7$/, ":live"), invoke }),
    /immutable/);
  const client = createSourceAdmissionPreparationClient({ functionArn, invoke });
  await assert.rejects(client.prepare({ ...request, approvalReference: "caller-controlled" }), /Invalid source preparation request/);
  await assert.rejects(client.prepare({ ...request, scope: { ...request.scope, environment: "prod/staging" } }),
    /Invalid source preparation request/);
});
