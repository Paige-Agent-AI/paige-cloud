// Operator-only migration entry point. Do not package this module in the Lambda ZIP.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

function migrationParts(raw) {
  const migration = raw.trim().match(/^BEGIN;([\s\S]+)COMMIT;$/)?.[1];
  if (!migration || migration.includes("$cloud_ddl$")) throw new Error("Unexpected migration boundary");
  const hash = createHash("sha256").update(raw.replaceAll("\r\n", "\n")).digest("hex");
  return { migration, hash };
}

export async function applyAccountMigration(raw, execute, readRuntimeCredential) {
  const { migration, hash } = migrationParts(raw);
  await execute("DO $cloud_lock$ BEGIN PERFORM pg_advisory_xact_lock(hashtextextended('paige-cloud-account-migration', 0)); END $cloud_lock$");
  await execute("CREATE SCHEMA IF NOT EXISTS cloud_account_migrations");
  await execute("REVOKE ALL ON SCHEMA cloud_account_migrations FROM PUBLIC");
  await execute("CREATE TABLE IF NOT EXISTS cloud_account_migrations.applied (version text PRIMARY KEY, checksum text NOT NULL)");
  const existing = await execute("SELECT checksum FROM cloud_account_migrations.applied WHERE version = '001'");
  if (existing) {
    if (existing !== hash) throw new Error("Applied account migration differs from reviewed source");
    return false;
  }

  const { username, password } = await readRuntimeCredential();
  if (username !== "paige_cloud_app" || typeof password !== "string" || password.length < 32) {
    throw new Error("Application database credential does not match its provisioned role");
  }
  await execute("CREATE ROLE paige_cloud_account_runtime NOLOGIN");
  await execute("SELECT length(set_config('paige_cloud.bootstrap_password', :password, true))", { password });
  await execute(`DO $cloud_role$ BEGIN
    EXECUTE format('CREATE ROLE paige_cloud_app LOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS PASSWORD %L',
      current_setting('paige_cloud.bootstrap_password'));
    GRANT paige_cloud_account_runtime TO paige_cloud_app;
    GRANT CONNECT ON DATABASE paige_cloud TO paige_cloud_app;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Application database login setup failed';
  END $cloud_role$`);
  await execute(`DO $cloud_ddl$ BEGIN ${migration} END $cloud_ddl$`);
  await execute("INSERT INTO cloud_account_migrations.applied (version, checksum) VALUES ('001', :checksum)", { checksum: hash });
  return true;
}

async function applyAdditiveMigration(version, raw, execute) {
  const { migration, hash } = migrationParts(raw);
  const applied = await execute("SELECT checksum FROM cloud_account_migrations.applied WHERE version = :version", { version });
  if (applied) {
    if (applied !== hash) throw new Error("Applied migration differs from reviewed source");
    return false;
  }
  await execute(`DO $cloud_ddl$ BEGIN ${migration} END $cloud_ddl$`);
  await execute("INSERT INTO cloud_account_migrations.applied (version, checksum) VALUES (:version, :checksum)", { version, checksum: hash });
  return true;
}

export async function applySourceAdmissionMigrations({ admission, bindingRead, preparationReader }, execute) {
  const admissionApplied = await applyAdditiveMigration("013", admission, execute);
  const bindingReadApplied = await applyAdditiveMigration("015", bindingRead, execute);
  const preparationReaderApplied = await applyAdditiveMigration("020", preparationReader, execute);
  return admissionApplied || bindingReadApplied || preparationReaderApplied;
}

const bindingTransitionTable = "cloud_accounts.repository_binding_operations";
const bindingTransitionWriter = "cloud_accounts.record_repository_binding_operation(uuid, uuid, uuid, text, text, text, uuid, uuid, text, text, text, text, text, text)";
const bindingTransitionAbsent = `to_regclass('${bindingTransitionTable}') IS NULL
      AND to_regprocedure('${bindingTransitionWriter}') IS NULL`;
const bindingTransitionPresent = `EXISTS (SELECT 1 FROM pg_catalog.pg_class
        WHERE oid = to_regclass('${bindingTransitionTable}') AND relkind = 'r')
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_proc
        WHERE oid = to_regprocedure('${bindingTransitionWriter}') AND prokind = 'f' AND NOT prosecdef)`;

