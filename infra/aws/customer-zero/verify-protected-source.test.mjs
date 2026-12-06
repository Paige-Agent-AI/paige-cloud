import assert from "node:assert/strict";
import test from "node:test";
import { createAccountHandler } from "../../../owner-view/aws-accounts/handler.mjs";
import { createSourceAdmissionPreparationClient, createSourceAdmissionPreparationWorker }
  from "../../../owner-view/aws-accounts/source-admission-preparation-client.mjs";
import { prepareSourceAdmissionIntent, prepareSourceAdmissionRail, prepareSourceAdmissionWork,
  prepareSourceAdmissionWorkProposal, sourceAdmissionIntentSha256,
  verifyProtectedSource, verifySourceAdmissionRail, verifySourceAdmissionWorkRail } from "./verify-protected-source.mjs";
import { createSourceAdmissionPreparation } from "./source-admission-preparation.mjs";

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


function railFixture() {
  const id = suffix => `10000000-0000-4000-8000-00000000000${suffix}`;
  const request = {
    operationId: id(1), requester: id(2), organization: id(3),
    project: "folio", application: "files", environment: "preview",
    bindingId: id(4), authorityDecisionId: id(5), railTenantId: id(6), railActorId: id(7),
  };
  const provider = fixture();
  request.claimedIntentSha256 = sourceAdmissionIntentSha256(prepareSourceAdmissionIntent(request, provider));
  const { detail } = prepareSourceAdmissionRail(request, provider);
  return { request, provider, rail: { state: "recorded", receipt: {
    id: id(8), tenant_id: request.railTenantId, actor_id: request.railActorId,
    source_kind: "capability_run", source_id: request.operationId, source_revision: 0,
    capability_key: "cloud_source_admission", outcome: "capability_succeeded", detail,
  } } };
}

