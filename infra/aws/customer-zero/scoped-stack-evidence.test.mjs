import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  planVerifiedDisposableStackExecution, readVerifiedDisposableStackDeletion,
  readVerifiedDisposableStackExecution, verifyDisposableStackDeletion,
} from "./scoped-stack-evidence.mjs";

const accountId = "123456789012";
const region = "us-east-2";
const prefix = `arn:aws:cloudformation:${region}:${accountId}:`;
const stackArn = prefix + "stack/qa-rail/1f9106ca-0189-493a-8f85-4cfc210ef028";
const changeSetArn = prefix + "changeSet/reviewed-a987/d7578724-fdfa-4a35-8c78-99848f33ca20";
const parameters = [{ ParameterKey: "Attempt", ParameterValue: "one" }];
const template = '{"Resources":{"Db":{"Type":"AWS::RDS::DBCluster"}}}';
const approved = {
  operation: "execute_change_set",
  stackArn, changeSetArn, stackName: "qa-rail", parameters, capabilities: ["CAPABILITY_NAMED_IAM"],
  resourceTypes: ["AWS::RDS::DBCluster"],
  executionRoleArn: `arn:aws:iam::${accountId}:role/paige-cloud/qualification/qa-rail-stack`,
  attemptId: "4311fb73-aaa9-4dbd-a701-221d693f134d",
  executeBefore: "2026-12-03T02:00:00Z",
  templateSha256: createHash("sha256").update(template).digest("hex"),
  processedTemplateSha256: createHash("sha256").update(template).digest("hex"),
};
const scope = { accountId, region, now: Date.parse("2026-12-03T01:00:00Z") };
const response = {
  creation: {
    attemptId: approved.attemptId,
    request: {
      StackName: "qa-rail", ChangeSetName: "reviewed-a987", ChangeSetType: "CREATE",
      ClientToken: "create-" + approved.attemptId,
      RoleARN: approved.executionRoleArn, OnStackFailure: "ROLLBACK",
      Parameters: parameters, Capabilities: approved.capabilities,
    },
    response: { Id: changeSetArn, StackId: stackArn },
  },
  stack: { StackId: stackArn, StackStatus: "REVIEW_IN_PROGRESS", RoleARN: approved.executionRoleArn },
  changeSetRead: {
    request: { ChangeSetName: changeSetArn, StackName: stackArn },
    response: {
      ChangeSetId: changeSetArn, StackId: stackArn, Status: "CREATE_COMPLETE", ExecutionStatus: "AVAILABLE",
      OnStackFailure: "ROLLBACK", Parameters: parameters, Capabilities: approved.capabilities,
      Changes: [{ Type: "Resource", ResourceChange: { Action: "Add", ResourceType: "AWS::RDS::DBCluster" } }],
    },
  },
  siblings: { request: { StackName: stackArn }, response: { Summaries: [{ ChangeSetId: changeSetArn }] } },
  originalTemplate: {
    request: { ChangeSetName: changeSetArn, StackName: stackArn, TemplateStage: "Original" },
    response: { TemplateBody: template, StagesAvailable: ["Original", "Processed"] },
  },
  processedTemplate: {
    request: { ChangeSetName: changeSetArn, StackName: stackArn, TemplateStage: "Processed" },
    response: { TemplateBody: template, StagesAvailable: ["Original", "Processed"] },
  },
};

test("binds every provider preflight read to the approved stack and full change-set ARN", async () => {
  const requests = [];
  const replies = {
    DescribeStacks: { Stacks: [response.stack] },
    DescribeChangeSet: response.changeSetRead.response,
    ListChangeSets: response.siblings.response,
  };
  const result = await readVerifiedDisposableStackExecution(approved, scope, response.creation, async (operation, params) => {
    requests.push([operation, params]);
    if (operation !== "GetTemplate") return replies[operation];
    return params.TemplateStage === "Original" ? response.originalTemplate.response : response.processedTemplate.response;
  });
  assert.deepEqual(result, planVerifiedDisposableStackExecution(approved, scope, response));
  assert.deepEqual(requests, [
    ["DescribeStacks", { StackName: stackArn }],
    ["DescribeChangeSet", response.changeSetRead.request],
    ["ListChangeSets", response.siblings.request],
    ["GetTemplate", response.originalTemplate.request],
    ["GetTemplate", response.processedTemplate.request],
  ]);
});

