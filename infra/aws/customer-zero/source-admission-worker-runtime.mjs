import { RDSDataClient, ExecuteStatementCommand } from "@aws-sdk/client-rds-data";
import { LambdaClient, InvokeCommand } from "@aws-sdk/client-lambda";
import { S3Client, HeadObjectCommand } from "@aws-sdk/client-s3";
import { createManagedSourcePreparationWorker } from "./source-admission-worker.mjs";

const { AWS_REGION, SOURCE_PREPARATION_DB_CLUSTER_ARN, SOURCE_PREPARATION_DB_SECRET_ARN,
  SOURCE_PREPARATION_DB_NAME, SOURCE_PREPARATION_EVIDENCE_ARN, SOURCE_PREPARATION_ARCHIVE_BUCKET,
  SOURCE_PREPARATION_ARCHIVE_PREFIX, SOURCE_PREPARATION_ARCHIVE_OWNER } = process.env;
if (!AWS_REGION || !SOURCE_PREPARATION_DB_CLUSTER_ARN || !SOURCE_PREPARATION_DB_SECRET_ARN ||
    !SOURCE_PREPARATION_DB_NAME) {
  throw new Error("Source preparation database configuration is required");
}
const clientOptions = { region: AWS_REGION, maxAttempts: 1 };
const data = new RDSDataClient(clientOptions);
const lambda = new LambdaClient(clientOptions);
const s3 = new S3Client(clientOptions);

export async function handler(event) {
  const options = { abortSignal: AbortSignal.timeout(4300) };
  const worker = createManagedSourcePreparationWorker({
    evidenceFunctionArn: SOURCE_PREPARATION_EVIDENCE_ARN,
    archiveBucket: SOURCE_PREPARATION_ARCHIVE_BUCKET,
    archivePrefix: SOURCE_PREPARATION_ARCHIVE_PREFIX,
    archiveOwner: SOURCE_PREPARATION_ARCHIVE_OWNER,
    executeBinding: input => data.send(new ExecuteStatementCommand({
      resourceArn: SOURCE_PREPARATION_DB_CLUSTER_ARN, secretArn: SOURCE_PREPARATION_DB_SECRET_ARN,
      database: SOURCE_PREPARATION_DB_NAME, ...input,
    }), options),
    invokeEvidence: ({ functionArn, event }) => lambda.send(new InvokeCommand({
      FunctionName: functionArn, InvocationType: "RequestResponse", Payload: Buffer.from(JSON.stringify(event)),
    }), options),
    headArchive: input => s3.send(new HeadObjectCommand(input), options),
  });
  return worker(event);
}
