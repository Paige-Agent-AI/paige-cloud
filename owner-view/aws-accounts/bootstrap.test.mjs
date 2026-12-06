import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { applyAgentRenewalMigration, applySourceAdmissionMigrations, verifyAgentBindingTransitionBaseline } from "./bootstrap.mjs";

const migration = "BEGIN; SELECT 1; COMMIT;\n";
const exactChecksum = createHash("sha256").update(migration).digest("hex");

function observations(checksum, expectedCatalog, catalogMatches = "true") {
  let reads = 0;
  return async (sql) => {
    reads++;
    if (reads === 1) {
      assert.match(sql, /applied WHERE version = '011'$/);
      return checksum;
    }
    assert.equal(reads, 2);
    assert.match(sql, /to_regclass\('cloud_accounts\.repository_binding_operations'\)/);
    assert.match(sql, /to_regprocedure\('cloud_accounts\.record_repository_binding_operation\(/);
    if (expectedCatalog === "absent") {
      assert.equal(sql.split("IS NULL").length - 1, 2);
      assert.doesNotMatch(sql, /has_function_privilege/);
    } else {
      assert.match(sql, /relkind = 'r'/);
      assert.match(sql, /prokind = 'f' AND NOT prosecdef/);
      assert.match(sql, /NOT has_table_privilege\('paige_cloud_app',/);
      assert.match(sql, /NOT has_function_privilege\('paige_cloud_app',/);
    }
    return catalogMatches;
  };
}

test("Agent bootstrap requires both repository transition objects absent when 011 is absent", async () => {
  assert.equal(await verifyAgentBindingTransitionBaseline(migration, observations(undefined, "absent")), false);
  await assert.rejects(verifyAgentBindingTransitionBaseline(migration, observations(undefined, "absent", "false")),
    /catalog differs/);
});

test("Agent bootstrap verifies the exact 011 receipt and both catalog objects when present", async () => {
  assert.equal(await verifyAgentBindingTransitionBaseline(migration, observations(exactChecksum, "present")), true);
  await assert.rejects(verifyAgentBindingTransitionBaseline(migration, observations(exactChecksum, "present", "false")),
    /catalog differs/);
  await assert.rejects(verifyAgentBindingTransitionBaseline(migration, observations("stale", "present")),
    /migration differs/);
});

test("renewal installs only with the reviewed grant baseline and verifies both permission boundaries", async () => {
  const renewal = "BEGIN; SELECT 2; COMMIT;\n";
  const renewalChecksum = createHash("sha256").update(renewal).digest("hex");
  const directory = "BEGIN; SELECT 3; COMMIT;\n";
  const directoryChecksum = createHash("sha256").update(directory).digest("hex");
  const scopedAdmission = "BEGIN; SELECT 4; COMMIT;\n";
  const scopedChecksum = createHash("sha256").update(scopedAdmission).digest("hex");
  const admissionReceipt = "BEGIN; SELECT 5; COMMIT;\n";
  const receiptChecksum = createHash("sha256").update(admissionReceipt).digest("hex");
  const checksums = { "016": renewalChecksum, "017": directoryChecksum, "018": scopedChecksum, "019": receiptChecksum };
  const ledger = new Map();
  let writes = 0;
  let correctPrivileges = true;
  const execute = async (sql, params) => {
    if (sql.endsWith("WHERE version = '014'")) return exactChecksum;
    if (sql.startsWith("SELECT checksum")) {
      assert.ok(Object.hasOwn(checksums, params.version));
      return ledger.get(params.version);
    }
    if (sql.startsWith("DO $cloud_ddl$ BEGIN")) {
      assert.match(sql, /SELECT [2345];/);
      writes++;
      return;
    }
    if (sql.startsWith("INSERT INTO cloud_account_migrations.applied")) {
      assert.equal(params.checksum, checksums[params.version]);
      ledger.set(params.version, params.checksum);
      return;
    }
    assert.match(sql, /has_table_privilege\('paige_cloud_app'::name,/);
    assert.match(sql, /engineering_agent_admissions/);
    assert.match(sql, /has_any_column_privilege\('paige_cloud_app'::name,/);
    assert.match(sql, /has_function_privilege\('paige_cloud_app'::name,/);
    assert.match(sql, /renew_engineering_agent\(/);
    assert.match(sql, /list_engineering_agent_connections\(/);
    assert.match(sql, /project_engineering_agent_admission\(/);
    assert.match(sql, /project_scoped_engineering_agent_admission\(/);
    assert.match(sql, /has_engineering_agent_admission_receipt\(/);
    assert.match(sql, /IS DISTINCT FROM true/);
    assert.match(sql, /IS DISTINCT FROM false/);
    return String(correctPrivileges);
  };
  assert.equal(await applyAgentRenewalMigration(migration, renewal, directory, scopedAdmission, admissionReceipt, execute), true);
  assert.equal(await applyAgentRenewalMigration(migration, renewal, directory, scopedAdmission, admissionReceipt, execute), false);
  correctPrivileges = false;
  await assert.rejects(applyAgentRenewalMigration(migration, renewal, directory, scopedAdmission, admissionReceipt, execute), /privileges differ/);
  ledger.set("019", "unreviewed");
  await assert.rejects(applyAgentRenewalMigration(migration, renewal, directory, scopedAdmission, admissionReceipt, execute), /migration differs/);
  assert.equal(writes, 4);
});

test("renewal refuses to install or query new objects without the exact 014 receipt", async () => {
  for (const receipt of [undefined, "unreviewed"]) {
    await assert.rejects(applyAgentRenewalMigration(migration, migration, migration, migration, migration, async (sql) => {
      assert.match(sql, /applied WHERE version = '014'$/);
      return receipt;
    }), /grants baseline differs/);
  }
});

test("source bootstrap applies the existing writer schema before its scoped binding reader", async () => {
  const source = { admission: "BEGIN; SELECT 13; COMMIT;", bindingRead: "BEGIN; SELECT 15; COMMIT;", preparationReader: "BEGIN; SELECT 20; COMMIT;" };
  const ledger = new Map();
  const changes = [];
  async function execute(sql, parameters) {
    if (sql.includes("SELECT checksum")) return ledger.get(parameters.version);
    if (sql.includes("INSERT INTO cloud_account_migrations.applied")) {
      changes.push(parameters.version);
      ledger.set(parameters.version, parameters.checksum);
    }
  }
  assert.equal(await applySourceAdmissionMigrations(source, execute), true);
  assert.deepEqual(changes, ["013", "015", "020"]);
  assert.equal(await applySourceAdmissionMigrations(source, execute), false);
  assert.deepEqual(changes, ["013", "015", "020"]);
  await assert.rejects(applySourceAdmissionMigrations({ ...source, bindingRead: migration }, execute),
    /Applied migration differs/);
  assert.deepEqual(changes, ["013", "015", "020"]);
});
