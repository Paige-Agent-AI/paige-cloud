import { createHash } from "node:crypto";
import { planScopedStackExecution } from "./scoped-stack-access.mjs";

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
  if (stack?.StackId !== stackArn || stack.StackStatus !== "REVIEW_IN_PROGRESS" ||
      stack.EnableTerminationProtection || stack.ParentId || stack.RootId ||
      (stack.RoleARN !== undefined && stack.RoleARN !== executionRoleArn)) {
    throw new Error("Disposable-stack state or role is unverified");
  }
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
