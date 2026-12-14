import assert from "node:assert/strict";
import { test } from "node:test";
import { DescribeExecutionCommand, StartExecutionCommand } from "@aws-sdk/client-sfn";
import { createProductionWebsiteWorkHandler, createProductionWebsiteWorkWake } from "./production-website-job.mjs";

const accountId = "123456789012";
const stateMachineArn = `arn:aws:states:us-east-2:${accountId}:stateMachine:website:1`;
const execute = `arn:aws:lambda:us-east-2:${accountId}:function:website-execute:1`;
const observe = `arn:aws:lambda:us-east-2:${accountId}:function:website-observe:6`;
const pointer = {
  scope: { organization: "570fbf77-788a-4873-8cce-2ba0708ee214", project: "example", application: "store", environment: "production" },
  operationId: "cf9317cc-c9a9-4eca-b689-611e0c67aa47",
  workId: "ceee6e94-0b68-4fea-b76b-cae111cc2181",
};
const receiptArn = workId => `arn:aws:states:us-east-2:${accountId}:execution:website:work-${workId}`;

test("two applications share a versioned queue and lost acknowledgement reopens only the same original input", async () => {
  const requests = [];
  let lose = true;
  let replaceInput = false;
  const wake = createProductionWebsiteWorkWake({ accountId, stateMachineArn, client: {
    async send(command) {
      if (command instanceof StartExecutionCommand) {
        assert.equal(command.input.stateMachineArn, stateMachineArn);
        const parsed = JSON.parse(command.input.input);
        assert.equal(command.input.name, `work-${parsed.pointer.workId}`);
        assert.equal(parsed.contract, "paige.cloud.production-website-work.v1");
        requests.push(command.input);
        if (lose) throw new Error("Response unavailable");
        return { executionArn: receiptArn(parsed.pointer.workId) };
      }
      assert.ok(command instanceof DescribeExecutionCommand);
      const start = requests.at(-1);
      assert.equal(command.input.executionArn, receiptArn(JSON.parse(start.input).pointer.workId));
      return { executionArn: command.input.executionArn, stateMachineVersionArn: stateMachineArn,
        input: replaceInput ? "{}" : start.input, status: "RUNNING" };
    },
  } });
  assert.equal(await wake(pointer), true);
  replaceInput = true;
  assert.equal(await wake(pointer), false);
  assert.deepEqual(requests[0], requests[1]);
  lose = false;
  replaceInput = false;
  assert.equal(await wake({ ...pointer, scope: { ...pointer.scope, application: "docs" },
    workId: "1ef85d6b-0878-4ba4-a0e8-df763dd3c002" }), true);
  assert.equal(await wake({ ...pointer, target: "caller cannot choose" }), false);
  assert.equal(requests.length, 3);
});

test("an uncertain provider send becomes observation-only, with publish and rollback selected from the journal", async () => {
  const target = { scope: pointer.scope, hostname: "store.acme.com" };
  const event = { contract: "paige.cloud.production-website-work.v1", pointer };
  const context = arn => ({ invokedFunctionArn: arn, functionVersion: arn.split(":").at(-1), getRemainingTimeInMillis: () => 59_000 });
  const entry = { ...pointer, target, attempt: 1, state: "ready", action: "publish" };
  const calls = [];
  function queryWork(expectedFunction) {
    return async (sql, args, signal) => {
      assert.ok(sql.includes(`private.${expectedFunction}(`));
      assert.deepEqual(args, { tenant: pointer.scope.organization, project: "example", application: "store",
        operation: pointer.operationId, work: pointer.workId });
      assert.equal(signal.aborted, false);
      return entry;
    };
  }
  const ports = {
    async openCarrier(registeredTarget) {
      assert.deepEqual(registeredTarget, target);
      return {
        async publish({ workId, attempt }) {
          assert.deepEqual({ workId, attempt }, { workId: pointer.workId, attempt: 1 });
          calls.push("publish");
          entry.state = "observing";
          return { status: "reconcile" };
        },
        async observe() { calls.push("observe"); entry.state = "settled"; return { status: "live" }; },
        async rollback() { calls.push("rollback"); entry.state = "observing"; return { status: "accepted" }; },
      };
    },
  };
  const worker = createProductionWebsiteWorkHandler({ ...ports, functionArn: execute, mode: "execute",
    queryWork: queryWork("read_github_production_website_job_v1") });
  const observer = createProductionWebsiteWorkHandler({ ...ports, functionArn: observe, mode: "observe",
    queryWork: queryWork("read_github_production_website_observer_job_v1") });
  await assert.rejects(worker(event, context(observe)), /Invalid protected website job/);
  assert.deepEqual(await observer(event, context(observe)), { status: "not_claimed" });
  assert.deepEqual(await worker(event, context(execute)), { status: "retry" });
  assert.deepEqual(await worker(event, context(execute)), { status: "observing" });
  assert.deepEqual(await observer(event, context(observe)), { status: "settled" });
  assert.deepEqual(await worker(event, context(execute)), { status: "settled" });
  entry.state = "ready";
  entry.action = "rollback";
  assert.deepEqual(await worker(event, context(execute)), { status: "observing" });
  assert.deepEqual(await observer(event, context(observe)), { status: "settled" });
  entry.target = { ...target, scope: { ...pointer.scope, application: "foreign" } };
  await assert.rejects(worker(event, context(execute)), /outcome unconfirmed/);
  assert.deepEqual(calls, ["publish", "observe", "rollback", "observe"]);
});
