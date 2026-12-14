import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { BeginTransactionCommand, CommitTransactionCommand, ExecuteStatementCommand, RDSDataClient,
  RollbackTransactionCommand } from "@aws-sdk/client-rds-data";
import { DescribeSecretCommand, GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";

const region = "us-east-2";
const database = "paige_cloud";
const runtimes = [
  { role: "paige_cloud_website_admit_runtime", name: "paige-cloud/github-production-website-admission", setting: "paige.website.admit.verifier" },
  { role: "paige_cloud_website_publish_runtime", name: "paige-cloud/github-production-website-publisher", setting: "paige.website.publish.verifier" },
];
const expectedSource = process.env.WEBSITE_BINDING_SHA256 ?? "";

function scram(password) {
  if (!/^[A-Za-z0-9]{48}$/.test(password ?? "")) throw new Error("Unexpected generated website credential");
  const salt = randomBytes(16);
  const saltedKey = pbkdf2Sync(password, salt, 4096, 32, "sha256");
  const clientKey = createHmac("sha256", saltedKey).update("Client Key").digest();
  const serverKey = createHmac("sha256", saltedKey).update("Server Key").digest();
  try {
    const storedKey = createHash("sha256").update(clientKey).digest("base64");
    return `SCRAM-SHA-256$4096:${salt.toString("base64")}$${storedKey}:${serverKey.toString("base64")}`;
  } finally {
    saltedKey.fill(0);
    clientKey.fill(0);
    serverKey.fill(0);
  }
}

async function main() {
  const mode = process.argv[2];
  const { WEBSITE_OPERATOR_CLUSTER_ARN: resourceArn, WEBSITE_OPERATOR_SECRET_ARN: operatorSecret } = process.env;
  const account = /^arn:aws:rds:us-east-2:([0-9]{12}):cluster:[A-Za-z][A-Za-z0-9-]{0,62}$/.exec(resourceArn)?.[1];
  if (!["bind", "verify"].includes(mode) || !account ||
      !new RegExp(`^arn:aws:secretsmanager:us-east-2:${account}:secret:rds!cluster-[a-f0-9-]{36}-[A-Za-z0-9]{6}$`).test(operatorSecret ?? "")) {
    throw new Error("Invalid approved website runtime binding parameters");
  }

  const options = { region, maxAttempts: 1 };
  const rds = new RDSDataClient(options);
  const secrets = new SecretsManagerClient(options);
  const base = { resourceArn, secretArn: operatorSecret };
  const send = (client, command) => client.send(command, { abortSignal: AbortSignal.timeout(12_000) });
  const query = (sql, authentication, parameters) => send(rds, new ExecuteStatementCommand({
    ...authentication, database, sql, ...(parameters && { parameters }), continueAfterTimeout: false,
  }));

  async function verifyRuntime(runtime) {
    const descriptor = await send(secrets, new DescribeSecretCommand({ SecretId: runtime.name }));
    if (!descriptor.ARN || descriptor.DeletedDate) return false;
    const result = await query(`SELECT session_user='${runtime.role}' AND current_user=session_user
      AND NOT has_schema_privilege(current_user,'private','CREATE')
      AND NOT has_schema_privilege(current_user,'cloud_accounts','CREATE')
      AND NOT has_table_privilege(current_user,'private.github_production_website_effects','SELECT,INSERT,UPDATE,DELETE')
      AND NOT has_function_privilege(current_user,
        'private.claim_github_production_website_effect_v1(uuid,integer,uuid,uuid,uuid,bigint,jsonb,jsonb,jsonb,text,timestamptz,jsonb)','EXECUTE')`,
    { resourceArn, secretArn: descriptor.ARN });
    return result?.records?.[0]?.[0]?.booleanValue === true;
  }
  async function verifyAll() {
    for (const runtime of runtimes) if (!await verifyRuntime(runtime)) return "unconfirmed";
    return "verified";
  }
  if (mode === "verify") return await verifyAll();

  const sql = readFileSync(new URL("../sql/cloud-accounts/qualification/bind-production-website-work-runtimes.sql", import.meta.url));
  if (!/^[a-f0-9]{64}$/.test(expectedSource) ||
      createHash("sha256").update(sql).digest("hex") !== expectedSource) throw new Error("Pinned website runtime binding changed");

  const transactionId = (await send(rds, new BeginTransactionCommand({ ...base, database })))?.transactionId;
  if (!transactionId) throw new Error("Website runtime transaction unavailable");
  const transaction = { ...base, transactionId };
  let commitAttempted = false;
  try {
    await query("SET LOCAL lock_timeout='1500ms'", transaction);
    await query("SET LOCAL statement_timeout='12s'", transaction);
    await query("DO $guard$ BEGIN IF NOT pg_try_advisory_xact_lock(hashtextextended('paige-cloud-account-migration',0)) THEN RAISE EXCEPTION 'Primary writer active'; END IF; END $guard$;", transaction);
    const ready = await query(`SELECT current_user='cloud_migration_admin' AND current_user=session_user
      AND NOT pg_is_in_recovery() AND NOT EXISTS (SELECT FROM pg_roles WHERE rolname IN
        ('paige_cloud_website_admit_runtime','paige_cloud_website_publish_runtime') AND rolcanlogin)`, transaction);
    if (ready?.records?.[0]?.[0]?.booleanValue !== true) throw new Error("Dormant website runtime preimage changed");

    for (const runtime of runtimes) {
      const descriptor = await send(secrets, new DescribeSecretCommand({ SecretId: runtime.name }));
      const active = Object.entries(descriptor.VersionIdsToStages ?? {}).filter(([, stages]) => stages.includes("AWSCURRENT"));
      if (descriptor.DeletedDate || descriptor.RotationEnabled || active.length !== 1) {
        throw new Error("Approved website credential version changed");
      }
      const receipt = await send(secrets, new GetSecretValueCommand({ SecretId: runtime.name, VersionStage: "AWSCURRENT" }));
      if (typeof receipt.SecretString !== "string") throw new Error("Ineligible website credential receipt");
      const value = JSON.parse(receipt.SecretString);
      receipt.SecretString = "";
      if (value.username !== runtime.role || Object.keys(value).length !== 2) throw new Error("Website credential shape changed");
      const verifier = scram(value.password);
      value.password = "";
      await query(`SELECT set_config('${runtime.setting}',:verifier,true) IS NOT NULL`, transaction,
        [{ name: "verifier", value: { stringValue: verifier } }]);
    }
    await query(sql.toString("utf8"), transaction);
    commitAttempted = true;
    await send(rds, new CommitTransactionCommand(transaction));
  } catch (error) {
    if (!commitAttempted) {
      await send(rds, new RollbackTransactionCommand(transaction)).catch(() => null);
      return "binding_not_committed";
    }
    throw error;
  }
  const result = await verifyAll();
  return result;
}

try {
  const outcome = await main();
  console.log(JSON.stringify({ outcome }));
  if (outcome !== "verified") process.exitCode = 1;
} catch (error) {
  console.log(JSON.stringify({ outcome: "website_runtime_binding_unavailable", errorType: error.name ?? "Error" }));
  process.exitCode = 1;
}
