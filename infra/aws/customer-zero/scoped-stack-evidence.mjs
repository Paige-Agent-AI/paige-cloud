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

function verifiedCleanupDispatch(approved, providerScope, dispatch) {
  const planned = planScopedStackCleanup(approved, { ...providerScope, now: dispatch?.startedAt });
  const request = dispatch?.request ?? {};
  if (!Number.isFinite(dispatch?.startedAt) || !Number.isFinite(providerScope?.now) ||
      dispatch.startedAt > providerScope.now ||
      Object.keys(request).length !== Object.keys(planned.request).length ||
      Object.entries(planned.request).some(([key, value]) => !Object.hasOwn(request, key) || request[key] !== value) ||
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
    expected.set(resource.LogicalResourceId, {
      PhysicalResourceId: resource.PhysicalResourceId,
      ResourceType: resource.ResourceType,
    });
  }
  return { planned, expected };
}

function verifiedDeletionTime(stackArn, stackRead, startedAt, now) {
  const stack = stackRead?.response?.Stacks?.[0];
  const deletedAt = providerTime(stack?.DeletionTime);
  if (stackRead?.request?.StackName !== stackArn || stackRead.request.NextToken !== undefined ||
      (stackRead.response?.NextToken ?? undefined) !== undefined || stackRead.response?.Stacks?.length !== 1 ||
      stack?.StackId !== stackArn || stack.StackStatus !== "DELETE_COMPLETE" ||
      stack.ParentId || stack.RootId || !Number.isFinite(deletedAt) ||
      deletedAt < startedAt || deletedAt > now) {
    throw new Error("Disposable stack deletion is unverified");
  }
  return deletedAt;
}

function nextReadbackPage(response, usedTokens, kind = "readback") {
  const token = response?.NextToken ?? undefined;
  if (token !== undefined && (typeof token !== "string" || !token || usedTokens.has(token))) {
    throw new Error(`Invalid disposable-stack ${kind} pagination`);
  }
  if (token !== undefined) usedTokens.add(token);
  return token;
}

function matchesDeletionEvent(event, stackArn, token) {
  return event?.StackId === stackArn && event.PhysicalResourceId === stackArn &&
    event.ResourceType === "AWS::CloudFormation::Stack" && event.ResourceStatus === "DELETE_COMPLETE" &&
    event.ClientRequestToken === token;
}

function verifiedDeletionEvent(eventPages, stackArn, token, deletedAt, now) {
  if (!Array.isArray(eventPages) || eventPages.length === 0) {
    throw new Error("Missing exact disposable-stack deletion event readback");
  }
  const usedTokens = new Set();
  let nextToken;
  let terminal;
  for (const [index, page] of eventPages.entries()) {
    const events = page?.response?.StackEvents;
    if (page?.request?.StackName !== stackArn || page.request.NextToken !== nextToken ||
        (index > 0 && nextToken === undefined) || !Array.isArray(events)) {
      throw new Error("Missing exact disposable-stack deletion event readback");
    }
    nextToken = nextReadbackPage(page.response, usedTokens);
    terminal = events.find(event => matchesDeletionEvent(event, stackArn, token));
    if (terminal) break;
  }
  const terminalAt = providerTime(terminal?.Timestamp);
  if (typeof terminal?.EventId !== "string" || !terminal.EventId || !Number.isFinite(terminalAt) ||
      terminalAt < deletedAt || terminalAt > now) {
    throw new Error("Disposable stack deletion was not attributed to the original Work dispatch");
  }
  return { providerEventId: terminal.EventId, completedAt: terminalAt };
}

async function readStackPages(read, operation, stackArn, stop) {
  const pages = [];
  const usedTokens = new Set();
  let nextToken;
  // Disposable stacks are bounded. Never keep a Work attempt reading an
  // unbounded provider history or release the reservation on partial evidence.
  for (let page = 0; page < 100; page++) {
    const request = { StackName: stackArn, ...(nextToken === undefined ? {} : { NextToken: nextToken }) };
    const response = await read(operation, { ...request });
    pages.push({ request, response });
    nextToken = nextReadbackPage(response, usedTokens);
    if (nextToken === undefined || stop?.(response)) return pages;
  }
  throw new Error("Disposable-stack readback pagination exceeds the bounded collection limit");
}

export async function readVerifiedDisposableStackDeletion(approved, providerScope, dispatch, read) {
  const { planned, expected } = verifiedCleanupDispatch(approved, providerScope, dispatch);
  const { stackArn, attemptId: cleanupAttemptId } = approved;
  const { startedAt } = dispatch;
  const deletedResourceCount = expected.size;
  const { now } = providerScope;
  const token = planned.request.ClientRequestToken;
  const stackRead = {
    request: { StackName: stackArn },
    response: await read("DescribeStacks", { StackName: stackArn }),
  };
  const deletedAt = verifiedDeletionTime(stackArn, stackRead, startedAt, now);
  // The stack status alone cannot distinguish Work's cleanup from an
  // independent expiry backstop or administrator acting on the same stack.
  const eventPages = await readStackPages(read, "DescribeStackEvents", stackArn, response =>
    Array.isArray(response?.StackEvents) &&
    response.StackEvents.some(event => matchesDeletionEvent(event, stackArn, token)));
  const terminal = verifiedDeletionEvent(eventPages, stackArn, token, deletedAt, now);
  const resourcePages = await readStackPages(read, "ListStackResources", stackArn);
  verifyDeletedResources(stackArn, resourcePages, expected);
  return { stackArn, cleanupAttemptId, deletedAt, ...terminal, deletedResourceCount };
}

function verifyDeletedResources(stackArn, resourcePages, expected) {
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
    nextToken = nextReadbackPage(page.response, seenTokens, "resource");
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
}

// Work must still verify native services for effects outside the stack
// lifecycle before releasing the financial reservation.
export function verifyDisposableStackDeletion(approved, providerScope, evidence) {
  const { dispatch, stackRead, eventRead, resourcePages } = evidence ?? {};
  const { planned, expected } = verifiedCleanupDispatch(approved, providerScope, dispatch);
  const { stackArn } = approved;
  const { now } = providerScope;
  const deletedAt = verifiedDeletionTime(stackArn, stackRead, dispatch.startedAt, now);
  const terminal = verifiedDeletionEvent([eventRead], stackArn, planned.request.ClientRequestToken, deletedAt, now);
  verifyDeletedResources(stackArn, resourcePages, expected);
  return { stackArn, cleanupAttemptId: approved.attemptId, deletedAt, ...terminal, deletedResourceCount: dispatch.resources.length };
}

function providerTime(value) {
  return value instanceof Date ? value.getTime() : value;
}