test("halts provider reads for non-disposable, unrelated, or partial stack results", async () => {
  for (const providerReply of [
    { Stacks: [{ ...response.stack, StackStatus: "UPDATE_COMPLETE" }] },
    { Stacks: [{ ...response.stack, StackId: stackArn + "-other" }] },
    { Stacks: [response.stack], NextToken: "unrelated-page" },
  ]) {
    const requests = [];
    await assert.rejects(readVerifiedDisposableStackExecution(approved, scope, response.creation, async (operation, params) => {
      requests.push([operation, params]);
      return providerReply;
    }), /Disposable-stack/);
    assert.deepEqual(requests, [["DescribeStacks", { StackName: stackArn }]]);
  }
});

test("authorizes only the exact recorded disposable change set after checking the provider artifact", () => {
  const result = planVerifiedDisposableStackExecution(approved, scope, response);
  assert.equal(result.request.ChangeSetName, changeSetArn);
  assert.equal(result.request.ClientRequestToken, "execute-" + approved.attemptId);
  assert.throws(() => planVerifiedDisposableStackExecution(approved, scope, {
    ...response, originalTemplate: {
      ...response.originalTemplate, response: { ...response.originalTemplate.response, TemplateBody: template + "\n" },
    },
  }), /template bytes/);
  assert.throws(() => planVerifiedDisposableStackExecution(approved, scope, {
    ...response, processedTemplate: {
      ...response.processedTemplate, request: { ...response.processedTemplate.request, ChangeSetName: changeSetArn + "other" },
    },
  }), /template bytes/);
});

test("rejects role substitution, non-disposable stacks and retained effects", () => {
  for (const request of [
    { RoleARN: `arn:aws:iam::${accountId}:role/Administrator` },
    { OnStackFailure: "DO_NOTHING" },
    { ChangeSetType: "UPDATE" },
    { ClientToken: "unrelated-attempt" },
    { Parameters: [{ ParameterKey: "Attempt", UsePreviousValue: true }] },
  ]) {
    assert.throws(() => planVerifiedDisposableStackExecution(approved, scope, {
      ...response, creation: { ...response.creation, request: { ...response.creation.request, ...request } },
    }), /creation/);
  }
  assert.throws(() => planVerifiedDisposableStackExecution(approved, scope, {
    ...response, stack: { ...response.stack, StackStatus: "CREATE_COMPLETE" },
  }), /Disposable-stack/);
});

test("denies incomplete, nested, mismatched and sibling change sets", () => {
  for (const patch of [
    { NextToken: "next" }, { IncludeNestedStacks: true }, { ImportExistingResources: true },
    { ExecutionStatus: "OBSOLETE" }, { ChangeSetId: changeSetArn + "other" },
    { Changes: [{ Type: "Resource", ResourceChange: { Action: "Add", ResourceType: "Custom::anything" } }] },
  ]) {
    assert.throws(() => planVerifiedDisposableStackExecution(approved, scope, {
      ...response, changeSetRead: { ...response.changeSetRead, response: { ...response.changeSetRead.response, ...patch } },
    }), /Change set/);
  }
  assert.throws(() => planVerifiedDisposableStackExecution(approved, scope, {
    ...response, changeSetRead: {
      ...response.changeSetRead, request: { ...response.changeSetRead.request, NextToken: "continuation" },
    },
  }), /Change set/);
  for (const siblings of [
    { ...response.siblings, request: { StackName: stackArn + "other" } },
    { ...response.siblings, request: { ...response.siblings.request, NextToken: "continuation" } },
    { ...response.siblings, response: { ...response.siblings.response, NextToken: "next" } },
    { ...response.siblings, response: { Summaries: [...response.siblings.response.Summaries, { ChangeSetId: changeSetArn + "other" }] } },
  ]) {
    assert.throws(() => planVerifiedDisposableStackExecution(approved, scope, { ...response, siblings }), /sibling/);
  }
});

