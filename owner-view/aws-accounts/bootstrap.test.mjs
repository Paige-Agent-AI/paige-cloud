import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { verifyAgentBindingTransitionBaseline } from "./bootstrap.mjs";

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
