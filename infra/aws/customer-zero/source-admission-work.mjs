import { isDeepStrictEqual } from "node:util";
import { prepareSourceAdmissionWorkProposal } from "./verify-protected-source.mjs";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const fingerprintPattern = /^[a-f0-9]{16}$/;
const sourceCommitPattern = /^[a-f0-9]{40}$/;
const segment = /^[a-z0-9][a-z0-9-]{0,47}$/;
const destinationFields = ["organization", "project", "application", "environment"];
const instantPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

const issueSql = `SELECT private.issue_cloud_source_admission_confirmation_v1(
  $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::text, $7::jsonb, $8::timestamptz
) AS result`;
const claimSql = `SELECT private.claim_cloud_source_admission_confirmation_v1(
  $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7::text, $8::jsonb, $9::timestamptz
) AS result`;
const registrationSql = `SELECT private.register_cloud_source_admission_work_v1(
  $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::text, $7::jsonb
) AS result`;

const match = (pattern, value) => typeof value === "string" && pattern.test(value);
const instant = value => match(instantPattern, value) ? Date.parse(value) : NaN;

function scopedTarget({ actor, scope, operationId, sourceCommit } = {}) {
  if (!match(uuid, actor) || !match(uuid, operationId) || !match(uuid, scope?.organization) ||
      !destinationFields.slice(1).every(field => match(segment, scope[field])) ||
      !match(sourceCommitPattern, sourceCommit)) {
    throw new Error("Exact Cloud source admission target is required");
  }
  return { actor, operationId, sourceCommit, scope: Object.fromEntries(
    destinationFields.map(field => [field, scope[field]])) };
}

async function oneResult(query, sql, values) {
  const readback = await query(sql, values);
  const result = readback?.rows?.length === 1 && readback.rows[0]?.result;
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new Error("Unverified original source admission response");
  }
  return result;
}

// Only a protected Cloud entry may construct this adapter. Its authority reader
// resolves current Cloud owner, provider, Trust decision, and native membership
// mapping independently. Each SQL port uses a distinct qualified native identity.
export function createSourceAdmissionWorkRegistration({
  readCurrentAuthority, issueQuery, claimQuery, registrationQuery, clock = Date.now,
}) {
  if (![readCurrentAuthority, issueQuery, claimQuery, registrationQuery, clock]
    .every(port => typeof port === "function")) {
    throw new Error("Qualified source admission readers and native callers are required");
  }

  async function resolve(target) {
    const observation = await readCurrentAuthority(structuredClone(target));
    const request = observation?.request;
    if (observation?.state !== "authorized" || !request || request.requester !== target.actor ||
        request.operationId !== target.operationId ||
        !destinationFields.every(field => request[field] === target.scope[field]) ||
        observation.provider?.approved?.sourceCommit !== target.sourceCommit ||
        !match(uuid, observation.sponsorId) || !match(fingerprintPattern, observation.fingerprint) ||
        !(instant(observation.validUntil) > clock())) {
      throw new Error("Current source admission authority is unavailable");
    }
    const { tenantId, args } = prepareSourceAdmissionWorkProposal(request, observation.provider);
    return { tenantId, args, sponsorId: observation.sponsorId,
      fingerprint: observation.fingerprint, validUntil: observation.validUntil };
  }

  function matchesIssue(current, issued) {
    return current.tenantId === issued.tenantId && current.sponsorId === issued.sponsorId &&
      current.fingerprint === issued.fingerprint && isDeepStrictEqual(current.args, issued.args);
  }

  return {
    async issue(target, issueRequestId) {
      target = scopedTarget(target);
      if (!match(uuid, issueRequestId)) throw new Error("Original issue request is required");
      const { tenantId, args, sponsorId, fingerprint, validUntil } = await resolve(target);
      const row = await oneResult(issueQuery, issueSql, [
        tenantId, args.requester_id, sponsorId, target.operationId, issueRequestId, fingerprint,
        JSON.stringify(args.cloudSourceAdmissionV2), new Date(instant(validUntil)).toISOString(),
      ]);
      const expires = instant(row.expires_at);
      if (!match(uuid, row.confirmation_id) || row.fingerprint !== fingerprint ||
          !(expires > clock() && expires <= instant(validUntil))) {
        throw new Error("Original source admission issue could not be verified");
      }
      return { tenantId, sponsorId, args, fingerprint, issueRequestId,
        confirmationId: row.confirmation_id, expiresAt: row.expires_at };
    },

    async register(target, issued, claimRequestId) {
      target = scopedTarget(target);
      if (!match(uuid, issued?.confirmationId) || !match(uuid, issued.issueRequestId) ||
          !match(uuid, claimRequestId) || claimRequestId === issued.issueRequestId ||
          !(instant(issued.expiresAt) > clock())) {
        throw new Error("Current original confirmation and a distinct claim request are required");
      }
      issued = structuredClone(issued);
      const current = await resolve(target);
      if (!matchesIssue(current, issued) || !(instant(issued.expiresAt) > clock())) {
        throw new Error("Source admission confirmation differs from current authority");
      }
      const { tenantId, sponsorId, args, fingerprint, validUntil } = current;
      const { confirmationId, expiresAt } = issued;
      const claimUntil = new Date(Math.min(instant(validUntil), instant(expiresAt))).toISOString();
      const projection = JSON.stringify(args.cloudSourceAdmissionV2);
      const claimed = await oneResult(claimQuery, claimSql, [
        tenantId, args.requester_id, sponsorId, target.operationId, confirmationId,
        claimRequestId, fingerprint, projection, claimUntil,
      ]);
      if (claimed.confirmation_id !== confirmationId || claimed.request_nonce !== claimRequestId ||
          claimed.fingerprint !== fingerprint || typeof claimed.replayed !== "boolean" ||
          !isDeepStrictEqual(claimed.args, args)) {
        throw new Error("Original source admission claim could not be verified");
      }

      const fresh = await resolve(target);
      if (!matchesIssue(fresh, issued) || instant(fresh.validUntil) < instant(claimUntil) ||
          !(instant(claimUntil) > clock())) {
        throw new Error("Source admission authority changed after claim");
      }
      const row = await oneResult(registrationQuery, registrationSql, [
        tenantId, args.requester_id, target.operationId, confirmationId, claimRequestId, fingerprint, projection,
      ]);
      if (row.state !== "registered" || row.execution !== "unavailable" ||
          row.operationId !== target.operationId || !match(uuid, row.workId) || typeof row.replayed !== "boolean") {
        throw new Error("Original Work registration could not be verified");
      }
      return { state: row.state, execution: row.execution, operationId: row.operationId,
        workId: row.workId, replayed: row.replayed };
    },
  };
}
