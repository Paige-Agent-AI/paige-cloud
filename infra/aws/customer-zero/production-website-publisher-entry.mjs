import { CloudFormationClient, DescribeStacksCommand, GetTemplateCommand, DescribeChangeSetCommand,
  CreateChangeSetCommand, ExecuteChangeSetCommand } from "@aws-sdk/client-cloudformation";
import { CloudFrontClient, GetDistributionCommand } from "@aws-sdk/client-cloudfront";
import { S3Client, HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { ExecuteStatementCommand, RDSDataClient } from "@aws-sdk/client-rds-data";
import { createManagedGitHubReleaseApp } from "../../../owner-view/aws-accounts/github-release-evidence-aws.mjs";
import { createProductionWebsiteAwsPorts } from "./production-website-aws.mjs";
import { createProductionWebsiteReleaseEvidence } from "./production-website-release-evidence.mjs";
import { createManagedGitHubAttestationVerifier } from "./production-website-attestation-aws.mjs";
import { createProductionWebsitePublisherRuntime } from "./production-website-publisher-runtime.mjs";

const region = "us-east-2";
const cluster = /^arn:aws:rds:us-east-2:([0-9]{12}):cluster:[A-Za-z][A-Za-z0-9-]{0,62}$/;
const secret = /^arn:aws:secretsmanager:us-east-2:([0-9]{12}):secret:[A-Za-z0-9/_+=.@-]{1,512}$/;
const stackArn = /^arn:aws:cloudformation:us-east-2:([0-9]{12}):stack\/[A-Za-z][-A-Za-z0-9]{0,127}\/[a-f0-9-]{36}$/;
const policyRead = `SELECT CAST(cloud_accounts.read_github_production_website_publisher_policy_v1(
  :repositoryId,:commit,:runId,:runAttempt,:artifactId,:artifactSha256) AS text)`;
const fieldLimit = 8192;

const rds = new RDSDataClient({ region, maxAttempts: 1 });
const cloudFormation = new CloudFormationClient({ region, maxAttempts: 1 });
const cloudFront = new CloudFrontClient({ region, maxAttempts: 1 });
const s3 = new S3Client({ region, maxAttempts: 1 });

let worker;
export async function handler(event, context) {
  try {
    const env = process.env;
    const { WEBSITE_CLUSTER_ARN: clusterArn, WEBSITE_PUBLISHER_SECRET_ARN: credentialArn,
      WEBSITE_TARGET_STACK_ARN: stackId, WEBSITE_DISTRIBUTION_ID: distributionId,
      WEBSITE_ORIGIN: origin, GITHUB_RELEASE_APP_ID: appId, GITHUB_RELEASE_SOURCE_APP_ID: sourceAppId,
      GITHUB_RELEASE_CLIENT_ID: clientId, GITHUB_RELEASE_SIGNING_SECRET_ARN: signingSecretArn,
      AWS_LAMBDA_FUNCTION_VERSION: version } = env;
    const account = cluster.exec(clusterArn ?? "")?.[1];
    if (!/^[0-9]{12}$/.test(account ?? "") || !/[1-9][0-9]{0,9}/.test(version ?? "") ||
        secret.exec(credentialArn ?? "")?.[1] !== account || stackArn.exec(stackId ?? "")?.[1] !== account) {
      throw new Error("Immutable website publisher configuration required");
    }
    const target = Object.freeze({ stackId, distributionId, origin });
    const managedReleaseEvidence = createManagedGitHubReleaseApp({ accountId: account,
      signingSecretArn, appId, sourceAppId, clientId });

    // The admitted run evidence is the only source of the package policy. It
    // is read from the Accounts primary under the confined publisher login.
    async function readPolicyRecord(source, artifact, signal) {
      const parameters = [["repositoryId", source.repositoryId], ["commit", source.commit],
        ["runId", source.runId], ["runAttempt", source.runAttempt],
        ["artifactId", artifact.id], ["artifactSha256", artifact.sha256]]
        .map(([name, value]) => ({ name, value: { stringValue: value } }));
      const response = await rds.send(new ExecuteStatementCommand({ database: "paige_cloud",
        resourceArn: clusterArn, secretArn: credentialArn, sql: policyRead, parameters }),
      { abortSignal: AbortSignal.any([signal, AbortSignal.timeout(2_500)]) });
      if (response?.records?.length !== 1 || response.records[0]?.length !== 1) return null;
      const field = response.records[0][0];
      if (field?.isNull === true) return null;
      if (typeof field?.stringValue !== "string" || Buffer.byteLength(field.stringValue) > fieldLimit) return null;
      const record = JSON.parse(field.stringValue);
      return record && typeof record === "object" && !Array.isArray(record) ? record : null;
    }

    const releaseEvidence = Object.freeze({ ...managedReleaseEvidence,
      ...createProductionWebsiteReleaseEvidence({ readPolicyRecord,
        readInstallation: managedReleaseEvidence.readInstallation,
        openEvidenceReader: managedReleaseEvidence.openEvidenceReader,
        verifyAttestation: createManagedGitHubAttestationVerifier() }) });

    worker ??= createProductionWebsitePublisherRuntime(
      { functionArn: `arn:aws:lambda:${region}:${account}:function:paige-cloud-production-website-publisher:${version}`,
        clusterArn, credentialArn }, {
        executeStatement: (input, signal) => rds.send(new ExecuteStatementCommand(input), { abortSignal: signal }),
        cloudFormation: (operation, input, signal) => {
          const commands = { DescribeStacks: DescribeStacksCommand, GetTemplate: GetTemplateCommand,
            DescribeChangeSet: DescribeChangeSetCommand, CreateChangeSet: CreateChangeSetCommand,
            ExecuteChangeSet: ExecuteChangeSetCommand };
          const Command = commands[operation];
          if (!Command) throw new Error("Unsupported website stack operation");
          return cloudFormation.send(new Command(input), { abortSignal: signal });
        },
        cloudFront: (operation, input, signal) => {
          if (operation !== "GetDistribution") throw new Error("Unsupported website edge read");
          return cloudFront.send(new GetDistributionCommand(input), { abortSignal: signal });
        },
        s3: (operation, input, signal) => {
          const commands = { HeadObject: HeadObjectCommand, PutObject: PutObjectCommand };
          const Command = commands[operation];
          if (!Command) throw new Error("Unsupported website object operation");
          return s3.send(new Command(input), { abortSignal: signal });
        },
        releaseEvidence,
      });
    return await worker(event, context);
  } catch {
    throw new Error("Protected website publishing unavailable");
  }
}
