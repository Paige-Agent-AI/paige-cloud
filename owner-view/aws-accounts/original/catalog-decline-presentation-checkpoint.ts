import type {
  CatalogAttemptKey,
  CatalogHostPorts,
} from "./catalog-decline-host.ts";

// Original owner session only. The installed lock rechecks the exact current
// Work, sponsor, registration, key and doctrine. Project only the checkpoint.
export const catalogPresentationCheckpointSql = `SELECT CAST(jsonb_build_object(
  'workId', w.id, 'workVersion', w.version::text, 'attempt', w.attempt_count,
  'presentationRef', w.request_payload->>'presentationRef'
) AS text) FROM private.lock_cloud_catalog_decline_attempt_v1(CAST(:attemptKey AS jsonb), NULL) AS w
WHERE w.id IS NOT NULL AND w.status = 'claimed' AND w.lease_until > clock_timestamp()
  AND w.request_payload = jsonb_build_object('presentationRef', w.request_payload->>'presentationRef')
  AND w.request_payload->>'presentationRef' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'`;

type QueryOne = (
  statement: typeof catalogPresentationCheckpointSql,
  parameters: Readonly<{ attemptKey: string }>,
) => Promise<string | null>;

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Resume from an already persisted presentation. An actual host release must create it first. */
export function createCatalogPresentationCheckpointReader(
  queryOne: QueryOne,
  { requireAuthoritativeRead = false } = {},
): CatalogHostPorts["readJournal"] {
  return async (attempt) => {
    const key: CatalogAttemptKey = Object.freeze({
      organization: attempt.organization,
      project: attempt.project,
      application: attempt.application,
      environment: attempt.environment,
      sponsorId: attempt.sponsorId,
      connectionId: attempt.connectionId,
      workId: attempt.workId,
      workVersion: attempt.workVersion,
      attempt: attempt.attempt,
      threadId: attempt.threadId,
      proposalId: attempt.proposalId,
      proposalDigest: attempt.proposalDigest,
    });

    let receipt;
    try {
      const scalar = await queryOne(catalogPresentationCheckpointSql, {
        attemptKey: JSON.stringify(key),
      });
      if (scalar === null) return null;
      if (typeof scalar !== "string") {
        throw new Error("Invalid catalog presentation checkpoint");
      }
      receipt = JSON.parse(scalar);
    } catch (error) {
      if (requireAuthoritativeRead) throw error;
      return null;
    }
    if (
      !receipt || receipt.workId !== key.workId ||
      receipt.workVersion !== key.workVersion ||
      receipt.attempt !== 1 || key.attempt !== 1 ||
      typeof receipt.presentationRef !== "string" ||
      !uuid.test(receipt.presentationRef)
    ) {
      if (requireAuthoritativeRead) {
        throw new Error("Invalid catalog presentation checkpoint");
      }
      return null;
    }

    return {
      key,
      presentation: {
        scope: {
          organization: key.organization,
          project: key.project,
          application: key.application,
          environment: key.environment,
          actorId: key.sponsorId,
          threadId: key.threadId,
          attemptId: key.workId,
        },
        proposalId: key.proposalId,
        proposalDigest: key.proposalDigest,
        operation: "services.catalog.read",
        method: "GET",
        path:
          `/api/cloud/v1/organizations/${key.organization}/projects/${key.project}/applications/${key.application}/environments/${key.environment}/services`,
        receiptRef: receipt.presentationRef,
        sequence: 1,
      },
      closure: null,
    };
  };
}
