import { createHash } from "node:crypto";
import { planScopedStackCleanup, planScopedStackExecution } from "./scoped-stack-access.mjs";

const sha256 = /^[a-f0-9]{64}$/;

function asParameters(parameters) {
  if (!Array.isArray(parameters)) return null;
  const values = new Map();
  for (const parameter of parameters) {
    const { ParameterKey, ParameterValue, UsePreviousValue, ResolvedValue } = parameter ?? {};
    if (typeof ParameterKey !== "string" || !ParameterKey || typeof ParameterValue !== "string" ||
        values.has(ParameterKey) || UsePreviousValue || ResolvedValue !== undefined) return null;
    values.set(ParameterKey, ParameterValue);
  }
  return values;
}

function sameParameters(parameters, expected) {
  const values = asParameters(parameters);
  return values?.size === expected.size &&
    [...expected].every(([key, value]) => values.get(key) === value);
}

function sameCapabilities(returned, approved) {
  return Array.isArray(returned) && returned.length === approved.length &&
    new Set(returned).size === approved.length && approved.every(capability => returned.includes(capability));
}

function verifiedTemplateReadback(readback, changeSetArn, stackArn, stage, digest) {
  const { request, response } = readback ?? {};
  return request?.ChangeSetName === changeSetArn && request.StackName === stackArn &&
    request.TemplateStage === stage && typeof response?.TemplateBody === "string" &&
    Array.isArray(response.StagesAvailable) && response.StagesAvailable.includes(stage) &&
    createHash("sha256").update(response.TemplateBody).digest("hex") === digest;
}

function assertDisposableStackState(stack, { stackArn, executionRoleArn }) {
  if (stack?.StackId !== stackArn || stack.StackStatus !== "REVIEW_IN_PROGRESS" ||
      stack.EnableTerminationProtection || stack.ParentId || stack.RootId ||
      (stack.RoleARN !== undefined && stack.RoleARN !== executionRoleArn)) {
    throw new Error("Disposable-stack state or role is unverified");
  }
}

// The original Work dispatcher supplies the recorded creation receipt and a
// trusted, read-only CloudFormation adapter for the already approved AWS scope.
export async function readVerifiedDisposableStackExecution(approved, providerScope, creation, read) {
  const planned = planScopedStackExecution(approved, providerScope);
  const { StackName, ChangeSetName } = planned.request;
  const stackResponse = await read("DescribeStacks", { StackName });
  if (stackResponse?.NextToken !== undefined ||
      !Array.isArray(stackResponse?.Stacks) || stackResponse.Stacks.length !== 1) {
    throw new Error("Disposable-stack readback is incomplete");
  }
  const [stack] = stackResponse.Stacks;
  assertDisposableStackState(stack, approved);

  async function capture(operation, request) {
    return { request, response: await read(operation, { ...request }) };
  }

  const [changeSetRead, siblings, originalTemplate, processedTemplate] = await Promise.all([
    capture("DescribeChangeSet", { StackName, ChangeSetName }),
    capture("ListChangeSets", { StackName }),
    capture("GetTemplate", { StackName, ChangeSetName, TemplateStage: "Original" }),
    capture("GetTemplate", { StackName, ChangeSetName, TemplateStage: "Processed" }),
  ]);
  return planVerifiedDisposableStackExecution(approved, providerScope, {
    creation, stack, changeSetRead, siblings, originalTemplate, processedTemplate,
  });
}

