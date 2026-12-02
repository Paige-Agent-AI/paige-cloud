import assert from "node:assert/strict";
import test from "node:test";
import { verifyProtectedSource } from "./verify-protected-source.mjs";

function fixture() {
  const approved = {
    repositoryId: "123", workflowRunId: "456", runAttempt: "2", rulesetId: "789",
    checkIntegrationId: "15368", checkContext: "validate-owner-view",
    ref: "refs/heads/proof/source", workflowPath: ".github/workflows/source.yml",
    workflowCommit: "a".repeat(40), sourceCommit: "b".repeat(40),
    bucket: "paige-fixture-archive", key: "proof/source.zip", versionId: "fixture-version",
    byteCount: "100", sha256: "c".repeat(64),
  };
  return {
    approved,
    branch: { repositoryId: 123, ref: approved.ref, head: approved.workflowCommit, rules: [
      ...["pull_request", "deletion", "non_fast_forward"].map(type => ({type, ruleset_id: 789})),
      {type: "required_status_checks", ruleset_id: 789, parameters: {
        strict_required_status_checks_policy: true,
        required_status_checks: [{context: approved.checkContext, integration_id: 15368}],
      }},
    ] },
    ruleset: {id: 789, target: "branch", enforcement: "active", bypass_actors: []},
    run: {
      id: 456, run_attempt: 2, event: "push", status: "completed", conclusion: "success",
      head_branch: "proof/source", path: approved.workflowPath, head_sha: approved.workflowCommit,
      repository: {id: 123}, head_repository: {id: 123},
    },
    archive: {
      bucket: approved.bucket, key: approved.key, head: {
        VersionId: approved.versionId, ContentLength: 100,
        ChecksumType: "FULL_OBJECT", ChecksumSHA256: Buffer.from(approved.sha256, "hex").toString("base64"),
        ServerSideEncryption: "AES256",
      },
    },
  };
}

test("emits the existing admission writer's provider facts without granting authority", () => {
  const input = fixture();
  const {rulesetId, checkContext, checkIntegrationId, ...sourceProof} = input.approved;
  assert.deepEqual(verifyProtectedSource(input), {state: "provider_evidence_verified", sourceProof});
});

test("rejects stale producer head, missing protection and a different check integration", () => {
  const input = fixture();
  assert.throws(() => verifyProtectedSource({...input, branch: {...input.branch, repositoryId: 999}}), /branch protection/);
  assert.throws(() => verifyProtectedSource({...input, branch: {...input.branch, head: "d".repeat(40)}}), /branch protection/);
  input.branch.rules.pop();
  assert.throws(() => verifyProtectedSource(input), /branch protection/);
  const wrongProducer = fixture();
  wrongProducer.branch.rules.at(-1).parameters.required_status_checks[0].integration_id = 12;
  assert.throws(() => verifyProtectedSource(wrongProducer), /branch protection/);
});

test("rejects absent, nonempty or mismatched bypass-actor readback", () => {
  const input = fixture();
  for (const override of [{id: 456}, {target: "tag"}, {enforcement: "evaluate"},
    {bypass_actors: undefined}, {bypass_actors: [{actor_id: 1, actor_type: "Team", bypass_mode: "always"}]}]) {
    assert.throws(() => verifyProtectedSource({
      ...input, ruleset: {...input.ruleset, ...override},
    }), /no bypass actors/);
  }
  assert.throws(() => verifyProtectedSource({...input, ruleset: undefined}), /no bypass actors/);
});

test("rejects a fork, another workflow attempt and unsuccessful workflow outcomes", () => {
  for (const override of [{head_repository: {id: 999}}, {run_attempt: 1}, {conclusion: "cancelled"}, {event: "pull_request"}]) {
    const input = fixture();
    assert.throws(() => verifyProtectedSource({...input, run: {...input.run, ...override}}), /workflow attempt/);
  }
});

test("rejects a different S3 key, immutable version, size and digest provenance", () => {
  const input = fixture();
  assert.throws(() => verifyProtectedSource({...input, archive: {...input.archive, key: "other.zip"}}), /S3 source version/);
  for (const override of [{VersionId: "other"}, {ContentLength: 101}, {ChecksumType: "COMPOSITE"},
    {ChecksumSHA256: Buffer.alloc(32).toString("base64")}, {ServerSideEncryption: undefined}]) {
    assert.throws(() => verifyProtectedSource({
      ...input, archive: {...input.archive, head: {...input.archive.head, ...override}},
    }), /S3 source version/);
  }
});

test("does not accept absent version pins or non-string coordinates", () => {
  const input = fixture();
  for (const override of [{versionId: undefined}, {versionId: "null"}, {bucket: undefined}, {workflowPath: [".github/workflows/source.yml"]}]) {
    assert.throws(() => verifyProtectedSource({...input, approved: {...input.approved, ...override}}), /archive pins/);
  }
});