test("consumes the exact durable Rail event and source digest for the existing writer", () => {
  const input = railFixture();
  const { sourceProof, detail } = prepareSourceAdmissionRail(input.request, input.provider);
  assert.deepEqual(verifySourceAdmissionRail(input), {
    state: "rail_evidence_verified", railReceiptId: input.rail.receipt.id,
    evidenceSha256: detail.evidenceSha256, sourceProof,
  });
  assert.match(detail.evidenceSha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(Object.keys(detail), ["contract", "evidenceSha256"]);
});

test("prepares exact approval arguments before any authority decision or Rail identity exists", () => {
  const { request, provider } = railFixture();
  const { authorityDecisionId, railTenantId, railActorId, claimedIntentSha256, ...scope } = request;
  const approval = prepareSourceAdmissionIntent(scope, provider);
  assert.deepEqual(approval, { ...scope, sourceProof: verifyProtectedSource(provider).sourceProof });
  assert.deepEqual(prepareSourceAdmissionIntent(request, provider), approval);
  assert.throws(() => prepareSourceAdmissionRail(scope, provider), /authority decision and original Rail identity/);
  assert.throws(() => prepareSourceAdmissionIntent({ ...scope, environment: "wrong/environment" }, provider),
    /Exact Cloud intent/);
});

test("prepares current owned source and returns digests without internal provider coordinates", async () => {
  const { request, provider } = railFixture();
  const binding = { id: request.bindingId, deliveryMethod: "github-actions-oidc.v1", repositoryId: "123",
    ref: provider.approved.ref, workflowPath: provider.approved.workflowPath };
  const scope = { organization: request.organization, project: request.project,
    application: request.application, environment: request.environment };
  const submitted = { actor: request.requester, scope, operationId: request.operationId,
    sourceCommit: provider.approved.sourceCommit };
  const calls = [];
  const prepare = createSourceAdmissionPreparation({
    async readOwnedBinding(actor, target) { calls.push(["binding", actor, target]); return binding; },
    async readProtectedSource(input) { calls.push(["provider", input]); return provider; }
  });
  const first = await prepare.prepare(submitted);
  assert.deepEqual(await prepare.prepare(submitted), first);
  assert.deepEqual(first, { status: 200, result: {
    state: "source_intent_prepared",
    operationId: submitted.operationId,
    sourceCommit: submitted.sourceCommit,
    artifactSha256: provider.approved.sha256,
    intentSha256: first.result.intentSha256
  } });
  assert.match(first.result.intentSha256, /^[a-f0-9]{64}$/);
  assert.equal(first.result.intentSha256, request.claimedIntentSha256);
  assert.deepEqual(calls.slice(0, 3), [
    ["binding", submitted.actor, scope],
    ["provider", { binding, sourceCommit: submitted.sourceCommit }],
    ["binding", submitted.actor, scope]
  ]);
  const differentOperation = await prepare.prepare({ ...submitted, operationId: request.railActorId });
  assert.notEqual(differentOperation.result.intentSha256, first.result.intentSha256);
});

test("does not read producer evidence for a missing scope, and detects revocation and source mismatches", async () => {
  const { request, provider } = railFixture();
  const original = { id: request.bindingId, deliveryMethod: "github-actions-oidc.v1", repositoryId: "123",
    ref: provider.approved.ref, workflowPath: provider.approved.workflowPath };
  const options = { actor: request.requester, scope: { organization: request.organization,
    project: request.project, application: request.application, environment: request.environment },
    operationId: request.operationId, sourceCommit: provider.approved.sourceCommit };
  for (const [first, second, expected, reads] of [
    [null, null, 404, 0],
    [{ ...original, deliveryMethod: "codeconnections.v1" }, original, 409, 0],
    [original, null, 404, 1],
    [original, { ...original, id: request.railActorId }, 409, 1],
    [{ ...original, repositoryId: "999" }, { ...original, repositoryId: "999" }, 409, 1]
  ]) {
    let bound = 0;
    let read = 0;
    const gate = createSourceAdmissionPreparation({
      async readOwnedBinding() { return bound++ ? second : first; },
      async readProtectedSource() { read += 1; return provider; }
    });
    assert.deepEqual(await gate.prepare(options), { status: expected });
    assert.equal(read, reads);
  }
  for (const [current, expected] of [
    [null, 404],
    [{ ...original, workflowPath: ".github/workflows/replaced.yml" }, 409],
    [original, 503]
  ]) {
    let bindingReads = 0;
    const gate = createSourceAdmissionPreparation({
      async readOwnedBinding() { return bindingReads++ ? current : original; },
      async readProtectedSource() { throw new Error("Protected source unavailable"); }
    });
    assert.deepEqual(await gate.prepare(options), { status: expected });
    assert.equal(bindingReads, 2);
  }
  const current = createSourceAdmissionPreparation({
    async readOwnedBinding() { return original; },
    async readProtectedSource() { return provider; }
  });
  assert.deepEqual(await current.prepare({ ...options, sourceCommit: "e".repeat(40) }), { status: 409 });
  provider.archive.head.VersionId = "some-other-version";
  assert.deepEqual(await current.prepare(options), { status: 409 });
});

test("the ordinary Accounts pathway reaches the protected-source verifier without returning private evidence", async () => {
  const { request, provider } = railFixture();
  const origin = "https://cloud.example.test";
  const edgeKey = "synthetic-test-edge-key-at-least-32-chars";
  const token = "source.intent.test";
  const binding = { id: request.bindingId, deliveryMethod: "github-actions-oidc.v1", repositoryId: provider.approved.repositoryId,
    ref: provider.approved.ref, workflowPath: provider.approved.workflowPath };
  const scope = { organization: request.organization, project: request.project,
    application: request.application, environment: request.environment };
  let reads = 0;
  const worker = createSourceAdmissionPreparationWorker(createSourceAdmissionPreparation({
    async readOwnedBinding(actor, target) {
      return actor === request.requester && target.organization === scope.organization && target.project === scope.project &&
        target.application === scope.application && target.environment === scope.environment ? binding : null;
    },
    async readProtectedSource() { reads += 1; return provider; }
  }));
  const workerArn = "arn:aws:lambda:us-east-2:123456789012:function:source-preparation:7";
  const sourceAdmissionPreparation = createSourceAdmissionPreparationClient({ functionArn: workerArn,
    async invoke({ functionArn, event }) {
      assert.equal(functionArn, workerArn);
      return { StatusCode: 200, ExecutedVersion: "7", Payload: new TextEncoder().encode(JSON.stringify(await worker(event))) };
    }
  });
  const handler = createAccountHandler({
    origin, edgeKey, enrollmentMode: "public", sourceAdmissionPreparation,
    identity: { async verify(value) { return value === token ? { email: "owner@example.test" } : null; } },
    records: { async reserveAccountEmail() { return true; }, async findIdentity() { return request.requester; } }
  });
  const input = {
    rawPath: `/api/cloud/v1/organizations/${scope.organization}/projects/${scope.project}/applications/${scope.application}/environments/${scope.environment}/source-admission/prepare`,
    requestContext: { http: { method: "POST" } },
    headers: { "x-paige-cloud-edge": edgeKey, origin, "content-type": "application/json" },
    cookies: ["__Host-paige_cloud_session=" + token],
    body: JSON.stringify({ operationId: request.operationId, sourceCommit: provider.approved.sourceCommit })
  };
  const otherTarget = { ...input, rawPath: input.rawPath.replace("/preview/", "/foreign/") };
  assert.equal((await handler(otherTarget)).statusCode, 404);
  assert.equal(reads, 0);
  const response = await handler(input);
  assert.equal(response.statusCode, 200);
  assert.equal(reads, 1);
  const reply = JSON.parse(response.body);
  assert.deepEqual(Object.keys(reply), ["state", "operationId", "sourceCommit", "artifactSha256", "intentSha256"]);
  assert.equal(reply.sourceCommit, provider.approved.sourceCommit);
  assert.equal(reply.artifactSha256, provider.approved.sha256);
  assert.ok(!response.body.includes(provider.approved.bucket));
  provider.run.run_attempt += 1;
  assert.equal((await handler(input)).statusCode, 409);
});

test("rejects forged references, changed Cloud authority or scope, and stale provider evidence", () => {
  const input = railFixture();
  for (const changed of [{ environment: "production" }, { requester: input.request.railActorId },
    { bindingId: input.request.requester }, { claimedIntentSha256: undefined }, { claimedIntentSha256: "f".repeat(64) }]) {
    assert.throws(() => verifySourceAdmissionRail({
      ...input, request: { ...input.request, ...changed },
    }), /differs from the redeemed Trust approval/);
  }
  for (const changed of [{ authorityDecisionId: input.request.bindingId },
    { railActorId: input.request.requester }]) {
    assert.throws(() => verifySourceAdmissionRail({
      ...input, request: { ...input.request, ...changed },
    }), /exact successful source admission receipt/);
  }
  assert.throws(() => prepareSourceAdmissionRail({ ...input.request, project: "x".repeat(49) },
    input.provider), /Exact Cloud intent/);
  input.provider.branch.head = "d".repeat(40);
  assert.throws(() => verifySourceAdmissionRail(input), /branch protection/);
});

test("rejects a verified replacement archive before preparing an original Rail event", () => {
  const input = railFixture();
  input.provider.approved.versionId = "new-immutable-version";
  input.provider.archive.head.VersionId = "new-immutable-version";
  assert.equal(verifyProtectedSource(input.provider).state, "provider_evidence_verified");
  assert.throws(() => prepareSourceAdmissionRail(input.request, input.provider), /differs from the redeemed Trust approval/);
});

test("rejects absent, conflicting, failed and unrelated original receipts", () => {
  const input = railFixture();
  for (const state of ["not_found", "conflict", "not_succeeded", "unavailable"]) {
    assert.throws(() => verifySourceAdmissionRail({ ...input, rail: { ...input.rail, state } }), /Original Rail/);
  }
  for (const changed of [{ id: null }, { tenant_id: input.request.organization },
    { actor_id: input.request.requester }, { source_id: input.request.bindingId }, { source_revision: 1 },
    { capability_key: "crm_task_update" }, { outcome: "capability_outcome_unknown" },
    { detail: { ...input.rail.receipt.detail, evidenceSha256: "0".repeat(64) } },
    { detail: { ...input.rail.receipt.detail, unexpected: true } }]) {
    assert.throws(() => verifySourceAdmissionRail({
      ...input, rail: { state: "recorded", receipt: { ...input.rail.receipt, ...changed } },
    }), /Original Rail/);
  }
});

function workRailFixture() {
  const { request, provider } = railFixture();
  const { authorityContext } = prepareSourceAdmissionWork(request, provider);
  const work = { id: "10000000-0000-4000-8000-000000000009", version: "3", attempt: 1 };
  const jobAttemptId = work.id + ":" + work.attempt;
  const binding = {
    contract: "paige.cloud.repository-source-admission.v2",
    ...authorityContext.cloudSourceAdmissionV2,
    work,
    bindingSha256: "f".repeat(64),
  };
  return {
    request, provider, workRead: { state: "binding_observed", binding, jobAttemptId },
    rail: { state: "recorded", receipt: {
      id: "10000000-0000-4000-8000-000000000008",
      tenant_id: request.railTenantId, actor_id: request.railActorId,
      source_kind: "capability_run", source_id: request.operationId, source_revision: 0,
      capability_key: "cloud_source_admission", outcome: "capability_succeeded",
      job_attempt_id: jobAttemptId, detail: structuredClone(binding),
    } },
  };
}

test("prepares Work context from the exact approved source intent for the original resolver", () => {
  const { request, provider } = railFixture();
  const { authorityContext, sourceProof } = prepareSourceAdmissionWork(request, provider);
  assert.deepEqual(sourceProof, verifyProtectedSource(provider).sourceProof);
  assert.deepEqual(Object.keys(authorityContext), ["cloudSourceAdmissionV2"]);
  const context = authorityContext.cloudSourceAdmissionV2;
  assert.match(context.evidenceSha256, /^[a-f0-9]{64}$/);
  assert.notEqual(context.evidenceSha256, prepareSourceAdmissionRail(request, provider).detail.evidenceSha256);
  assert.deepEqual(context, {
    approvalDecisionId: request.authorityDecisionId,
    sourceIntentSha256: request.claimedIntentSha256,
    evidenceSha256: context.evidenceSha256,
    destination: {
      organization: request.organization, project: request.project, application: request.application,
      environment: request.environment, bindingId: request.bindingId,
    },
  });
  assert.throws(() => prepareSourceAdmissionWork({ ...request, environment: "production" }, provider),
    /redeemed Trust approval/);
});

test("verifies the native Work attempt and opaque binding against an independent current Rail receipt", () => {
  const input = workRailFixture();
  const { request, provider, workRead, rail } = input;
  const { sourceProof, authorityContext } = prepareSourceAdmissionWork(request, provider);
  assert.deepEqual(verifySourceAdmissionWorkRail(input), {
    state: "rail_evidence_verified", railReceiptId: rail.receipt.id,
    evidenceSha256: authorityContext.cloudSourceAdmissionV2.evidenceSha256, sourceProof,
  });
  assert.throws(() => verifySourceAdmissionRail(input), /Original Rail/);
  assert.throws(() => verifySourceAdmissionWorkRail({ ...input, rail: railFixture().rail }), /Original Rail/);
  assert.equal(workRead.binding.bindingSha256, "f".repeat(64));
});

test("holds prior, historical, foreign and uncertain receipts at the admission boundary", () => {
  const input = workRailFixture();
  for (const state of ["historical", "not_succeeded", "binding_observed", "unavailable", "conflict"]) {
    assert.throws(() => verifySourceAdmissionWorkRail({ ...input, rail: { ...input.rail, state } }), /Original Rail/);
  }
  const { receipt } = input.rail;
  const { detail } = receipt;
  for (const patch of [
    { job_attempt_id: detail.work.id + ":2" }, { source_revision: 1 }, { source_id: input.request.bindingId },
    { actor_id: input.request.requester }, { tenant_id: input.request.organization },
    { outcome: "capability_outcome_unknown" },
    { detail: { ...detail, work: { ...detail.work, version: "4" } } },
    { detail: { ...detail, approvalDecisionId: input.request.bindingId } },
    { detail: { ...detail, bindingSha256: "d".repeat(64) } },
    { detail: { ...detail, sourceIntentSha256: "d".repeat(64) } },
    { detail: { ...detail, evidenceSha256: "d".repeat(64) } },
    { detail: { ...detail, destination: { ...detail.destination, environment: "production" } } },
  ]) {
    assert.throws(() => verifySourceAdmissionWorkRail({ ...input, rail: {
      state: "recorded", receipt: { ...receipt, ...patch },
    } }), /Original Rail/);
  }
  for (const work of [{ ...detail.work, attempt: 2 }, { ...detail.work, version: "4" }]) {
    assert.throws(() => verifySourceAdmissionWorkRail({ ...input, workRead: {
      state: "binding_observed", binding: { ...detail, work }, jobAttemptId: work.id + ":" + work.attempt,
    } }), /Original Rail/);
  }
  assert.throws(() => verifySourceAdmissionWorkRail({ ...input, workRead: undefined }), /Original Rail/);
});

test("prepares the original source-specific Work proposal from current server-resolved identities", () => {
  const { request, provider } = railFixture();
  const { authorityContext } = prepareSourceAdmissionWork(request, provider);
  const proposal = prepareSourceAdmissionWorkProposal({
    ...request, confirmationId: request.bindingId, claimRequestId: request.operationId, dispatch: true,
  }, provider);
  assert.deepEqual(proposal, {
    toolName: "cloud_source_admission",
    tenantId: request.railTenantId,
    args: {
      operation_id: request.operationId,
      requester_id: request.railActorId,
      cloudSourceAdmissionV2: authorityContext.cloudSourceAdmissionV2,
    },
  });
  assert.notEqual(proposal.args.requester_id, request.requester);
  assert.throws(() => prepareSourceAdmissionWorkProposal({
    ...request, requester: request.railActorId,
  }, provider), /redeemed Trust approval/);
  assert.throws(() => prepareSourceAdmissionWorkProposal({
    ...request, railActorId: "unmapped",
  }, provider), /original Rail identity/);
});