function bindingTransitionDenied(role) {
  return `NOT has_table_privilege(${role}, to_regclass('${bindingTransitionTable}'), 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
      AND NOT has_function_privilege(${role}, to_regprocedure('${bindingTransitionWriter}'), 'EXECUTE')`;
}

export async function verifyAgentBindingTransitionBaseline(raw, execute) {
  const checksum = await execute("SELECT checksum FROM cloud_account_migrations.applied WHERE version = '011'");
  if (checksum !== undefined && checksum !== migrationParts(raw).hash) {
    throw new Error("Repository binding migration differs from reviewed source");
  }
  const expected = checksum === undefined
    ? bindingTransitionAbsent
    : `${bindingTransitionPresent} AND ${bindingTransitionDenied("'paige_cloud_app'")}`;
  const matches = await execute(`SELECT (${expected})::text`);
  if (matches !== "true") throw new Error("Repository binding catalog differs from its migration receipt");
  return checksum !== undefined;
}

const renewalPrivileges = `
      AND NOT EXISTS (
        SELECT 1 FROM unnest(ARRAY[
          'cloud_accounts.engineering_agent_connections', 'cloud_accounts.engineering_agent_doctrine',
          'cloud_accounts.engineering_agent_admissions', 'cloud_accounts.engineering_agent_assertions'
        ]) AS protected_relation(name)
        WHERE has_table_privilege(current_user, to_regclass(protected_relation.name),
          'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') IS DISTINCT FROM false
          OR has_any_column_privilege(current_user, to_regclass(protected_relation.name),
            'SELECT, INSERT, UPDATE, REFERENCES') IS DISTINCT FROM false
      )
      AND NOT EXISTS (
        SELECT 1 FROM unnest(ARRAY[
          'cloud_accounts.list_engineering_agent_connections(uuid, uuid, text, text, text, uuid)',
          'cloud_accounts.accept_engineering_agent_connection(uuid, uuid, text, text, text, uuid, text)',
          'cloud_accounts.revoke_engineering_agent_connection(uuid, uuid, text, text, text, uuid)',
          'cloud_accounts.read_engineering_agent_connection_key(uuid, text, text, text, uuid)',
          'cloud_accounts.renew_engineering_agent(uuid, text, text, text, uuid, text, uuid, timestamptz, uuid, text)'
        ]) AS runtime_function(signature)
        WHERE has_function_privilege(current_user, to_regprocedure(runtime_function.signature), 'EXECUTE')
          IS DISTINCT FROM true
      )
      AND NOT EXISTS (
        SELECT 1 FROM unnest(ARRAY[
          'cloud_accounts.project_engineering_agent_doctrine(bigint, text)',
          'cloud_accounts.project_engineering_agent_admission(uuid, bigint, bigint, text, uuid, timestamptz)',
          'cloud_accounts.project_scoped_engineering_agent_admission(uuid, uuid, text, text, text, uuid, text, bigint, bigint, text, uuid, timestamptz)',
          'cloud_accounts.has_engineering_agent_admission_receipt(uuid, uuid, text, text, text, uuid, text, bigint, bigint, text, uuid, timestamptz)'
        ]) AS evidence_function(signature)
        WHERE has_function_privilege(current_user, to_regprocedure(evidence_function.signature), 'EXECUTE')
          IS DISTINCT FROM false
      )`;

export async function applyAgentRenewalMigration(grants, renewal, directory, scopedAdmission, admissionReceipt, execute) {
  const grantsChecksum = await execute("SELECT checksum FROM cloud_account_migrations.applied WHERE version = '014'");
  if (grantsChecksum !== migrationParts(grants).hash) {
    throw new Error("Engineering Agent grants baseline differs from reviewed source");
  }
  const applied = await applyAdditiveMigration("016", renewal, execute);
  const directoryApplied = await applyAdditiveMigration("017", directory, execute);
  const scopedAdmissionApplied = await applyAdditiveMigration("018", scopedAdmission, execute);
  const admissionReceiptApplied = await applyAdditiveMigration("019", admissionReceipt, execute);
  const privilegeCheck = renewalPrivileges.replaceAll("current_user", "'paige_cloud_app'::name");
  const matches = await execute(`SELECT (true ${privilegeCheck})::text`);
  if (matches !== "true") throw new Error("Engineering Agent renewal privileges differ from reviewed source");
  return applied || directoryApplied || scopedAdmissionApplied || admissionReceiptApplied;
}