// Call from the original Work dispatcher while its single-writer claim is held.
// The request/response pair belongs to the recorded CreateChangeSet attempt.
// The remaining evidence is direct, current readback of the same provider target.
export function planVerifiedDisposableStackExecution(approved, providerScope, evidence) {
  const planned = planScopedStackExecution(approved, providerScope);
  const { stackArn, changeSetArn, executionRoleArn, templateSha256, processedTemplateSha256,
    stackName, parameters, capabilities, resourceTypes, attemptId } = approved;
  const expected = asParameters(parameters);
  if (!expected || typeof templateSha256 !== "string" || !sha256.test(templateSha256) ||
      typeof processedTemplateSha256 !== "string" || !sha256.test(processedTemplateSha256) ||
      typeof stackName !== "string" || !stackName || stackArn.split("/")[1] !== stackName ||
      !Array.isArray(capabilities) || capabilities.length > 1 ||
      capabilities.some(capability => capability !== "CAPABILITY_NAMED_IAM") ||
      !Array.isArray(resourceTypes) || resourceTypes.length === 0 ||
      new Set(resourceTypes).size !== resourceTypes.length ||
      resourceTypes.some(type => typeof type !== "string" || !type.startsWith("AWS::") ||
        type.startsWith("AWS::CloudFormation::"))) {
    throw new Error("Missing reviewed disposable-stack inputs");
  }

  const { creation, stack, changeSetRead, siblings, originalTemplate, processedTemplate } = evidence ?? {};
  const { request, response } = creation ?? {};
  if (creation?.attemptId !== attemptId || response?.Id !== changeSetArn || response?.StackId !== stackArn ||
      request?.StackName !== stackName || request.ChangeSetName !== changeSetArn.split("/")[1] ||
      request.ClientToken !== "create-" + attemptId ||
      request.ChangeSetType !== "CREATE" ||
      request.RoleARN !== executionRoleArn || request.OnStackFailure !== "ROLLBACK" ||
      request.IncludeNestedStacks || request.ImportExistingResources ||
      !sameParameters(request.Parameters, expected) || !sameCapabilities(request.Capabilities ?? [], capabilities)) {
    throw new Error("Recorded change-set creation does not match approval");
  }
  assertDisposableStackState(stack, approved);
  const changeSet = changeSetRead?.response;
  if (changeSetRead?.request?.ChangeSetName !== changeSetArn ||
      changeSetRead.request.StackName !== stackArn || changeSetRead.request.NextToken !== undefined ||
      changeSet?.ChangeSetId !== changeSetArn || changeSet.StackId !== stackArn ||
      changeSet.Status !== "CREATE_COMPLETE" || changeSet.ExecutionStatus !== "AVAILABLE" ||
      changeSet.OnStackFailure !== "ROLLBACK" || changeSet.IncludeNestedStacks || changeSet.ImportExistingResources ||
      changeSet.ParentChangeSetId || changeSet.RootChangeSetId || changeSet.NextToken ||
      !sameParameters(changeSet.Parameters, expected) || !sameCapabilities(changeSet.Capabilities ?? [], capabilities) ||
      !Array.isArray(changeSet.Changes) || changeSet.Changes.length === 0 ||
      changeSet.Changes.some(change => change?.Type !== "Resource" || change.ResourceChange?.Action !== "Add" ||
        !resourceTypes.includes(change.ResourceChange.ResourceType)) ||
      new Set(changeSet.Changes.map(change => change.ResourceChange.ResourceType)).size !== resourceTypes.length) {
    throw new Error("Change set is incomplete, nested, or inconsistent with approval");
  }
  const siblingResult = siblings?.response;
  if (siblings?.request?.StackName !== stackArn || siblings.request.NextToken !== undefined || siblingResult?.NextToken ||
      !Array.isArray(siblingResult?.Summaries) || siblingResult.Summaries.length !== 1 ||
      siblingResult.Summaries[0]?.ChangeSetId !== changeSetArn) {
    throw new Error("Unreviewed sibling change sets would be affected");
  }
  if (!verifiedTemplateReadback(originalTemplate, changeSetArn, stackArn, "Original", templateSha256) ||
      !verifiedTemplateReadback(processedTemplate, changeSetArn, stackArn, "Processed", processedTemplateSha256)) {
    throw new Error("Provider template bytes do not match the reviewed artifact");
  }
  return planned;
}

