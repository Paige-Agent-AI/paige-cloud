import { createHash } from "node:crypto";

const projectPattern = /^arn:aws:codebuild:([a-z0-9-]+):(\d{12}):project\/([A-Za-z0-9][A-Za-z0-9_-]{1,149})$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digest = /^[a-f0-9]{64}$/;
const unknown = Object.freeze({ status: "outcome_unknown" });
const maxLookupPages = 10;
const nonempty = value => typeof value === "string" && value.length > 0;
const terminalStates = new Set(["SUCCEEDED", "FAILED", "FAULT", "STOPPED", "TIMED_OUT"]);

async function readExactBuild(batchGetBuilds, region, id, arn, name, { serviceRoleArn, sourceArchive, recipe }) {
  const found = await batchGetBuilds(region, { ids: [id] });
  const build = found?.builds?.length === 1 ? found.builds[0] : null;
  const source = build?.source;
  if (found?.buildsNotFound?.length || build?.id !== id || build.arn !== arn ||
      build.projectName !== name || build.serviceRole !== serviceRoleArn || build.buildBatchArn ||
      build.sourceVersion !== sourceArchive.versionId || source?.type !== "S3" ||
      source.location !== `${sourceArchive.bucket}/${sourceArchive.key}` ||
      typeof source.buildspec !== "string" ||
      createHash("sha256").update(source.buildspec).digest("hex") !== recipe.sha256) return null;
  return build;
}

// Exact protected starting record in, attributable provider identity out.
// This reader never dispatches, releases a Work slot, or grants release authority.
export function createCodeBuildStartReadback({ lookupEvents, batchGetBuilds }) {
  if (typeof lookupEvents !== "function" || typeof batchGetBuilds !== "function") {
    throw new TypeError("Trusted CloudTrail and CodeBuild readers are required");
  }

  return async function readback(starting) {
    try {
      const { projectArn, caller, sentNotBefore, sentNotAfter, providerCompletionNotAfter, request, sourceArchive,
        recipe, serviceRoleArn } = structuredClone(starting);
      const project = projectPattern.exec(projectArn ?? "");
      if (!project) return unknown;
      const [, region, account, name] = project;
      if (!nonempty(caller?.arn) || !nonempty(caller.principalId) ||
          !nonempty(caller.accessKeyIdSha256) || !digest.test(caller.accessKeyIdSha256) ||
          !caller.arn.startsWith(`arn:aws:sts::${account}:assumed-role/`) ||
          !Number.isSafeInteger(sentNotBefore) || !Number.isSafeInteger(sentNotAfter) ||
          sentNotBefore <= 0 || sentNotAfter < sentNotBefore ||
          !Number.isSafeInteger(providerCompletionNotAfter) || providerCompletionNotAfter < sentNotAfter ||
          request?.projectName !== name || !nonempty(request.idempotencyToken) ||
          Object.keys(request).length !== 2 || !nonempty(sourceArchive?.bucket) ||
          !nonempty(sourceArchive.key) || !nonempty(sourceArchive.versionId) ||
          sourceArchive.versionId === "null" || recipe?.kind !== "codebuild-inline-buildspec.v1" ||
          !nonempty(recipe.sha256) || !digest.test(recipe.sha256) ||
          !nonempty(serviceRoleArn) || !serviceRoleArn.startsWith(`arn:aws:iam::${account}:role/`)) return unknown;

      // CloudTrail records provider completion at second granularity. Its later
      // readback horizon never extends the Work record's authorization to send.
      const startTime = Math.floor(sentNotBefore / 1000) * 1000;
      const filters = {
        LookupAttributes: [{ AttributeKey: "EventName", AttributeValue: "StartBuild" }],
        StartTime: new Date(startTime), EndTime: new Date(providerCompletionNotAfter),
      };
      const matches = new Map();
      let next;
      for (let page = 0; page < maxLookupPages; page++) {
        const result = await lookupEvents(region, { ...filters, ...(next && { NextToken: next }) });
        if (!Array.isArray(result?.Events)) return unknown;
        for (const row of result.Events) {
          const event = JSON.parse(row.CloudTrailEvent);
          if (event.eventSource !== "codebuild.amazonaws.com" || event.eventName !== "StartBuild" ||
              event.requestParameters?.idempotencyToken !== request.idempotencyToken) continue;

          const time = Date.parse(event.eventTime);
          const build = event.responseElements?.build;
          if (event.requestParameters.projectName !== name || Object.keys(event.requestParameters).length !== 2 ||
              event.awsRegion !== region || event.recipientAccountId !== account ||
              event.eventType !== "AwsApiCall" || event.managementEvent !== true ||
              event.userIdentity?.type !== "AssumedRole" || event.userIdentity.arn !== caller.arn ||
              event.userIdentity.principalId !== caller.principalId ||
              !nonempty(event.userIdentity.accessKeyId) ||
              createHash("sha256").update(event.userIdentity.accessKeyId).digest("hex") !== caller.accessKeyIdSha256 ||
              !(time >= startTime && time <= providerCompletionNotAfter) ||
              event.errorCode || event.errorMessage || row.EventId !== event.eventID || !uuid.test(event.eventID) ||
              typeof build?.id !== "string" || !build.id.startsWith(`${name}:`) ||
              !uuid.test(build.id.slice(name.length + 1)) ||
              build.arn !== `arn:aws:codebuild:${region}:${account}:build/${build.id}`) return unknown;

          const match = { id: build.id, arn: build.arn, eventId: event.eventID, time };
          const previous = matches.get(event.eventID);
          if (previous && (previous.id !== match.id || previous.time !== match.time)) return unknown;
          matches.set(event.eventID, match);
        }
        if (!result.NextToken) {
          next = undefined;
          break;
        }
        if (result.NextToken === next) return unknown;
        next = result.NextToken;
      }
      if (next || matches.size !== 1) return unknown;

      const [match] = matches.values();
      if (!await readExactBuild(batchGetBuilds, region, match.id, match.arn, name, { serviceRoleArn, sourceArchive, recipe })) {
        return unknown;
      }
      return Object.freeze({ status: "build_found", id: match.id, arn: match.arn, eventId: match.eventId });
    } catch {
      return unknown;
    }
  };
}

