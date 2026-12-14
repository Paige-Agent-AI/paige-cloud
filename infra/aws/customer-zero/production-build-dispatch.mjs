import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { codeBuildStartNotSent } from "./ask-preview-codebuild-start.mjs";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const sha256 = /^[a-f0-9]{64}$/;
const projectArn = /^arn:aws:codebuild:us-east-2:([0-9]{12}):project\/([A-Za-z0-9][A-Za-z0-9_-]{1,149})$/;
const scopeSegment = /^[a-z0-9][a-z0-9-]{0,47}$/;
const unknown = Object.freeze({ status: "outcome_unknown" });

function exact(pattern, value) {
  return typeof value === "string" && pattern.exec(value)?.[0] === value;
}

// Provider configuration comes from a fresh read with an issued sender claim.
// The archive and recipe were retained in the original Work mark.
export function prepareProductionBuildLaunch({ scope, target, project, launch }) {
  const match = typeof target?.projectArn === "string" && projectArn.exec(target.projectArn);
  if (!match || match[0] !== target.projectArn || project?.arn !== target.projectArn ||
      !exact(uuid, scope?.organization) || !exact(scopeSegment, scope.project) || !exact(scopeSegment, scope.application) ||
      scope.environment !== "production" || !exact(/^[a-f0-9]{40}$/, scope.commit) ||
      !exact(uuid, launch?.artifactOperationId) || !isDeepStrictEqual(launch.recipe, target.recipe)) return null;
  const [, accountId, projectName] = match;
  const { source, environment, artifacts, logsConfig } = project;
  const archive = launch.sourceArchive;
  const prefix = `managed-builds/${scope.organization}/${scope.project}/${scope.application}/production`;
  if (!exact(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, archive?.bucket) ||
      archive.key !== `${prefix}/source/${scope.commit}.zip` || archive.versionId === "null" ||
      !exact(/^[A-Za-z0-9][A-Za-z0-9_./+=:@-]{0,1023}$/, archive.versionId) || !exact(sha256, archive.sha256) ||
      !Number.isSafeInteger(archive.bytes) || archive.bytes < 1 || archive.bytes > 99_999_999 ||
      typeof target.serviceRoleArn !== "string" || !target.serviceRoleArn.startsWith(`arn:aws:iam::${accountId}:role/`) ||
      project.serviceRole !== target.serviceRoleArn || project.name !== projectName || project.projectVisibility !== "PRIVATE" ||
      project.sourceVersion !== archive.versionId || project.timeoutInMinutes !== 10 || project.queuedTimeoutInMinutes !== 5 ||
      project.concurrentBuildLimit !== 1 || project.autoRetryLimit !== 0 || project.webhook || project.secondarySources?.length ||
      project.secondaryArtifacts?.length || project.cache?.type !== "NO_CACHE" || project.vpcConfig?.vpcId ||
      project.fileSystemLocations?.length || !["alias/aws/s3", `arn:aws:kms:us-east-2:${accountId}:alias/aws/s3`].includes(project.encryptionKey) ||
      source?.type !== "S3" || source.location !== `${archive.bucket}/${archive.key}` || typeof source.buildspec !== "string" ||
      target.recipe?.kind !== "codebuild-inline-buildspec.v1" || createHash("sha256").update(source.buildspec).digest("hex") !== target.recipe.sha256 ||
      environment?.type !== "LINUX_CONTAINER" || environment.computeType !== "BUILD_GENERAL1_SMALL" ||
      environment.image !== "aws/codebuild/standard:8.0" || environment.imagePullCredentialsType !== "CODEBUILD" ||
      environment.privilegedMode !== false || environment.fleet?.fleetArn || environment.dockerServer ||
      !isDeepStrictEqual(environment.environmentVariables, [{ name: "PAIGE_SOURCE_VERSION", type: "PLAINTEXT", value: archive.versionId }]) ||
      artifacts?.type !== "S3" || artifacts.location !== archive.bucket || artifacts.path !== `${prefix}/runs` ||
      artifacts.namespaceType !== "BUILD_ID" || artifacts.name !== "web.zip" || artifacts.packaging !== "ZIP" ||
      artifacts.overrideArtifactName !== false || artifacts.encryptionDisabled !== false ||
      logsConfig?.cloudWatchLogs?.status !== "ENABLED" || logsConfig.cloudWatchLogs.groupName !== `/aws/codebuild/${projectName}` ||
      logsConfig.s3Logs?.status !== "DISABLED") return null;
  return { accountId, projectName };
}

export function createProductionBuildDispatcher({ claimSend, startBuild, settle, clock = Date.now }) {
  if (![claimSend, startBuild, settle, clock].every(port => typeof port === "function")) {
    throw new TypeError("Production build requires original Work sender, transport and settlement");
  }
  return async function dispatch({ operationId, workId, markedVersion, attempt } = {}) {
    if (!exact(uuid, operationId) || !exact(uuid, workId) || !exact(/^[1-9][0-9]{0,18}$/, markedVersion) ||
        !Number.isSafeInteger(attempt) || attempt<1) return unknown;
    const work = Object.freeze({ operationId, workId, markedVersion, attempt });
    try {
      const grant = structuredClone(await claimSend(work));
      if (grant?.status !== "claimed" || !isDeepStrictEqual(grant.work, work) || !exact(uuid, grant.sendId)) return unknown;
      const { caller, request, sendId, sentNotBefore, sentNotAfter, providerCompletionNotAfter, leaseUntil } = grant;
      const notSent = async () => await settle(Object.freeze({ work, sendId, id: null })) === true ? { status: "not_sent" } : unknown;
      const prepared = prepareProductionBuildLaunch(grant);
      if (!prepared || !isDeepStrictEqual(request, { projectName: prepared.projectName, idempotencyToken: operationId.replaceAll("-", "") }) ||
          !exact(/^[A-Za-z0-9_+=,.@-]{1,64}$/, grant.target.senderRole) ||
          caller?.arn !== `arn:aws:sts::${prepared.accountId}:assumed-role/${grant.target.senderRole}/paige-work-${operationId}` ||
          !exact(sha256, caller.accessKeyIdSha256) || !exact(new RegExp(`^AROA[A-Z0-9]+:paige-work-${operationId}$`), caller.principalId) ||
          ![sentNotBefore, sentNotAfter, providerCompletionNotAfter].every(Number.isSafeInteger) ||
          !(sentNotBefore > 0 && sentNotBefore < sentNotAfter && sentNotAfter <= Date.parse(leaseUntil) &&
            sentNotAfter <= providerCompletionNotAfter)) return await notSent();
      const now = clock();
      if (!(now >= sentNotBefore && now < sentNotAfter)) return await notSent();
      const response = await startBuild(Object.freeze(request), Object.freeze({ work, sendId, caller: Object.freeze(caller), sentNotAfter }));
      if (response === codeBuildStartNotSent) return await notSent();
      const { id, arn } = response?.build ?? {};
      if (typeof id !== "string" || !id.startsWith(`${prepared.projectName}:`) ||
          !exact(uuid, id.slice(prepared.projectName.length+1)) || arn !== `arn:aws:codebuild:us-east-2:${prepared.accountId}:build/${id}`) {
        return unknown;
      }
      return await settle(Object.freeze({ work, sendId, id })) === true ? { status: "provider_acknowledged", id, arn } : unknown;
    } catch {
      return unknown;
    }
  };
}
