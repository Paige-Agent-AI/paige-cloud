import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const sha1 = /^[a-f0-9]{40}$/;
const sha256 = /^[a-f0-9]{64}$/;
const id = value => typeof value === "string" ? value
  : Number.isSafeInteger(value) ? String(value) : "";
const positive = /^[1-9][0-9]{0,19}$/;

// Review pins and live observations must be collected independently by the
// operator. This assembles provider facts for Rail. It does not grant admission.
export function verifyProtectedSource({ approved, branch, ruleset, run, archive }) {
  if (!approved || ![approved.repositoryId, approved.workflowRunId,
    approved.rulesetId, approved.checkIntegrationId].every(value => positive.test(id(value))) ||
      !/^[1-9][0-9]{0,8}$/.test(id(approved.runAttempt)) || !/^[1-9][0-9]{0,17}$/.test(id(approved.byteCount)) ||
      ![approved.workflowCommit, approved.sourceCommit].every(value => typeof value === "string" && sha1.test(value)) ||
      typeof approved.sha256 !== "string" || !sha256.test(approved.sha256) ||
      typeof approved.ref !== "string" || !approved.ref.startsWith("refs/heads/") ||
      approved.ref.length <= "refs/heads/".length ||
      typeof approved.workflowPath !== "string" || !/^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/.test(approved.workflowPath) ||
      typeof approved.bucket !== "string" || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(approved.bucket) ||
      typeof approved.key !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,767}$/.test(approved.key) ||
      /(^|\/)\.\.?(\/|$)|\/\/|\/$/.test(approved.key) ||
      typeof approved.versionId !== "string" || !/^[A-Za-z0-9._+=/-]{1,1024}$/.test(approved.versionId) ||
      approved.versionId === "null" ||
      typeof approved.checkContext !== "string" || !approved.checkContext) {
    throw new Error("Exact reviewed producer and archive pins are required");
  }

  const rules = Array.isArray(branch?.rules) ? branch.rules.filter(
    rule => id(rule?.ruleset_id) === id(approved.rulesetId)) : [];
  const requiredCheck = rules.some(rule => rule.type === "required_status_checks" &&
    rule.parameters?.strict_required_status_checks_policy === true &&
    Array.isArray(rule.parameters.required_status_checks) &&
    rule.parameters.required_status_checks.some(check =>
      check?.context === approved.checkContext && id(check.integration_id) === id(approved.checkIntegrationId)));
  if (id(branch?.repositoryId) !== id(approved.repositoryId) ||
      branch.ref !== approved.ref || branch.head !== approved.workflowCommit || !requiredCheck ||
      !["pull_request", "non_fast_forward", "deletion"].every(type => rules.some(rule => rule.type === type))) {
    throw new Error("Effective branch protection or protected head differs from review");
  }

  if (id(ruleset?.id) !== id(approved.rulesetId) || ruleset.target !== "branch" ||
      ruleset.enforcement !== "active" || !Array.isArray(ruleset.bypass_actors) ||
      ruleset.bypass_actors.length !== 0) {
    throw new Error("The active protected producer ruleset must explicitly have no bypass actors");
  }

  if (run?.event !== "push" || run.status !== "completed" || run.conclusion !== "success" ||
      "refs/heads/" + run.head_branch !== approved.ref || run.path !== approved.workflowPath ||
      run.head_sha !== approved.workflowCommit || id(run.id) !== id(approved.workflowRunId) ||
      id(run.run_attempt) !== id(approved.runAttempt) ||
      id(run.repository?.id) !== id(approved.repositoryId) ||
      id(run.head_repository?.id) !== id(approved.repositoryId)) {
    throw new Error("GitHub workflow attempt differs from the reviewed protected producer");
  }

  const object = archive?.head;
  if (archive?.bucket !== approved.bucket || archive?.key !== approved.key ||
      object?.VersionId !== approved.versionId || id(object?.ContentLength) !== id(approved.byteCount) ||
      object?.ChecksumType !== "FULL_OBJECT" ||
      object?.ChecksumSHA256 !== Buffer.from(approved.sha256, "hex").toString("base64") ||
      !["AES256", "aws:kms", "aws:kms:dsse"].includes(object?.ServerSideEncryption)) {
    throw new Error("Immutable S3 source version differs from the independently reviewed archive");
  }

  return {
    state: "provider_evidence_verified",
    sourceProof: {
      repositoryId: id(approved.repositoryId), ref: approved.ref, workflowPath: approved.workflowPath,
      workflowRunId: id(approved.workflowRunId), runAttempt: id(approved.runAttempt),
      workflowCommit: approved.workflowCommit, sourceCommit: approved.sourceCommit,
      bucket: approved.bucket, key: approved.key, versionId: approved.versionId,
      byteCount: id(approved.byteCount), sha256: approved.sha256,
    },
  };
}