// Verify CloudFormation's deletion record against the exact physical resources
// captured before dispatch. Work still needs native service readback for
// effects outside the stack lifecycle before releasing a financial reservation.
export function verifyDisposableStackDeletion(approved, providerScope, evidence) {
  const { dispatch, stackRead, eventRead, resourcePages } = evidence ?? {};
  const planned = planScopedStackCleanup(approved, { ...providerScope, now: dispatch?.startedAt });
  const { stackArn } = approved;
  const { StackName, RoleARN, ClientRequestToken } = dispatch?.request ?? {};
  if (!Number.isFinite(dispatch?.startedAt) || !Number.isFinite(providerScope?.now) ||
      dispatch.startedAt > providerScope.now || StackName !== stackArn ||
      RoleARN !== planned.request.RoleARN || ClientRequestToken !== planned.request.ClientRequestToken ||
      dispatch.request.DeletionMode !== undefined || dispatch.request.RetainResources !== undefined ||
      !Array.isArray(dispatch.resources) || dispatch.resources.length === 0) {
    throw new Error("Original disposable-stack cleanup dispatch is unverified");
  }
  const expected = new Map();
  for (const resource of dispatch.resources) {
    if (typeof resource?.LogicalResourceId !== "string" || !resource.LogicalResourceId ||
        typeof resource.PhysicalResourceId !== "string" || !resource.PhysicalResourceId ||
        typeof resource.ResourceType !== "string" || !resource.ResourceType.startsWith("AWS::") ||
        resource.ResourceType.startsWith("AWS::CloudFormation::") || expected.has(resource.LogicalResourceId)) {
      throw new Error("Original disposable-stack resource manifest is invalid");
    }
    expected.set(resource.LogicalResourceId, resource);
  }

  const stack = stackRead?.response?.Stacks?.[0];
  const deletedAt = providerTime(stack?.DeletionTime);
  if (stackRead?.request?.StackName !== stackArn || stackRead.request.NextToken !== undefined ||
      stackRead.response?.NextToken !== undefined || stackRead.response?.Stacks?.length !== 1 ||
      stack?.StackId !== stackArn || stack.StackStatus !== "DELETE_COMPLETE" ||
      stack.ParentId || stack.RootId || !Number.isFinite(deletedAt) ||
      deletedAt < dispatch.startedAt || deletedAt > providerScope.now) {
    throw new Error("Disposable stack deletion is unverified");
  }
  // A completed stack alone cannot identify the Work dispatch. An independent
  // expiry backstop or administrator can delete the same physical target.
  const events = eventRead?.response?.StackEvents;
  if (eventRead?.request?.StackName !== stackArn || eventRead.request.NextToken !== undefined ||
      !Array.isArray(events)) {
    throw new Error("Missing exact disposable-stack deletion event readback");
  }
  const terminal = events.find(event => event?.StackId === stackArn && event.PhysicalResourceId === stackArn &&
    event.ResourceType === "AWS::CloudFormation::Stack" && event.ResourceStatus === "DELETE_COMPLETE" &&
    event.ClientRequestToken === planned.request.ClientRequestToken);
  const terminalAt = providerTime(terminal?.Timestamp);
  if (typeof terminal?.EventId !== "string" || !terminal.EventId || !Number.isFinite(terminalAt) ||
      terminalAt < deletedAt || terminalAt > providerScope.now) {
    throw new Error("Disposable stack deletion was not attributed to the original Work dispatch");
  }
  if (!Array.isArray(resourcePages) || resourcePages.length === 0) {
    throw new Error("Missing disposable-stack resource readback");
  }
  const seenTokens = new Set();
  let nextToken;
  for (const [index, page] of resourcePages.entries()) {
    if (page?.request?.StackName !== stackArn || page.request.NextToken !== nextToken ||
        (index > 0 && nextToken === undefined) || !Array.isArray(page.response?.StackResourceSummaries)) {
      throw new Error("Incomplete or unrelated disposable-stack resource readback");
    }
    nextToken = page.response.NextToken;
    if (nextToken !== undefined && (typeof nextToken !== "string" || !nextToken || seenTokens.has(nextToken))) {
      throw new Error("Invalid disposable-stack resource pagination");
    }
    seenTokens.add(nextToken);
    for (const resource of page.response.StackResourceSummaries) {
      const prior = expected.get(resource?.LogicalResourceId);
      if (!prior || prior.PhysicalResourceId !== resource.PhysicalResourceId ||
          prior.ResourceType !== resource.ResourceType || resource.ResourceStatus !== "DELETE_COMPLETE") {
        throw new Error("A disposable-stack physical resource is retained or unverified");
      }
      expected.delete(resource.LogicalResourceId);
    }
  }
  if (nextToken !== undefined || expected.size !== 0) {
    throw new Error("Incomplete disposable-stack resource readback");
  }
  return {
    stackArn, cleanupAttemptId: approved.attemptId, deletedAt,
    providerEventId: terminal.EventId, completedAt: terminalAt, deletedResourceCount: dispatch.resources.length,
  };
}

function providerTime(value) {
  return value instanceof Date ? value.getTime() : value;
}
