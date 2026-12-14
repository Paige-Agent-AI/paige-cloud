import { createHash } from "node:crypto";

const approval = Object.freeze({
  organization: "e5e8967a-215f-4716-8daa-3b6346e08c0d",
  project: "ask-paige",
  application: "ask-paige",
  environment: "preview",
  repositoryId: "1491701857",
  ref: "refs/heads/ask-preview-reviewed",
  commit: "306728536cb8c53a321f43b7172e8042846c7453",
  lockfileSha256: "df4e1bce95cddbce6bce68669a04562ac988a6818115192b4ca8c0b57e5cb105",
});
const bucket = "paige-cloud-customer-zero-artifacts-artifacts-ncciq1oiqdup";
const inputKey = `managed-builds/ask-paige/preview/source/${approval.commit}.zip`;
const outputPath = "managed-builds/ask-paige/preview/runs";
const recipe = Object.freeze({
  kind: "codebuild-inline-buildspec.v1",
  sha256: "3408c5f253dbb15616e26d485167adac8697ed3989d7698b2086b4a39e20c581",
});
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const projectArn = /^arn:aws:codebuild:us-east-2:915087794461:project\/([A-Za-z0-9][A-Za-z0-9_-]{1,149})$/;
const roleArn = /^arn:aws:iam::915087794461:role\/[A-Za-z0-9_+=,.@/-]+$/;
const outputEncryptionKey = "arn:aws:kms:us-east-2:915087794461:alias/aws/s3";
const isMatch = (pattern, value) => typeof value === "string" && pattern.test(value);
const sha256 = value => createHash("sha256").update(value).digest("hex");

// The publication and project ARN come from the protected Work dispatch context.
// The project is the actual CodeBuild readback, not client input or a desired template.
// This projection makes no provider call and grants no authority to start a build.
export function prepareAskPreviewBuildLaunch(publication, project) {
  if (!Object.entries(approval).every(([name, value]) => publication?.[name] === value) ||
      !isMatch(uuid, publication.artifactOperationId) ||
      !isMatch(projectArn, publication.projectArn) || project?.arn !== publication.projectArn ||
      !isMatch(roleArn, publication.serviceRoleArn) || project.serviceRole !== publication.serviceRoleArn) return null;

  const archive = publication.sourceArchive;
  if (archive?.bucket !== bucket || archive.key !== inputKey || archive.versionId === "null" ||
      !isMatch(/^[A-Za-z0-9][A-Za-z0-9_./+=:@-]{0,1023}$/, archive.versionId) ||
      !isMatch(/^[0-9a-f]{64}$/, archive.sha256) ||
      !Number.isSafeInteger(archive.bytes) || archive.bytes < 1) return null;

  const projectName = projectArn.exec(project.arn)[1];
  const { source, environment, artifacts, logsConfig } = project;
  const { cloudWatchLogs, s3Logs } = logsConfig ?? {};
  if (project.name !== projectName || project.projectVisibility !== "PRIVATE" ||
      project.sourceVersion !== archive.versionId || project.timeoutInMinutes !== 10 ||
      project.queuedTimeoutInMinutes !== 5 || project.concurrentBuildLimit !== 1 ||
      project.autoRetryLimit !== 0 || project.webhook || project.secondarySources?.length ||
      project.secondaryArtifacts?.length || project.cache?.type !== "NO_CACHE" ||
      ![outputEncryptionKey, "alias/aws/s3"].includes(project.encryptionKey) ||
      cloudWatchLogs?.status !== "ENABLED" || cloudWatchLogs.groupName !== `/aws/codebuild/${projectName}` ||
      s3Logs?.status !== "DISABLED" ||
      source?.type !== "S3" || source.location !== `${bucket}/${inputKey}` ||
      typeof source.buildspec !== "string" || sha256(source.buildspec) !== recipe.sha256 ||
      environment?.type !== "LINUX_CONTAINER" || environment.computeType !== "BUILD_GENERAL1_SMALL" ||
      environment.image !== "aws/codebuild/standard:8.0" ||
      environment.imagePullCredentialsType !== "CODEBUILD" || environment.privilegedMode !== false ||
      environment.fleet?.fleetArn || environment.dockerServer ||
      project.vpcConfig?.vpcId || project.fileSystemLocations?.length ||
      environment.environmentVariables?.length !== 1 ||
      artifacts?.type !== "S3" || artifacts.location !== bucket || artifacts.path !== outputPath ||
      artifacts.namespaceType !== "BUILD_ID" || artifacts.name !== "web.zip" || artifacts.packaging !== "ZIP" ||
      artifacts.overrideArtifactName !== false || artifacts.encryptionDisabled !== false) return null;

  const variable = environment.environmentVariables[0];
  if (variable?.name !== "PAIGE_SOURCE_VERSION" || variable.type !== "PLAINTEXT" ||
      variable.value !== archive.versionId) return null;

  const sourceArchive = Object.freeze({
    bucket, key: inputKey, versionId: archive.versionId, sha256: archive.sha256, bytes: archive.bytes,
  });
  // Retain the original native mark payload without adding project fields to its ABI.
  return Object.freeze({
    markerPayload: Object.freeze({ artifactOperationId: publication.artifactOperationId, sourceArchive, recipe }),
    // Supply the idempotency token from the original marked Work attempt. There are no launch overrides.
    startBuild: Object.freeze({ projectName }),
  });
}