const railContract = "paige.cloud.repository-source-admission.v1";
const workRailContract = "paige.cloud.repository-source-admission.v2";
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const matches = (pattern, value) => typeof value === "string" && pattern.test(value);

// The HTTPS handler supplies its server-resolved Accounts scope. Prepare the
// exact approval arguments before Trust redemption or original Rail lookup.
export function prepareSourceAdmissionIntent(request, provider) {
  const { operationId, requester, organization, project, application, environment, bindingId } = request ?? {};
  if (![operationId, requester, organization, bindingId].every(value => matches(uuid, value)) ||
      ![project, application, environment].every(value => matches(slug, value))) {
    throw new Error("Exact Cloud intent and Accounts scope are required");
  }
  const { sourceProof } = verifyProtectedSource(provider);
  return { operationId, requester, organization, project, application, environment, bindingId, sourceProof };
}

export function sourceAdmissionIntentSha256(intent) {
  return createHash("sha256").update(JSON.stringify(intent)).digest("hex");
}

// The operator pins the Accounts intent, a current original authority decision
// and the independently resolved original Rail identity. Keep the encoding
// stable: this digest is filed as redacted detail through the original writer.
function prepareSourceAdmissionEvidence(request, provider, contract) {
  const { authorityDecisionId, railTenantId, railActorId, claimedIntentSha256 } = request ?? {};
  if (![authorityDecisionId, railTenantId, railActorId].every(value => matches(uuid, value))) {
    throw new Error("Exact Cloud intent, authority decision and original Rail identity are required");
  }
  const intent = prepareSourceAdmissionIntent(request, provider);
  if (!matches(sha256, claimedIntentSha256) || sourceAdmissionIntentSha256(intent) !== claimedIntentSha256) {
    throw new Error("Current source intent differs from the redeemed Trust approval");
  }
  const { operationId, requester, organization, project, application, environment, bindingId, sourceProof } = intent;
  const identifiers = [operationId, requester, organization, bindingId, authorityDecisionId,
    railTenantId, railActorId];
  const scope = [project, application, environment];
  const evidenceSha256 = createHash("sha256").update(JSON.stringify([
    contract, ...identifiers, ...scope, sourceProof,
  ])).digest("hex");
  return { intent, evidenceSha256 };
}

export function prepareSourceAdmissionRail(request, provider) {
  const { intent, evidenceSha256 } = prepareSourceAdmissionEvidence(request, provider, railContract);
  return {
    sourceProof: intent.sourceProof,
    detail: { contract: railContract, evidenceSha256 },
  };
}

function matchesSourceAdmissionReceipt(rail, request) {
  const row = rail?.receipt;
  return rail?.state === "recorded" && matches(uuid, row?.id) &&
    row.tenant_id === request.railTenantId && row.actor_id === request.railActorId &&
    row.source_kind === "capability_run" && row.source_id === request.operationId &&
    row.source_revision === 0 && row.capability_key === "cloud_source_admission" &&
    row.outcome === "capability_succeeded";
}

// Read the outcome independently through the original Rail reader. The cloud
// database still checks the otherwise authorized writer and current owner/binding.
export function verifySourceAdmissionRail({ request, provider, rail }) {
  const { sourceProof, detail } = prepareSourceAdmissionRail(request, provider);
  const row = rail?.receipt;
  if (!matchesSourceAdmissionReceipt(rail, request) || row.detail?.contract !== detail.contract ||
      row.detail?.evidenceSha256 !== detail.evidenceSha256 || Object.keys(row.detail).length !== 2) {
    throw new Error("Original Rail did not return an exact successful source admission receipt");
  }
  return {
    state: "rail_evidence_verified",
    railReceiptId: row.id,
    evidenceSha256: detail.evidenceSha256,
    sourceProof,
  };
}

