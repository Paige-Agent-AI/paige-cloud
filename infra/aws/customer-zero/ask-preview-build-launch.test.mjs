import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { prepareAskPreviewBuildLaunch } from "./ask-preview-build-launch.mjs";

const template = readFileSync(new URL("./ask-preview-build-runner.yaml", import.meta.url), "utf8")
  .replaceAll("\r\n", "\n");
const buildspec = template.split("        BuildSpec: |\n")[1].split("      SourceVersion:")[0]
  .replace(/^ {10}/gm, "");

function fixture() {
  const name = "paige-cloud-ask-preview-build-runner";
  const arn = `arn:aws:codebuild:us-east-2:915087794461:project/${name}`;
  const serviceRole = "arn:aws:iam::915087794461:role/ask-preview-build-runner-test";
  const commit = "306728536cb8c53a321f43b7172e8042846c7453";
  const bucket = "paige-cloud-customer-zero-artifacts-artifacts-ncciq1oiqdup";
  const key = `managed-builds/ask-paige/preview/source/${commit}.zip`;
  const versionId = "test-immutable-source";
  return {
    publication: {
      organization: "e5e8967a-215f-4716-8daa-3b6346e08c0d", project: "ask-paige",
      application: "ask-paige", environment: "preview", repositoryId: "1491701857",
      ref: "refs/heads/ask-preview-reviewed", commit, projectArn: arn, serviceRoleArn: serviceRole,
      lockfileSha256: "df4e1bce95cddbce6bce68669a04562ac988a6818115192b4ca8c0b57e5cb105",
      artifactOperationId: "9bb72680-e31b-43f8-ba5d-8beff735f603",
      sourceArchive: { bucket, key, versionId, sha256: "9".repeat(64), bytes: 4096 },
    },
    project: {
      name, arn, serviceRole, projectVisibility: "PRIVATE", sourceVersion: versionId,
      timeoutInMinutes: 10, queuedTimeoutInMinutes: 5, concurrentBuildLimit: 1,
      autoRetryLimit: 0, cache: { type: "NO_CACHE" },
      encryptionKey: "arn:aws:kms:us-east-2:915087794461:alias/aws/s3",
      logsConfig: { cloudWatchLogs: { status: "ENABLED", groupName: `/aws/codebuild/${name}` },
        s3Logs: { status: "DISABLED" } },
      source: { type: "S3", location: `${bucket}/${key}`, buildspec },
      environment: {
        type: "LINUX_CONTAINER", computeType: "BUILD_GENERAL1_SMALL",
        image: "aws/codebuild/standard:8.0", imagePullCredentialsType: "CODEBUILD", privilegedMode: false,
        environmentVariables: [{ name: "PAIGE_SOURCE_VERSION", type: "PLAINTEXT", value: versionId }],
      },
      artifacts: {
        type: "S3", location: bucket, path: "managed-builds/ask-paige/preview/runs",
        namespaceType: "BUILD_ID", name: "web.zip", packaging: "ZIP",
        overrideArtifactName: false, encryptionDisabled: false,
      },
    },
  };
}

test("projects the original Work mark and no-override build request for the exact runner", () => {
  const { publication, project } = fixture();
  const launch = prepareAskPreviewBuildLaunch(publication, project);
  assert.deepEqual(launch.markerPayload, {
    artifactOperationId: publication.artifactOperationId,
    sourceArchive: publication.sourceArchive,
    recipe: {
      kind: "codebuild-inline-buildspec.v1",
      sha256: "3408c5f253dbb15616e26d485167adac8697ed3989d7698b2086b4a39e20c581",
    },
  });
  assert.deepEqual(launch.startBuild, { projectName: project.name });
  assert.ok(Object.isFrozen(launch.markerPayload.sourceArchive));
});

for (const [description, drift] of [
  ["a foreign scope", ({ publication }) => { publication.environment = "production"; }],
  ["a different commit", ({ publication }) => { publication.commit = "4".repeat(40); }],
  ["a different lockfile", ({ publication }) => { publication.lockfileSha256 = "4".repeat(64); }],
  ["a mutable archive", ({ publication }) => { publication.sourceArchive.versionId = "null"; }],
  ["a different source version", ({ project }) => { project.sourceVersion = "another-version"; }],
  ["a different project", ({ project }) => { project.arn += "-other"; }],
  ["a different effective recipe", ({ project }) => { project.source.buildspec += "\n"; }],
  ["a more expensive runner", ({ project }) => { project.environment.computeType = "BUILD_GENERAL1_LARGE"; }],
  ["a reserved fleet", ({ project }) => { project.environment.fleet = { fleetArn: "fleet" }; }],
  ["a Docker server without a returned status", ({ project }) => { project.environment.dockerServer = {}; }],
  ["an enabled trigger", ({ project }) => { project.webhook = { buildType: "BUILD" }; }],
  ["a retry", ({ project }) => { project.autoRetryLimit = 1; }],
  ["an unencrypted output", ({ project }) => { project.artifacts.encryptionDisabled = true; }],
  ["a different service role", ({ project }) => { project.serviceRole += "-other"; }],
  ["a different KMS key", ({ project }) => { project.encryptionKey = "alias/other"; }],
  ["disabled build logs", ({ project }) => { project.logsConfig.cloudWatchLogs.status = "DISABLED"; }],
  ["a different log group", ({ project }) => { project.logsConfig.cloudWatchLogs.groupName += "-other"; }],
  ["enabled S3 logs", ({ project }) => { project.logsConfig.s3Logs.status = "ENABLED"; }],
]) {
  test(`withholds launch for ${description}`, () => {
    const values = fixture();
    drift(values);
    assert.equal(prepareAskPreviewBuildLaunch(values.publication, values.project), null);
  });
}