// Only the carrier's protected durable acknowledgement can select this build.
export function createCodeBuildTerminalReadback({ batchGetBuilds, clock = Date.now }) {
  if (typeof batchGetBuilds !== "function" || typeof clock !== "function") throw new TypeError("Trusted CodeBuild reader required");
  return async function readback(starting) {
    try {
      const { disposition, sendId, buildId: id, projectArn, serviceRoleArn, sentNotBefore, sourceArchive, recipe } = structuredClone(starting);
      const project = projectPattern.exec(projectArn ?? "");
      if (!project || disposition !== "acknowledged" || !uuid.test(sendId ?? "")) return unknown;
      const [, region, account, name] = project;
      if (!nonempty(id) || !id.startsWith(`${name}:`) || !uuid.test(id.slice(name.length + 1)) ||
          !nonempty(serviceRoleArn) || !serviceRoleArn.startsWith(`arn:aws:iam::${account}:role/`) ||
          !Number.isSafeInteger(sentNotBefore) || sentNotBefore <= 0 || !nonempty(sourceArchive?.bucket) ||
          !nonempty(sourceArchive.key) || !nonempty(sourceArchive.versionId) || sourceArchive.versionId === "null" ||
          !digest.test(sourceArchive.sha256 ?? "") || recipe?.kind !== "codebuild-inline-buildspec.v1" ||
          !digest.test(recipe.sha256 ?? "")) return unknown;

      const arn = `arn:aws:codebuild:${region}:${account}:build/${id}`;
      const build = await readExactBuild(batchGetBuilds, region, id, arn, name, { serviceRoleArn, sourceArchive, recipe });
      const startedAt = build?.startTime instanceof Date ? build.startTime.getTime() : NaN;
      const endedAt = build?.endTime instanceof Date ? build.endTime.getTime() : NaN;
      if (build?.buildComplete !== true || !terminalStates.has(build.buildStatus) ||
          !Number.isFinite(startedAt) || startedAt < Math.floor(sentNotBefore / 1000) * 1000 ||
          !Number.isFinite(endedAt) || endedAt < startedAt || endedAt > clock() ||
          (build.autoRetryConfig?.autoRetryLimit ?? 0) !== 0 || (build.autoRetryConfig?.autoRetryNumber ?? 0) !== 0 ||
          build.autoRetryConfig?.nextAutoRetry || build.autoRetryConfig?.previousAutoRetry) return unknown;
      const evidenceSha256 = createHash("sha256").update(JSON.stringify(["paige.cloud.production-codebuild-terminal.v1",
        sendId, id, arn, serviceRoleArn, build.buildStatus, startedAt, endedAt, sourceArchive.bucket, sourceArchive.key,
        sourceArchive.versionId, sourceArchive.sha256, recipe.sha256])).digest("hex");
      return Object.freeze({ status: "build_found", id, arn, terminal: Object.freeze({ status: build.buildStatus, evidenceSha256 }) });
    } catch {
      return unknown;
    }
  };
}