async function bootstrap(mode) {
  const previewOnly = mode === "--private-preview-only";
  const engineeringAgentOnly = mode === "--engineering-agent-only";
  const renewalOnly = mode === "--engineering-agent-renewal-only";
  const verifiesAgentGrants = engineeringAgentOnly || renewalOnly;
  const {
    CLOUD_DB_CLUSTER_ARN: resourceArn, CLOUD_DB_ADMIN_SECRET_ARN: secretArn,
    CLOUD_DB_RUNTIME_SECRET_ARN: runtimeSecretArn
  } = process.env;
  if (!resourceArn || !secretArn || !runtimeSecretArn || secretArn === runtimeSecretArn) {
    throw new Error("Separate operator and application database credentials are required");
  }
  const raw = await readFile(new URL("../sql/cloud-accounts/001-accounts.sql", import.meta.url), "utf8");
  const registry = await readFile(new URL("../sql/cloud-accounts/002-registry.sql", import.meta.url), "utf8");
  const observation = await readFile(new URL("../sql/cloud-accounts/003-workload-observation.sql", import.meta.url), "utf8");
  const organizationName = await readFile(new URL("../sql/cloud-accounts/004-organization-name.sql", import.meta.url), "utf8");
  const workloadConfiguration = await readFile(new URL("../sql/cloud-accounts/005-workload-configuration.sql", import.meta.url), "utf8");
  const configurationHistory = await readFile(new URL("../sql/cloud-accounts/006-configuration-history.sql", import.meta.url), "utf8");
  const accountEmailAdmission = await readFile(new URL("../sql/cloud-accounts/007-account-email-admission.sql", import.meta.url), "utf8");
  const accountEmailCapacity = await readFile(new URL("../sql/cloud-accounts/008-account-email-capacity.sql", import.meta.url), "utf8");
  const accountEmailProviderWindow = await readFile(new URL("../sql/cloud-accounts/009-account-email-provider-window.sql", import.meta.url), "utf8");
  const repositoryBinding = await readFile(new URL("../sql/cloud-accounts/010-repository-binding.sql", import.meta.url), "utf8");
  const repositoryBindingTransitions = await readFile(new URL("../sql/cloud-accounts/011-repository-binding-transitions.sql", import.meta.url), "utf8");
  const privatePreviewSetup = await readFile(new URL("../sql/cloud-accounts/012-private-preview-setup.sql", import.meta.url), "utf8");
  const engineeringAgentGrants = verifiesAgentGrants
    ? await readFile(new URL("../sql/cloud-accounts/014-engineering-agent-grants.sql", import.meta.url), "utf8")
    : null;
  const renewal = renewalOnly
    ? await readFile(new URL("../sql/cloud-accounts/016-engineering-agent-connections.sql", import.meta.url), "utf8")
    : null;
  const directory = renewalOnly
    ? await readFile(new URL("../sql/cloud-accounts/017-engineering-agent-connection-directory.sql", import.meta.url), "utf8")
    : null;
  const scopedAdmission = renewalOnly
    ? await readFile(new URL("../sql/cloud-accounts/018-scoped-engineering-agent-admission.sql", import.meta.url), "utf8")
    : null;
  const admissionReceipt = renewalOnly
    ? await readFile(new URL("../sql/cloud-accounts/019-engineering-agent-admission-receipt.sql", import.meta.url), "utf8")
    : null;
  const sourceAdmission = mode !== undefined ? null : {
    admission: await readFile(new URL("../sql/cloud-accounts/013-repository-source-admission.sql", import.meta.url), "utf8"),
    bindingRead: await readFile(new URL("../sql/cloud-accounts/015-source-admission-binding-read.sql", import.meta.url), "utf8"),
    preparationReader: await readFile(new URL("../sql/cloud-accounts/020-source-preparation-reader.sql", import.meta.url), "utf8")
  };
  const baseline = [
    ["001", raw], ["002", registry], ["003", observation], ["004", organizationName], ["005", workloadConfiguration],
    ["006", configurationHistory], ["007", accountEmailAdmission], ["008", accountEmailCapacity],
    ["009", accountEmailProviderWindow], ["010", repositoryBinding]
  ];
  const connection = { resourceArn, secretArn, database: "paige_cloud" };
  const { BeginTransactionCommand, CommitTransactionCommand, ExecuteStatementCommand, RDSDataClient,
    RollbackTransactionCommand } = await import("@aws-sdk/client-rds-data");
  const data = new RDSDataClient({});
  const { transactionId } = await data.send(new BeginTransactionCommand(connection));
  if (!transactionId) throw new Error("Database migration transaction was not created");
  const transaction = { ...connection, transactionId };

  async function execute(sql, params = {}) {
    const parameters = Object.entries(params).map(([name, value]) => ({ name, value: { stringValue: value } }));
    const response = await data.send(new ExecuteStatementCommand({ ...transaction, sql, parameters }));
    return response.records?.[0]?.[0]?.stringValue;
  }

  let applied;
  let bindingTransitionApplied = !previewOnly;
  try {
    if (previewOnly || verifiesAgentGrants) {
      await execute("DO $cloud_lock$ BEGIN PERFORM pg_advisory_xact_lock(hashtextextended('paige-cloud-account-migration', 0)); END $cloud_lock$");
      const required = verifiesAgentGrants ? [...baseline, ["012", privatePreviewSetup]] : baseline;
      for (const [version, source] of required) {
        const checksum = await execute("SELECT checksum FROM cloud_account_migrations.applied WHERE version = :version", { version });
        if (checksum !== migrationParts(source).hash) throw new Error("Accounts baseline differs from reviewed source");
      }
      if (verifiesAgentGrants) {
        bindingTransitionApplied = await verifyAgentBindingTransitionBaseline(repositoryBindingTransitions, execute);
      }
    } else {
      applied = await applyAccountMigration(raw, execute, async () => {
        const { GetSecretValueCommand, SecretsManagerClient } = await import("@aws-sdk/client-secrets-manager");
        const secrets = new SecretsManagerClient({});
        const secret = await secrets.send(new GetSecretValueCommand({ SecretId: runtimeSecretArn }));
        return JSON.parse(secret.SecretString ?? "{}");
      });
      for (const [version, source] of [...baseline.slice(1), ["011", repositoryBindingTransitions]]) {
        applied = (await applyAdditiveMigration(version, source, execute)) || applied;
      }
    }
    if (renewalOnly) {
      applied = await applyAgentRenewalMigration(engineeringAgentGrants, renewal, directory, scopedAdmission, admissionReceipt, execute);
    } else {
      applied = (engineeringAgentOnly
        ? await applyAdditiveMigration("014", engineeringAgentGrants, execute)
        : await applyAdditiveMigration("012", privatePreviewSetup, execute)) || applied;
    }
    if (sourceAdmission) applied = (await applySourceAdmissionMigrations(sourceAdmission, execute)) || applied;
    await data.send(new CommitTransactionCommand(transaction));
  } catch (error) {
    try {
      await data.send(new RollbackTransactionCommand(transaction));
    } catch {
      // A lost commit response is reconciled by re-reading the recorded checksum on retry.
    }
    throw error;
  }

  const check = await data.send(new ExecuteStatementCommand({
    ...connection, secretArn: runtimeSecretArn,
    sql: `SELECT current_user = 'paige_cloud_app'
      AND has_function_privilege(current_user, 'cloud_accounts.account_details(uuid)', 'EXECUTE')
      AND has_function_privilege(current_user, 'cloud_accounts.rename_organization(uuid, uuid, text, text)', 'EXECUTE')
      AND has_function_privilege(current_user, 'cloud_accounts.registry_list_projects(uuid, uuid)', 'EXECUTE')
      AND has_function_privilege(current_user, 'cloud_accounts.reserve_workload_observation(uuid, uuid, text, text, text)', 'EXECUTE')
      AND NOT has_table_privilege(current_user, 'cloud_accounts.accounts', 'SELECT, INSERT, UPDATE, DELETE')
      AND NOT has_table_privilege(current_user, 'cloud_accounts.organizations', 'SELECT, INSERT, UPDATE, DELETE')
      AND NOT has_table_privilege(current_user, 'cloud_accounts.registry_applications', 'SELECT, INSERT, UPDATE, DELETE')
      AND NOT has_table_privilege(current_user, 'cloud_accounts.workload_observation_budget', 'SELECT, INSERT, UPDATE, DELETE')
      AND has_function_privilege(current_user, 'cloud_accounts.read_workload_configuration(uuid, uuid, text, text, text, integer)', 'EXECUTE')
      AND has_function_privilege(current_user, 'cloud_accounts.save_workload_configuration(uuid, uuid, text, text, text, integer, text, integer)', 'EXECUTE')
      AND has_function_privilege(current_user, 'cloud_accounts.save_workload_configuration_v2(uuid, uuid, text, text, text, integer, text, integer)', 'EXECUTE')
      AND NOT has_function_privilege(current_user, 'cloud_accounts.save_workload_configuration_revision(uuid, uuid, text, text, text, integer, text, integer, boolean)', 'EXECUTE')
      AND has_function_privilege(current_user, 'cloud_accounts.reserve_account_email(text, text, text)', 'EXECUTE')
      AND has_function_privilege(current_user, 'cloud_accounts.read_repository_binding(uuid, uuid, text, text, text)', 'EXECUTE')
      AND has_function_privilege(current_user, 'cloud_accounts.registry_register_private_preview(uuid, uuid, text, text, text)', 'EXECUTE')
      AND has_function_privilege(current_user, 'cloud_accounts.registry_applications_with_previews(uuid, uuid, text)', 'EXECUTE')
      AND NOT has_table_privilege(current_user, 'cloud_accounts.registry_private_previews', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
      AND NOT has_table_privilege(current_user, 'cloud_accounts.account_email_admission', 'SELECT, INSERT, UPDATE, DELETE')
      AND NOT has_table_privilege(current_user, 'cloud_accounts.repository_bindings', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
      ${bindingTransitionApplied ? `AND ${bindingTransitionPresent} AND ${bindingTransitionDenied("current_user")}` : ""}
      ${verifiesAgentGrants && !bindingTransitionApplied ? `AND ${bindingTransitionAbsent}` : ""}
      ${sourceAdmission ? `AND NOT has_function_privilege(current_user, 'cloud_accounts.record_repository_binding_operation_v2(uuid, uuid, uuid, text, text, text, uuid, uuid, text, text, text, text, text, text, text, text)', 'EXECUTE')
      AND NOT has_function_privilege(current_user, 'cloud_accounts.read_source_admission_binding_v1(uuid, uuid, text, text, text)', 'EXECUTE')
      AND has_function_privilege('paige_cloud_source_preparation_reader', 'cloud_accounts.read_source_admission_binding_v1(uuid, uuid, text, text, text)', 'EXECUTE')
      AND NOT has_table_privilege(current_user, 'cloud_accounts.repository_source_admissions', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
      AND NOT has_function_privilege(current_user, 'cloud_accounts.record_repository_source_admission_v1(uuid, uuid, uuid, text, text, text, uuid, uuid, text, jsonb)', 'EXECUTE')` : ""}
      ${verifiesAgentGrants ? `AND NOT has_table_privilege(current_user, 'cloud_accounts.engineering_agent_grants', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
      AND has_function_privilege(current_user, 'cloud_accounts.issue_engineering_agent(uuid, uuid, text, text, text, uuid, text)', 'EXECUTE')
      AND has_function_privilege(current_user, 'cloud_accounts.list_engineering_agents(uuid, uuid, text, text, text)', 'EXECUTE')
      AND has_function_privilege(current_user, 'cloud_accounts.revoke_engineering_agent(uuid, uuid, text, text, text, uuid)', 'EXECUTE')
      AND has_function_privilege(current_user, 'cloud_accounts.read_engineering_agent_authority(uuid, text, text, text, uuid, text)', 'EXECUTE')` : ""}
      ${renewalOnly ? renewalPrivileges : ""}
      AND NOT has_table_privilege(current_user, 'cloud_accounts.workload_configuration_revisions', 'SELECT, INSERT, UPDATE, DELETE')`
  }));
  if (check.records?.[0]?.[0]?.booleanValue !== true) throw new Error("Application database login was not confirmed");
  console.log(applied ? "Cloud accounts migration and application login confirmed" : "Existing migration and application login confirmed");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const allowed = args.length === 0 ||
    (args.length === 1 && ["--private-preview-only", "--engineering-agent-only", "--engineering-agent-renewal-only"].includes(args[0]));
  const run = allowed ? bootstrap(args[0]) : Promise.reject(new Error("Unknown migration option"));
  run.catch(() => {
    console.error("Cloud account database readiness was not confirmed. Check the migration ledger and application credential.");
    process.exitCode = 1;
  });
}
