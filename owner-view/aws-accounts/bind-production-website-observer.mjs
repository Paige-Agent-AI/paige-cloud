import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { BeginTransactionCommand, CommitTransactionCommand, ExecuteStatementCommand, RDSDataClient,
  RollbackTransactionCommand } from "@aws-sdk/client-rds-data";
import { DescribeSecretCommand, GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";

const region = "us-east-2";
const database = "paige_cloud";
const role = "paige_cloud_website_observe_runtime";
const observerName = "paige-cloud/github-production-website-observer";
const expectedSource = "5120c11548ddd1ded2100c6fb26bc78902ee345c7bcbb6e0117785b74781b468";

function scram(password) {
  if (!/^[A-Za-z0-9]{48}$/.test(password ?? "")) throw new Error("Unexpected generated observer credential");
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
  const { WEBSITE_OPERATOR_CLUSTER_ARN: resourceArn, WEBSITE_OPERATOR_SECRET_ARN: operatorSecret,
    WEBSITE_OBSERVER_SECRET_ARN: secretArn, WEBSITE_OBSERVER_SECRET_VERSION: versionId } = process.env;
  const account = /^arn:aws:rds:us-east-2:([0-9]{12}):cluster:[A-Za-z][A-Za-z0-9-]{0,62}$/.exec(resourceArn)?.[1];
  if (!["bind", "verify"].includes(mode) || !account ||
      !new RegExp(`^arn:aws:secretsmanager:us-east-2:${account}:secret:rds!cluster-[a-f0-9-]{36}-[A-Za-z0-9]{6}$`).test(operatorSecret ?? "") ||
      !new RegExp(`^arn:aws:secretsmanager:us-east-2:${account}:secret:${observerName}-[A-Za-z0-9]{6}$`).test(secretArn ?? "") ||
      !/^[a-f0-9-]{36}$/.test(versionId ?? "")) throw new Error("Invalid approved website observer binding parameters");

  const options = { region, maxAttempts: 1 };
  const rds = new RDSDataClient(options);
  const secrets = new SecretsManagerClient(options);
  const base = { resourceArn, secretArn: operatorSecret };
  const send = (client, command) => client.send(command, { abortSignal: AbortSignal.timeout(12_000) });
  const query = (sql, authentication, parameters) => send(rds, new ExecuteStatementCommand({
    ...authentication, database, sql, ...(parameters && { parameters }), continueAfterTimeout: false,
  }));
  async function confirmVersion() {
    const metadata = await send(secrets, new DescribeSecretCommand({ SecretId: secretArn }));
    const active = Object.entries(metadata.VersionIdsToStages ?? {}).filter(([, stages]) => stages.includes("AWSCURRENT"));
    if (metadata.ARN !== secretArn || metadata.Name !== observerName || metadata.DeletedDate ||
        metadata.RotationEnabled || active.length !== 1 || active[0][0] !== versionId) {
      throw new Error("Approved observer credential version changed");
    }
  }
  async function verify() {
    await confirmVersion();
    const result = await query(`SELECT session_user='${role}' AND current_user=session_user
      AND private.read_github_production_website_observer_job_v1(NULL::uuid,NULL::text,NULL::text,NULL::uuid,NULL::uuid) IS NULL
      AND NOT has_table_privilege(current_user,'private.github_production_website_effects','SELECT,INSERT,UPDATE,DELETE')
      AND NOT has_function_privilege(current_user,'private.claim_github_production_website_effect_v1(uuid,integer,uuid,uuid,uuid,bigint,jsonb,jsonb,jsonb,text,timestamptz,jsonb)','EXECUTE')`,
    { resourceArn, secretArn });
    await confirmVersion();
    return result?.records?.[0]?.[0]?.booleanValue === true;
  }
  if (mode === "verify") return await verify() ? "verified" : "unconfirmed";

  const sql = readFileSync(new URL("../sql/cloud-accounts/qualification/bind-production-website-observer.sql", import.meta.url));
  if (createHash("sha256").update(sql).digest("hex") !== expectedSource) throw new Error("Pinned website observer binding changed");
  await confirmVersion();
  const { transactionId } = await send(rds, new BeginTransactionCommand({ ...base, database }));
  if (!transactionId) throw new Error("Website observer transaction unavailable");
  const transaction = { ...base, transactionId };
  let commitAttempted = false;
  try {
    await query("SET LOCAL lock_timeout='1500ms'", transaction);
    await query("SET LOCAL statement_timeout='12s'", transaction);
    await query("DO $guard$ BEGIN IF NOT pg_try_advisory_xact_lock(hashtextextended('paige-cloud-account-migration',0)) THEN RAISE EXCEPTION 'Primary writer active'; END IF; END $guard$;", transaction);
    const ready = await query(`SELECT current_user='cloud_migration_admin' AND current_user=session_user
      AND NOT pg_is_in_recovery() AND (SELECT NOT rolcanlogin FROM pg_roles WHERE rolname='${role}')`, transaction);
    if (ready?.records?.[0]?.[0]?.booleanValue !== true) throw new Error("Dormant observer preimage changed; only readback is allowed");

    const receipt = await send(secrets, new GetSecretValueCommand({ SecretId: secretArn, VersionId: versionId, VersionStage: "AWSCURRENT" }));
    if (receipt.ARN !== secretArn || receipt.VersionId !== versionId || !receipt.VersionStages?.includes("AWSCURRENT") ||
        typeof receipt.SecretString !== "string") throw new Error("Ineligible observer credential receipt");
    const value = JSON.parse(receipt.SecretString);
    receipt.SecretString = "";
    if (value.username !== role || Object.keys(value).length !== 2) throw new Error("Observer credential shape changed");
    const verifier = scram(value.password);
    value.password = "";
    await query("SELECT set_config('paige.website.observer.verifier',:verifier,true) IS NOT NULL", transaction,
      [{ name: "verifier", value: { stringValue: verifier } }]);
    await query(sql.toString("utf8"), transaction);
    await confirmVersion();
    commitAttempted = true;
    await send(rds, new CommitTransactionCommand(transaction));
  } catch {
    if (!commitAttempted) {
      await send(rds, new RollbackTransactionCommand(transaction)).catch(() => null);
      return "binding_not_committed";
    }
  }
  return await verify().then(ok => ok ? "verified" : "unconfirmed", () => "unconfirmed");
}

try {
  const outcome = await main();
  console.log(JSON.stringify({ outcome }));
  if (outcome !== "verified") process.exitCode = 1;
} catch (error) {
  console.log(JSON.stringify({ outcome: "observer_binding_unavailable", errorType: error.name ?? "Error" }));
  process.exitCode = 1;
}
