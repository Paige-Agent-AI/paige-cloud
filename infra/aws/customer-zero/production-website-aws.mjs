import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { prepareProductionStaticRelease } from "./production-static-release.mjs";

const stackPattern = /^arn:aws:cloudformation:us-east-2:([0-9]{12}):stack\/[A-Za-z][-A-Za-z0-9]{0,127}\/[a-f0-9-]{36}$/;
const operationName = /^paige-release-[a-f0-9-]{36}$/;
const releaseObject = /^releases\/[a-f0-9]{64}\/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*$/;

// Bind a provider instance to the protected target selected by Work. The
// transport supplies same-account, narrowly scoped AWS identities.
export function createProductionWebsiteAwsPorts({ target, cloudFormation, cloudFront, s3, requireCurrentRelease }) {
  const account = typeof target?.stackId === "string" && stackPattern.exec(target.stackId)?.[1];
  const bucket = typeof target?.origin === "string" &&
    /^([a-z0-9][a-z0-9.-]{1,61}[a-z0-9])\.s3\.us-east-2\.amazonaws\.com$/.exec(target.origin)?.[1];
  if (!account || !bucket || !/^[A-Z0-9]{5,32}$/.test(target.distributionId) ||
      [cloudFormation, cloudFront, s3, requireCurrentRelease].some(port => typeof port !== "function")) {
    throw new TypeError("Protected Ohio website target and AWS ports required");
  }
  const binding = structuredClone(target);
  const stackId = binding.stackId;
  const ownedChangeSet = name => typeof name === "string" && operationName.exec(name)?.[0] === name;
  function matchesChangeSet(id, name) {
    if (typeof id !== "string" || !ownedChangeSet(name)) return false;
    const prefix = `arn:aws:cloudformation:us-east-2:${account}:changeSet/${name}/`;
    return id.startsWith(prefix) && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id.slice(prefix.length));
  }

  async function readCurrent(selection, signal) {
    if (signal.aborted || !isDeepStrictEqual(selection?.target, binding)) return null;
    const [records, template, edge] = await Promise.all([
      cloudFormation("DescribeStacks", { StackName: stackId }, signal),
      cloudFormation("GetTemplate", { StackName: stackId, TemplateStage: "Original" }, signal),
      cloudFront("GetDistribution", { Id: binding.distributionId }, signal),
    ]);
    if (signal.aborted || records?.Stacks?.length !== 1 || records.Stacks[0].StackId !== stackId ||
        typeof template?.TemplateBody !== "string" || edge?.Distribution?.Id !== binding.distributionId) return null;
    return { stack: records.Stacks[0], template: template.TemplateBody, distribution: edge.Distribution };
  }

  async function describe(name, signal) {
    return cloudFormation("DescribeChangeSet", { StackName: stackId, ChangeSetName: name }, signal).catch(error => {
      if (error?.name === "ChangeSetNotFound" || error?.name === "ChangeSetNotFoundException") return null;
      throw error;
    });
  }

  async function ensureChangeSet(selection, request, signal, requirePlanAuthority) {
    const current = await readCurrent(selection, signal);
    const plan = current && prepareProductionStaticRelease(selection, current);
    if (!plan?.edgeMatches(current.distribution, selection.fromRevision) ||
        !isDeepStrictEqual(plan.request, request) || signal.aborted) return null;
    const name = plan.request.ChangeSetName;
    let change = await describe(name, signal);
    if (!change) {
      if (signal.aborted || await requireCurrentRelease(selection, signal) !== true) return null;
      if (typeof requirePlanAuthority !== "function" || await requirePlanAuthority() !== true) return null;
      if (signal.aborted) return null;
      try {
        await cloudFormation("CreateChangeSet", plan.request, signal);
      } catch {
        // A timed-out create can have succeeded. Reopen the same name once.
      }
      change = await describe(name, signal);
    }
    return matchesChangeSet(change?.ChangeSetId, name) && change.StackId === stackId &&
      change.Status === "CREATE_COMPLETE" && change.ExecutionStatus === "AVAILABLE" ? change.ChangeSetId : null;
  }

  async function readChangeSet(stack, id, signal) {
    const name = typeof id === "string" && id.split("/")[1];
    if (stack !== stackId || !matchesChangeSet(id, name) || signal.aborted) return null;
    const [changeSet, template] = await Promise.all([
      describe(id, signal), cloudFormation("GetTemplate", { StackName: stackId, ChangeSetName: id, TemplateStage: "Original" }, signal),
    ]);
    return { changeSet, template: template?.TemplateBody };
  }

  async function observeExecution(selection, id, signal) {
    const name = `paige-release-${selection?.operationId}`;
    if (signal.aborted || !isDeepStrictEqual(selection?.target, binding) || !matchesChangeSet(id, name)) return false;
    // The transport response alone cannot establish that the claimed update
    // caused the observed postimage. Correlate the original execute token.
    const result = await cloudFormation("DescribeStackEvents", { StackName: stackId }, signal);
    if (signal.aborted || !Array.isArray(result?.StackEvents)) return false;
    const events = result.StackEvents.filter(event => event?.StackId === stackId);
    const newestStackEvent = events.find(event => event.ResourceType === "AWS::CloudFormation::Stack" &&
      event.PhysicalResourceId === stackId);
    const newestEdgeEvent = events.find(event => event.ResourceType === "AWS::CloudFront::Distribution" &&
      event.LogicalResourceId === "Edge" && event.PhysicalResourceId === binding.distributionId);
    return [newestStackEvent, newestEdgeEvent].every(event => event?.ClientRequestToken === name &&
      event.ResourceStatus === "UPDATE_COMPLETE" && typeof event.EventId === "string" && event.EventId.length > 0);
  }

  function verifyObject(request) {
    if (request?.Bucket !== bucket || typeof request.Key !== "string" || releaseObject.exec(request.Key)?.[0] !== request.Key) {
      throw new TypeError("Asset is outside the registered website release prefix");
    }
    return { Bucket: bucket, Key: request.Key, ExpectedBucketOwner: account };
  }

  return {
    readCurrent,
    ensureChangeSet,
    readChangeSet,
    observeExecution,
    async execute({ StackName, ChangeSetName, ClientRequestToken, DisableRollback }, signal, cutoff) {
      if (signal.aborted || !Number.isFinite(cutoff) || cutoff <= Date.now() || StackName !== stackId || DisableRollback !== false ||
          !matchesChangeSet(ChangeSetName, ClientRequestToken)) throw new Error("Protected website release changed");
      return cloudFormation("ExecuteChangeSet", { StackName, ChangeSetName, ClientRequestToken, DisableRollback }, signal);
    },
    async headObject(request, signal) {
      if (request.ChecksumMode !== "ENABLED") throw new Error("Release object checksum required");
      return s3("HeadObject", { ...verifyObject(request), ChecksumMode: "ENABLED" }, signal).catch(error => {
        if (error?.name === "NotFound" && error?.$metadata?.httpStatusCode === 404) return null;
        throw error;
      });
    },
    async putObject(request, signal) {
      const { Body, ContentType, ChecksumSHA256 } = request;
      if (request.IfNoneMatch !== "*" || request.ServerSideEncryption !== "AES256" || !(Body instanceof Uint8Array) ||
          typeof ContentType !== "string" || !/^[\x20-\x7e]{1,80}$/.test(ContentType) ||
          createHash("sha256").update(Body).digest("base64") !== ChecksumSHA256) {
        throw new Error("Conditional checksummed website write required");
      }
      return s3("PutObject", { ...verifyObject(request), Body, ContentType, ChecksumSHA256,
        IfNoneMatch: "*", ServerSideEncryption: "AES256" }, signal);
    },
  };
}