const cleanup = {
  operation: "delete_disposable_stack", stackArn, executionRoleArn: approved.executionRoleArn,
  attemptId: "0b34fb73-aaa9-4dbd-a701-221d693f134d",
  cleanupBefore: "2026-12-03T00:50:00Z",
};
const deletionTime = Date.parse("2026-12-03T00:49:00Z");
const terminalTime = deletionTime + 1_000;
const db = { LogicalResourceId: "Db", PhysicalResourceId: "original-db", ResourceType: "AWS::RDS::DBCluster" };
const role = { LogicalResourceId: "StackRole", PhysicalResourceId: "original-role", ResourceType: "AWS::IAM::Role" };
const deletion = {
  dispatch: {
    startedAt: Date.parse("2026-12-03T00:48:00Z"),
    request: { StackName: stackArn, RoleARN: cleanup.executionRoleArn, ClientRequestToken: "cleanup-" + cleanup.attemptId },
    resources: [db, role],
  },
  stackRead: {
    request: { StackName: stackArn },
    response: { Stacks: [{ StackId: stackArn, StackStatus: "DELETE_COMPLETE", DeletionTime: new Date(deletionTime) }] },
  },
  eventRead: {
    request: { StackName: stackArn },
    response: { StackEvents: [{ StackId: stackArn, PhysicalResourceId: stackArn,
      ResourceType: "AWS::CloudFormation::Stack", ResourceStatus: "DELETE_COMPLETE",
      EventId: "provider-terminal-event", Timestamp: new Date(terminalTime),
      ClientRequestToken: "cleanup-" + cleanup.attemptId }] },
  },
  resourcePages: [
    { request: { StackName: stackArn }, response: {
      StackResourceSummaries: [{ ...db, ResourceStatus: "DELETE_COMPLETE" }], NextToken: "page-2",
    } },
    { request: { StackName: stackArn, NextToken: "page-2" }, response: {
      StackResourceSummaries: [{ ...role, ResourceStatus: "DELETE_COMPLETE" }],
    } },
  ],
};

test("verifies a surviving deletion record and every original physical resource after the effect deadline", () => {
  assert.deepEqual(verifyDisposableStackDeletion(cleanup, scope, deletion), {
    stackArn, cleanupAttemptId: cleanup.attemptId, deletedAt: deletionTime,
    providerEventId: "provider-terminal-event", completedAt: terminalTime, deletedResourceCount: 2,
  });
});

test("a concurrent or background-provider deletion cannot be attributed to the authorized Work attempt", () => {
  for (const patch of [
    { ClientRequestToken: "expiry-backstop" }, { PhysicalResourceId: stackArn + "unrelated" },
    { ResourceType: "AWS::RDS::DBCluster" }, { ResourceStatus: "DELETE_IN_PROGRESS" },
    { Timestamp: new Date(deletionTime - 1) },
  ]) {
    assert.throws(() => verifyDisposableStackDeletion(cleanup, scope, {
      ...deletion, eventRead: { ...deletion.eventRead, response: {
        StackEvents: [{ ...deletion.eventRead.response.StackEvents[0], ...patch }],
      } },
    }), /attributed/);
  }
});

test("denies aliased cleanup, stale or unconfirmed deletion and forced or retained effects", () => {
  for (const patch of [
    { ClientRequestToken: "unrelated-cleanup" }, { RetainResources: [db.LogicalResourceId] },
    { DeletionMode: "FORCE_DELETE_STACK" },
  ]) {
    assert.throws(() => verifyDisposableStackDeletion(cleanup, scope, {
      ...deletion, dispatch: { ...deletion.dispatch, request: { ...deletion.dispatch.request, ...patch } },
    }), /cleanup dispatch/);
  }
  for (const patch of [
    { StackStatus: "DELETE_IN_PROGRESS" }, { DeletionTime: deletion.dispatch.startedAt - 1 }, { StackId: "same-name" },
  ]) {
    assert.throws(() => verifyDisposableStackDeletion(cleanup, scope, {
      ...deletion, stackRead: { ...deletion.stackRead, response: {
        Stacks: [{ ...deletion.stackRead.response.Stacks[0], ...patch }],
      } },
    }), /deletion is unverified/);
  }
  for (const patch of [{ ResourceStatus: "DELETE_SKIPPED" }, { PhysicalResourceId: "replacement-db" }]) {
    const pages = structuredClone(deletion.resourcePages);
    Object.assign(pages[0].response.StackResourceSummaries[0], patch);
    assert.throws(() => verifyDisposableStackDeletion(cleanup, scope, {
      ...deletion, resourcePages: pages,
    }), /physical resource/);
  }
});

test("keeps cleanup unverified on a partial resource inventory or invalid continuation", () => {
  const [first, last] = deletion.resourcePages;
  for (const resourcePages of [
    [first], [last], [first, { ...last, request: { StackName: "unrelated", NextToken: "page-2" } }],
    [first, { ...last, response: { ...last.response, NextToken: "page-2" } }],
  ]) {
    assert.throws(() => verifyDisposableStackDeletion(cleanup, scope, { ...deletion, resourcePages }),
      /resource readback|resource pagination/);
  }
});

