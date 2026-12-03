import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { planVerifiedDisposableStackExecution } from "./scoped-stack-evidence.mjs";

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
