import { randomUUID, createHash } from "node:crypto";
import { createSourceAdmissionPreparationWorker } from "../../../owner-view/aws-accounts/source-admission-preparation-client.mjs";
import { createSourceAdmissionPreparation } from "./source-admission-preparation.mjs";

export const evidenceContract = "paige.cloud.protected-source-observation.v1";
const numericVersion = /^arn:aws(?:-[a-z0-9-]+)?:lambda:[a-z0-9-]+:[0-9]{12}:function:[A-Za-z0-9_-]{1,64}:([1-9][0-9]*)$/;
const validId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const bindingFields = ["id", "repositoryId", "ref", "deliveryMethod", "workflowPath"];
const bindingSql = `SELECT CAST(cloud_accounts.read_source_admission_binding_v1(
  CAST(:actor AS uuid), CAST(:organization AS uuid), :project, :application, :environment
) AS text)`;

function exactKeys(value, keys) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function match(pattern, value) {
  return typeof value === "string" && pattern.test(value);
}

export function evidenceDigest(request) {
  const { bindingId, repositoryId, ref, workflowPath, sourceCommit, observationId } = request;
  return createHash("sha256").update(JSON.stringify([
    evidenceContract, bindingId, repositoryId, ref, workflowPath, sourceCommit, observationId,
  ])).digest("hex");
}

export function createManagedSourcePreparationWorker({
  executeBinding, invokeEvidence, headArchive, evidenceFunctionArn, archiveBucket,
  archivePrefix, archiveOwner, newObservationId = randomUUID,
}) {
  const evidenceVersion = typeof evidenceFunctionArn === "string" && numericVersion.exec(evidenceFunctionArn)?.[1];
  if (!evidenceVersion || !match(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, archiveBucket) ||
      !match(/^(?:[A-Za-z0-9_-]+\/)+$/, archivePrefix) || !match(/^[0-9]{12}$/, archiveOwner) ||
      ![executeBinding, invokeEvidence, headArchive, newObservationId].every(port => typeof port === "function")) {
    throw new Error("Qualified source preparation services are required");
  }

  async function readOwnedBinding(actor, scope) {
    const parameters = Object.entries({ actor, ...scope }).map(([name, value]) => ({
      name, value: { stringValue: value },
    }));
    const { records } = await executeBinding({ sql: bindingSql, parameters });
    if (records?.length !== 1 || records[0]?.length !== 1) {
      throw new Error("Unverified source binding projection");
    }
    const field = records[0][0];
    if (field?.isNull === true) return null;
    const binding = JSON.parse(field?.stringValue);
    if (!exactKeys(binding, bindingFields) || !match(validId, binding.id) ||
        !match(/^[1-9][0-9]{0,19}$/, binding.repositoryId) || typeof binding.deliveryMethod !== "string") {
      throw new Error("Unverified source binding projection");
    }
    return binding;
  }

  async function readProtectedSource({ binding, sourceCommit }) {
    const observationId = newObservationId();
    if (!match(validId, observationId)) throw new Error("Invalid source observation correlation");
    const request = { bindingId: binding.id, repositoryId: binding.repositoryId,
      ref: binding.ref, workflowPath: binding.workflowPath, sourceCommit, observationId };
    const response = await invokeEvidence({ functionArn: evidenceFunctionArn, event: { contract: evidenceContract, request } });
    if (response?.StatusCode !== 200 || response.FunctionError || response.ExecutedVersion !== evidenceVersion ||
        !(response.Payload instanceof Uint8Array) || response.Payload.byteLength > 65536) {
      throw new Error("Independent source observation is unavailable");
    }
    const envelope = JSON.parse(Buffer.from(response.Payload).toString("utf8"));
    if (!exactKeys(envelope, ["contract", "requestSha256", "evidence"]) || envelope.contract !== evidenceContract ||
        envelope.requestSha256 !== evidenceDigest(request) ||
        !exactKeys(envelope.evidence, ["approved", "branch", "ruleset", "run"])) {
      throw new Error("Independent source observation is unavailable");
    }
    const { approved } = envelope.evidence;
    if (approved?.bucket !== archiveBucket || typeof approved.key !== "string" ||
        !approved.key.startsWith(archivePrefix) || !match(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,767}$/, approved.key) ||
        /(^|\/)\.\.?(\/|$)|\/\/|\/$/.test(approved.key) ||
        !match(/^[A-Za-z0-9._+=/-]{1,1024}$/, approved.versionId) || approved.versionId === "null" ||
        approved.sourceCommit !== sourceCommit || String(approved.repositoryId) !== binding.repositoryId ||
        approved.workflowPath !== binding.workflowPath || approved.ref !== binding.ref) {
      throw new Error("Protected archive is outside the scoped repository binding");
    }

    const head = await headArchive({ Bucket: archiveBucket, Key: approved.key, VersionId: approved.versionId,
      ExpectedBucketOwner: archiveOwner, ChecksumMode: "ENABLED" });
    return { ...envelope.evidence, archive: { bucket: archiveBucket, key: approved.key, head } };
  }

  return createSourceAdmissionPreparationWorker(createSourceAdmissionPreparation({
    readOwnedBinding, readProtectedSource,
  }));
}
