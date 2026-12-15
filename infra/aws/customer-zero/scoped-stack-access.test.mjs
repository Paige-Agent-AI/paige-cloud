import assert from "node:assert/strict";
import test from "node:test";
import { planScopedStackExecution, planScopedStackCleanup } from "./scoped-stack-access.mjs";

const execution = {
  "stackArn": "arn:aws:cloudformation:us-east-2:123456789012:stack/paige-synthetic/1f9106ca-0189-493a-8f85-4cfc210ef028",
  "changeSetArn": "arn:aws:cloudformation:us-east-2:123456789012:changeSet/reviewed-a987/d7578724-fdfa-4a35-8c78-99848f33ca20",
  "executionRoleArn": "arn:aws:iam::123456789012:role/paige-cloud/qualification-aurora",
  "attemptId": "4311fb73-aaa9-4dbd-a701-221d693f134d",
  "executeBefore": "2026-12-03T01:25:00Z",
  "operation": "execute_change_set"
};
const cleanup = {
  "stackArn": "arn:aws:cloudformation:us-east-2:123456789012:stack/paige-synthetic/1f9106ca-0189-493a-8f85-4cfc210ef028",
  "executionRoleArn": "arn:aws:iam::123456789012:role/paige-cloud/qualification-aurora",
  "attemptId": "04a6cde7-19fb-4b3f-a84f-aed9c4e1d19c",
  "operation": "delete_disposable_stack",
  "cleanupBefore": "2026-12-03T02:05:00Z"
};
const scope = {
  "region": "us-east-2",
  "accountId": "123456789012",
  "now": 1796259600000
};
const afterExecution = { ...scope, now: Date.parse("2026-12-03T01:30:00Z") };

test("executes only the exact approved resources before expiry", () => {
  const { request, sessionPolicy } = planScopedStackExecution(execution, scope);
  assert.deepEqual(request, {
    StackName: execution.stackArn,
    ChangeSetName: execution.changeSetArn,
    ClientRequestToken: "execute-" + execution.attemptId
  });
  assert.deepEqual(sessionPolicy.Statement, [{
    Effect: "Allow",
    Action: "cloudformation:ExecuteChangeSet",
    Resource: execution.stackArn,
    Condition: {
      StringEquals: { "aws:RequestedRegion": scope.region, "cloudformation:ChangeSetName": "reviewed-a987" },
      DateLessThan: { "aws:CurrentTime": "2026-12-03T01:25:00.000Z" }
    }
  }]);
});

test("can renew the separate cleanup authority after execution closes", () => {
  const { request, sessionPolicy } = planScopedStackCleanup(cleanup, afterExecution);
  const deadline = { "aws:CurrentTime": "2026-12-03T02:05:00.000Z" };
  assert.deepEqual(request, {
    StackName: cleanup.stackArn,
    RoleARN: cleanup.executionRoleArn,
    ClientRequestToken: "cleanup-" + cleanup.attemptId
  });
  assert.deepEqual(sessionPolicy.Statement, [
    {
      Effect: "Allow", Action: "cloudformation:DeleteStack", Resource: cleanup.stackArn,
      Condition: { StringEquals: { "aws:RequestedRegion": scope.region, "cloudformation:RoleArn": cleanup.executionRoleArn }, DateLessThan: deadline }
    },
    {
      Effect: "Allow", Action: ["cloudformation:DescribeStacks", "cloudformation:ListStackResources", "cloudformation:DescribeStackEvents"], Resource: cleanup.stackArn,
      Condition: { StringEquals: { "aws:RequestedRegion": scope.region } }
    },
    {
      Effect: "Allow", Action: "iam:PassRole", Resource: cleanup.executionRoleArn,
      Condition: { StringEquals: { "iam:PassedToService": "cloudformation.amazonaws.com" }, DateLessThan: deadline }
    }
  ]);
  assert.deepEqual(planScopedStackCleanup(cleanup, { ...afterExecution, now: afterExecution.now + 2000 }).request, request);
  assert.throws(() => planScopedStackExecution(execution, afterExecution), /deadline/);
  assert.throws(() => planScopedStackCleanup(execution, afterExecution), /approval/);
  assert.throws(() => planScopedStackCleanup(cleanup, { ...scope, now: Date.parse(cleanup.cleanupBefore) }), /deadline/);
});

test("rejects foreign, unqualified, malformed and expired inputs", () => {
  for (const change of [
    { stackArn: execution.stackArn.replace("us-east-2", "us-west-2") },
    { changeSetArn: execution.changeSetArn.replace("123456789012", "111111111111") },
    { executionRoleArn: execution.executionRoleArn.replace("123456789012", "111111111111") },
    { executionRoleArn: "arn:aws:iam::123456789012:role/*" },
    { stackArn: execution.stackArn.replace(/[^/]+$/, "*") },
    { changeSetArn: "reviewed-a987" },
    { attemptId: "wrong" },
    { executeBefore: "2027-02-30T01:00:00Z" },
    { executeBefore: "2026-12-03T01:00:00Z" },
    { executeBefore: "2026-12-03T02:25:00+01:00" }
  ]) {
    assert.throws(() => planScopedStackExecution({ ...execution, ...change }, scope));
  }
  assert.throws(() => planScopedStackExecution(execution, { ...scope, region: "us-west-2" }), /scope/);
  assert.throws(() => planScopedStackCleanup({ ...cleanup, executionRoleArn: "arn:aws:iam::111111111111:role/other" }, afterExecution), /scope/);
});