// The original dispatch owner writes this projection into Work's immutable
// authority_context. Work assigns the current attempt and opaque binding digest.
export function prepareSourceAdmissionWork(request, provider) {
  const { intent, evidenceSha256 } = prepareSourceAdmissionEvidence(request, provider, workRailContract);
  const { organization, project, application, environment, bindingId, sourceProof } = intent;
  return {
    sourceProof,
    authorityContext: {
      cloudSourceAdmissionV2: {
        approvalDecisionId: request.authorityDecisionId,
        sourceIntentSha256: request.claimedIntentSha256,
        evidenceSha256,
        destination: { organization, project, application, environment, bindingId },
      },
    },
  };
}

// Construct the approved-argument shape for the source-specific native proposal.
// The mapped original requester may differ from the Cloud Accounts actor.
export function prepareSourceAdmissionWorkProposal(request, provider) {
  const { authorityContext } = prepareSourceAdmissionWork(request, provider);
  return {
    toolName: "cloud_source_admission",
    tenantId: request.railTenantId,
    args: {
      operation_id: request.operationId,
      requester_id: request.railActorId,
      cloudSourceAdmissionV2: authorityContext.cloudSourceAdmissionV2,
    },
  };
}


function exactKeys(value, keys) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function sameFields(value, expected) {
  const keys = Object.keys(expected);
  return exactKeys(value, keys) && keys.every(key => value[key] === expected[key]);
}

function matchesWorkDetail(detail, context, work, bindingSha256) {
  return exactKeys(detail, [
    "contract", "approvalDecisionId", "sourceIntentSha256", "evidenceSha256",
    "destination", "work", "bindingSha256",
  ]) && detail.contract === workRailContract &&
    detail.approvalDecisionId === context.approvalDecisionId &&
    detail.sourceIntentSha256 === context.sourceIntentSha256 &&
    detail.evidenceSha256 === context.evidenceSha256 &&
    sameFields(detail.destination, context.destination) &&
    sameFields(detail.work, { id: work.id, version: work.version, attempt: work.attempt }) &&
    detail.bindingSha256 === bindingSha256;
}

// workRead is the original scoped binding observation retained before the Rail
// write. rail is the separate fresh current read, never the writer result.
export function verifySourceAdmissionWorkRail({ request, provider, workRead, rail }) {
  const { sourceProof, authorityContext } = prepareSourceAdmissionWork(request, provider);
  const context = authorityContext.cloudSourceAdmissionV2;
  const binding = workRead?.binding;
  const work = binding?.work;
  const row = rail?.receipt;
  if (!exactKeys(workRead, ["state", "binding", "jobAttemptId"]) || workRead.state !== "binding_observed" ||
      !matches(uuid, work?.id) || !matches(/^[1-9][0-9]{0,18}$/, work.version) ||
      !Number.isInteger(work.attempt) || work.attempt < 1 || work.attempt > 2147483647 ||
      !matches(sha256, binding.bindingSha256) ||
      !matchesWorkDetail(binding, context, work, binding.bindingSha256) ||
      workRead.jobAttemptId !== work.id + ":" + work.attempt ||
      !exactKeys(rail, ["state", "receipt"]) || !matchesSourceAdmissionReceipt(rail, request) ||
      row.job_attempt_id !== workRead.jobAttemptId ||
      !matchesWorkDetail(row.detail, context, work, binding.bindingSha256)) {
    throw new Error("Original Rail did not return an exact successful receipt for the current Work attempt");
  }
  return {
    state: "rail_evidence_verified",
    railReceiptId: row.id,
    evidenceSha256: context.evidenceSha256,
    sourceProof,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [option, path] = process.argv.slice(2);
    const modes = new Map([
      ["--prepare-rail", ({ request, provider }) => prepareSourceAdmissionRail(request, provider)],
      ["--verify-rail", verifySourceAdmissionRail],
      ["--prepare-work", ({ request, provider }) => prepareSourceAdmissionWork(request, provider)],
      ["--prepare-work-proposal", ({ request, provider }) => prepareSourceAdmissionWorkProposal(request, provider)],
      ["--verify-work-rail", verifySourceAdmissionWorkRail],
    ]);
    if (!(process.argv.length === 3 || (process.argv.length === 4 && modes.has(option)))) {
      throw new Error("Provide one private JSON file with an optional Rail or Work mode");
    }
    const input = JSON.parse(readFileSync(path ?? option, "utf8"));
    const verify = path === undefined ? verifyProtectedSource : modes.get(option);
    const result = verify(input);
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(`Protected source rejected: ${error instanceof SyntaxError ? "invalid JSON" : error.message}`);
    process.exitCode = 1;
  }
}
