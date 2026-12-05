import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { applyAgentRenewalMigration, verifyAgentBindingTransitionBaseline } from "./bootstrap.mjs";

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
  let ledger;
  let writes = 0;
  let correctPrivileges = true;
  const execute = async (sql, params) => {
    if (sql.endsWith("WHERE version = '014'")) return exactChecksum;
    if (sql.startsWith("SELECT checksum")) {
      assert.deepEqual(params, { version: "016" });
      return ledger;
    }
    if (sql.startsWith("DO $cloud_ddl$ BEGIN")) {
      assert.match(sql, /SELECT 2;/);
      writes++;
      return;
    }
    if (sql.startsWith("INSERT INTO cloud_account_migrations.applied")) {
      assert.deepEqual(params, { version: "016", checksum: renewalChecksum });
      ledger = params.checksum;
      return;
    }
    assert.match(sql, /has_table_privilege\('paige_cloud_app'::name,/);
    assert.match(sql, /engineering_agent_admissions/);
    assert.match(sql, /has_any_column_privilege\('paige_cloud_app'::name,/);
    assert.match(sql, /has_function_privilege\('paige_cloud_app'::name,/);
    assert.match(sql, /renew_engineering_agent\(/);
    assert.match(sql, /project_engineering_agent_admission\(/);
    assert.match(sql, /IS DISTINCT FROM true/);
    assert.match(sql, /IS DISTINCT FROM false/);
    return String(correctPrivileges);
  };
  assert.equal(await applyAgentRenewalMigration(migration, renewal, execute), true);
  assert.equal(await applyAgentRenewalMigration(migration, renewal, execute), false);
  correctPrivileges = false;
  await assert.rejects(applyAgentRenewalMigration(migration, renewal, execute), /privileges differ/);
  ledger = "unreviewed";
  await assert.rejects(applyAgentRenewalMigration(migration, renewal, execute), /migration differs/);
  assert.equal(writes, 1);
});

test("renewal refuses to install or query new objects without the exact 014 receipt", async () => {
  for (const receipt of [undefined, "unreviewed"]) {
    await assert.rejects(applyAgentRenewalMigration(migration, migration, async (sql) => {
      assert.match(sql, /applied WHERE version = '014'$/);
      return receipt;
    }), /grants baseline differs/);
  }
});
