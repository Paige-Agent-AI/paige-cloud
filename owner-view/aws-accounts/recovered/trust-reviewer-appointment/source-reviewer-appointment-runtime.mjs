import { ExecuteStatementCommand, RDSDataClient } from "@aws-sdk/client-rds-data";
import { createSourceReviewerAppointmentWorker } from "./source-reviewer-appointment.mjs";

const resourceArn = process.env.CLOUD_TRUST_APPOINTMENT_CLUSTER_ARN;
const secretArn = process.env.CLOUD_TRUST_APPOINTMENT_SECRET_ARN;
const database = process.env.CLOUD_TRUST_APPOINTMENT_DATABASE;
const cluster = /^arn:(aws(?:-[a-z0-9-]+)?):rds:([a-z0-9-]+):([0-9]{12}):cluster:[a-z0-9][a-z0-9-]*$/;
const secret = /^arn:(aws(?:-[a-z0-9-]+)?):secretsmanager:([a-z0-9-]+):([0-9]{12}):secret:[A-Za-z0-9/_+=.@-]+$/;
const match = typeof resourceArn === "string" && cluster.exec(resourceArn);
const credential = typeof secretArn === "string" && secret.exec(secretArn);
if (!match || !credential || match[2] !== process.env.AWS_REGION ||
    match.slice(1, 4).some((part, index) => part !== credential[index + 1]) ||
    typeof database !== "string" || !/^[a-z][a-z0-9_]{0,62}$/.test(database)) {
  throw new Error("A scoped Trust appointment database and credential reference are required");
}

// The worker role can execute only against its configured cluster and its own
// credential. It has no Accounts login or signer permission.
const client = new RDSDataClient({ maxAttempts: 1 });
export const handler = createSourceReviewerAppointmentWorker(({ sql, parameters }) =>
  client.send(new ExecuteStatementCommand({ resourceArn, secretArn, database, sql, parameters }),
    { abortSignal: AbortSignal.timeout(4500) })
);
