import { createHash } from "node:crypto";
import { normalizeDomainHostname } from "../../../owner-view/aws-accounts/domain-dns-provider.mjs";

const revisionKey = "WebsiteReleaseRevision";
const digest = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const segment = /^[a-z0-9][a-z0-9-]{0,47}$/;
const siteKeyPattern = /^[a-z0-9][a-z0-9-]{0,39}$/;
const ready = new Set(["CREATE_COMPLETE", "UPDATE_COMPLETE", "UPDATE_ROLLBACK_COMPLETE"]);
const staticOnlyParameters = [revisionKey, "CustomerHostname", "SiteKey", "CertificateArn"];

function validScope(scope) {
  return scope?.environment === "production" && typeof scope.organization === "string" && uuid.test(scope.organization) &&
    [scope.project, scope.application].every(id => typeof id === "string" && segment.test(id));
}

function parametersOf(entries) {
  if (!Array.isArray(entries)) return null;
  const parameters = new Map();
  for (const entry of entries) {
    if (typeof entry?.ParameterKey !== "string" || typeof entry.ParameterValue !== "string" ||
        parameters.has(entry.ParameterKey)) return null;
    parameters.set(entry.ParameterKey, entry.ParameterValue);
  }
  return parameters;
}

// Inputs come from protected Work selection and the registered target binding.
// A customer request cannot choose stack IDs, provider parameters or artifact digests.
export function prepareProductionStaticRelease({ operationId, action, scope, target, fromRevision, toRevision },
  { stack, template }) {
  if (typeof operationId !== "string" || !uuid.test(operationId) || !["publish", "rollback"].includes(action) ||
      !validScope(scope) ||
      !["organization", "project", "application", "environment"].every(
        field => scope[field] === target?.scope?.[field]) ||
      typeof fromRevision !== "string" || !digest.test(fromRevision) || typeof toRevision !== "string" ||
      !digest.test(toRevision) || fromRevision === toRevision || typeof target.stackId !== "string" ||
      typeof target.templateDigest !== "string" || !digest.test(target.templateDigest)) return null;
  const stackArn = /^arn:aws:cloudformation:us-east-2:([0-9]{12}):stack\/[A-Za-z][-A-Za-z0-9]{0,127}\/([a-f0-9-]{36})$/.exec(target.stackId);
  const hostname = normalizeDomainHostname(target.hostname);
  const origin = normalizeDomainHostname(target.origin);
  if (!stackArn || !uuid.test(stackArn[2]) || !hostname || hostname !== target.hostname ||
      !origin || origin !== target.origin || !origin.endsWith(".s3.us-east-2.amazonaws.com") ||
      typeof target.distributionId !== "string" || !/^[A-Z0-9]{5,32}$/.test(target.distributionId) ||
      typeof target.siteKey !== "string" || !siteKeyPattern.test(target.siteKey) ||
      stack?.StackId !== target.stackId || !ready.has(stack.StackStatus) || typeof template !== "string" ||
      createHash("sha256").update(template).digest("hex") !== target.templateDigest) return null;
  const parameters = parametersOf(stack.Parameters);
  if (parameters?.get(revisionKey) !== fromRevision || parameters.get("CustomerHostname") !== hostname ||
      parameters.get("SiteKey") !== target.siteKey) return null;
  const staticOnly = parameters.size === staticOnlyParameters.length && staticOnlyParameters.every(key => parameters.has(key));
  if (!staticOnly && parameters.get("TrafficMode") !== "live") return null;

  const name = `paige-release-${operationId}`;
  const request = {
    StackName: target.stackId,
    ChangeSetName: name,
    ChangeSetType: "UPDATE",
    UsePreviousTemplate: true,
    ClientToken: name,
    Parameters: [...parameters.keys()].sort().map(ParameterKey => ParameterKey === revisionKey
      ? { ParameterKey, ParameterValue: toRevision } : { ParameterKey, UsePreviousValue: true }),
  };
  const changeSetArn = `arn:aws:cloudformation:us-east-2:${stackArn[1]}:changeSet/${name}/`;
  const stackId = target.stackId;
  const distributionId = target.distributionId;
  const before = parameters;

  function verifyChangeSet(changeSet, templateBody) {
    if (changeSet?.StackId !== stackId || changeSet.ChangeSetName !== name ||
        typeof changeSet.ChangeSetId !== "string" || !changeSet.ChangeSetId.startsWith(changeSetArn) ||
        !uuid.test(changeSet.ChangeSetId.slice(changeSetArn.length)) || changeSet.Status !== "CREATE_COMPLETE" ||
        changeSet.ExecutionStatus !== "AVAILABLE" || changeSet.NextToken || changeSet.IncludeNestedStacks ||
        templateBody !== template || !Array.isArray(changeSet.Parameters) || changeSet.Parameters.length !== before.size ||
        !Array.isArray(changeSet.Changes) || changeSet.Changes.length !== 1) return false;
    const seen = new Set();
    for (const setting of changeSet.Parameters) {
      const key = setting?.ParameterKey;
      if (!before.has(key) || seen.has(key)) return false;
      seen.add(key);
      if (key === revisionKey) {
        if (setting.ParameterValue !== toRevision || setting.UsePreviousValue) return false;
      } else if (setting.ParameterValue === undefined) {
        if (setting.UsePreviousValue !== true) return false;
      } else if (setting.ParameterValue !== before.get(key)) return false;
    }
    const { Type, ResourceChange: change } = changeSet.Changes[0] ?? {};
    return Type === "Resource" && change?.LogicalResourceId === "Edge" &&
      change.ResourceType === "AWS::CloudFront::Distribution" && change.PhysicalResourceId === distributionId &&
      change.Action === "Modify" && change.Replacement === "False" &&
      Array.isArray(change.Scope) && change.Scope.length === 1 && change.Scope[0] === "Properties";
  }

  // Provider readback proves edge application. A canonical HTTPS content
  // check remains a separate input before the customer release is settled.
  function edgeMatches(distribution, revision) {
    const config = distribution?.DistributionConfig;
    const origins = config?.Origins?.Items;
    const release = Array.isArray(origins) && origins.filter(item => item?.Id === "release");
    return (revision === fromRevision || revision === toRevision) && distribution?.Id === distributionId &&
      distribution.Status === "Deployed" && config?.Enabled === true && config.Aliases?.Quantity === 1 &&
      Array.isArray(config.Aliases.Items) && config.Aliases.Items.length === 1 && config.Aliases.Items[0] === hostname &&
      config.DefaultCacheBehavior?.TargetOriginId === "release" && release?.length === 1 &&
      release[0].DomainName === origin && release[0].OriginPath === `/releases/${revision}`;
  }

  return { request, verifyChangeSet, edgeMatches, staticOnly };
}

