import { CloudFormationClient, DescribeStackEventsCommand, DescribeStacksCommand, GetTemplateCommand } from "@aws-sdk/client-cloudformation";
import { CloudFrontClient, GetDistributionCommand } from "@aws-sdk/client-cloudfront";
import { ExecuteStatementCommand, RDSDataClient } from "@aws-sdk/client-rds-data";
import { createProductionWebsiteObserverRuntime } from "./production-website-observer-runtime.mjs";

const region = "us-east-2";
const rds = new RDSDataClient({ region, maxAttempts: 1 });
const cloudFormation = new CloudFormationClient({ region, maxAttempts: 1 });
const cloudFront = new CloudFrontClient({ region, maxAttempts: 1 });
const stackReads = new Map([
  ["DescribeStacks", DescribeStacksCommand], ["DescribeStackEvents", DescribeStackEventsCommand],
  ["GetTemplate", GetTemplateCommand],
]);

let worker;
export async function handler(event, context) {
  try {
    const { WEBSITE_CLUSTER_ARN: clusterArn, WEBSITE_OBSERVER_SECRET_ARN: credentialArn,
      AWS_LAMBDA_FUNCTION_VERSION: version } = process.env;
    const account = clusterArn?.split(":")[4];
    if (!/^[0-9]{12}$/.test(account ?? "") || !/^[1-9][0-9]{0,9}$/.test(version ?? "")) {
      throw new Error("Immutable website observer version required");
    }
    worker ??= createProductionWebsiteObserverRuntime({ clusterArn, credentialArn,
      functionArn: `arn:aws:lambda:${region}:${account}:function:paige-cloud-production-website-observer:${version}` }, {
      executeStatement: (input, signal) => rds.send(new ExecuteStatementCommand(input), { abortSignal: signal }),
      cloudFormation(operation, input, signal) {
        const Command = stackReads.get(operation);
        if (!Command) throw new Error("Unsupported website stack read");
        return cloudFormation.send(new Command(input), { abortSignal: signal });
      },
      cloudFront(operation, input, signal) {
        if (operation !== "GetDistribution") throw new Error("Unsupported website edge read");
        return cloudFront.send(new GetDistributionCommand(input), { abortSignal: signal });
      },
    });
    return await worker(event, context);
  } catch {
    throw new Error("Protected website observation unavailable");
  }
}