test("reads cleanup evidence under one exact stack ARN and follows both provider page chains", async () => {
  const calls = [];
  const read = async (operation, request) => {
    calls.push([operation, request]);
    if (operation === "DescribeStacks") return { ...deletion.stackRead.response, NextToken: null };
    if (operation === "DescribeStackEvents") {
      return request.NextToken === "event-page-2"
        ? { ...deletion.eventRead.response, NextToken: "older-history" }
        : { StackEvents: [], NextToken: "event-page-2" };
    }
    assert.equal(operation, "ListStackResources");
    return deletion.resourcePages[request.NextToken ? 1 : 0].response;
  };
  assert.deepEqual(await readVerifiedDisposableStackDeletion(cleanup, scope, deletion.dispatch, read),
    verifyDisposableStackDeletion(cleanup, scope, deletion));
  assert.deepEqual(calls, [
    ["DescribeStacks", { StackName: stackArn }],
    ["DescribeStackEvents", { StackName: stackArn }],
    ["DescribeStackEvents", { StackName: stackArn, NextToken: "event-page-2" }],
    ["ListStackResources", { StackName: stackArn }],
    ["ListStackResources", { StackName: stackArn, NextToken: "page-2" }],
  ]);
});

test("refuses cleanup reads before provider access when Work dispatch or AWS scope differs", async () => {
  const noRead = () => assert.fail("provider must not be called");
  for (const patch of [
    { ClientRequestToken: "different-attempt" },
    { DeploymentConfig: { Mode: "EXPRESS" } },
    { RoleArn: cleanup.executionRoleArn },
  ]) {
    await assert.rejects(readVerifiedDisposableStackDeletion(cleanup, scope, {
      ...deletion.dispatch,
      request: { ...deletion.dispatch.request, ...patch },
    }, noRead), /cleanup dispatch/);
  }
  await assert.rejects(readVerifiedDisposableStackDeletion(cleanup, {
    ...scope, accountId: "999999999999",
  }, deletion.dispatch, noRead), /scope/);
});

test("asynchronous readback certifies only the Work inputs bound before the first await", async () => {
  const approved = { ...cleanup };
  const dispatch = structuredClone(deletion.dispatch);
  const read = async (operation, request) => {
    if (operation === "DescribeStacks") {
      approved.attemptId = "replaced-attempt";
      dispatch.startedAt = terminalTime + 1;
      dispatch.resources[0].PhysicalResourceId = "reassigned-db";
      dispatch.resources.pop();
      return deletion.stackRead.response;
    }
    if (operation === "DescribeStackEvents") return deletion.eventRead.response;
    return deletion.resourcePages[request.NextToken ? 1 : 0].response;
  };
  assert.deepEqual(await readVerifiedDisposableStackDeletion(approved, scope, dispatch, read),
    verifyDisposableStackDeletion(cleanup, scope, deletion));
});

test("stops before resource readback for unfinished deletion, a different attempt, and cyclic event pages", async () => {
  for (const failure of ["unfinished", "different-attempt", "cyclic"]) {
    const operations = [];
    const read = async (operation) => {
      operations.push(operation);
      if (operation === "DescribeStacks") {
        return failure === "unfinished"
          ? { Stacks: [{ ...deletion.stackRead.response.Stacks[0], StackStatus: "DELETE_IN_PROGRESS" }] }
          : deletion.stackRead.response;
      }
      assert.equal(operation, "DescribeStackEvents");
      return failure === "different-attempt"
        ? { StackEvents: [{ ...deletion.eventRead.response.StackEvents[0], ClientRequestToken: "expiry-backstop" }] }
        : { StackEvents: [], NextToken: "same-page" };
    };
    await assert.rejects(readVerifiedDisposableStackDeletion(cleanup, scope, deletion.dispatch, read),
      /deletion is unverified|not attributed|pagination/);
    assert.deepEqual(operations, [
      "DescribeStacks",
      ...Array(failure === "unfinished" ? 0 : failure === "cyclic" ? 2 : 1).fill("DescribeStackEvents"),
    ]);
  }
});

test("a retained resource, incomplete provider response or cyclic resource pages cannot certify cleanup", async () => {
  for (const response of [
    { StackResourceSummaries: [{ ...db, ResourceStatus: "DELETE_SKIPPED" }, { ...role, ResourceStatus: "DELETE_COMPLETE" }] },
    { StackResourceSummaries: [] },
    { StackResourceSummaries: [], NextToken: "same-page" },
  ]) {
    const read = async (operation) => {
      if (operation === "DescribeStacks") return deletion.stackRead.response;
      if (operation === "DescribeStackEvents") return deletion.eventRead.response;
      return response;
    };
    await assert.rejects(readVerifiedDisposableStackDeletion(cleanup, scope, deletion.dispatch, read),
      /physical resource|resource readback|pagination/);
  }
});