// The worker supplies a fixed provider identity. claimExecution must reserve
// the exact current Work, cost reservation and change set before a send.
export function createProductionStaticReleaseExecutor({ readExecution, readCurrent, readChangeSet, claimExecution, execute, clock = Date.now }) {
  if (![readExecution, readCurrent, readChangeSet, claimExecution, execute].every(port => typeof port === "function")) {
    throw new TypeError("A protected production release journal and provider are required");
  }

  return async function executeRelease({ selection, changeSetId, promotion }, signal) {
    if (signal.aborted || typeof changeSetId !== "string" || !validScope(selection?.scope) ||
        ![selection.actor, selection.workId, selection.operationId].every(id => typeof id === "string" && uuid.test(id)) ||
        !Number.isSafeInteger(selection.attempt) || selection.attempt < 1) return { status: "unavailable" };
    const selected = structuredClone(selection);
    const journal = await readExecution({ selection: selected, changeSetId }, signal).catch(() => null);
    if (journal === "prior") return { status: "reconcile" };
    if (journal !== "unclaimed") return { status: "unavailable" };
    const current = await readCurrent(selected, signal).catch(() => null);
    if (!current) return { status: "unavailable" };
    const plan = prepareProductionStaticRelease(selected, current);
    if (!plan || !plan.edgeMatches(current.distribution, selected.fromRevision)) return { status: "stale" };
    const inspected = await readChangeSet(plan.request.StackName, changeSetId, signal).catch(() => null);
    if (inspected?.changeSet?.ChangeSetId !== changeSetId ||
        !plan.verifyChangeSet(inspected.changeSet, inspected.template) || signal.aborted) return { status: "unavailable" };
    const token = plan.request.ClientToken;
    const claim = await claimExecution({ selection: selected, changeSetId, token,
      ...(promotion && { promotion: structuredClone(promotion) }) }, signal).catch(() => ({ status: "unknown" }));
    if (["prior", "unknown"].includes(claim?.status)) return { status: "reconcile" };
    if (claim?.status !== "fresh") return { status: "unavailable" };
    // A lost acknowledgement or cancellation after the claim is reconciled
    // through original Work and provider readback before another send.
    const cutoff = typeof claim.cutoff === "string" && /(?:Z|[+-]\d\d:\d\d)$/.test(claim.cutoff) ? Date.parse(claim.cutoff) : NaN;
    const remaining = cutoff - clock();
    if (signal.aborted || !Number.isFinite(remaining) || remaining <= 0) return { status: "reconcile" };
    try {
      await execute({ ChangeSetName: changeSetId, StackName: plan.request.StackName,
        ClientRequestToken: token, DisableRollback: false }, signal, cutoff);
      return { status: "accepted" };
    } catch {
      return { status: "reconcile" };
    }
  };
}
