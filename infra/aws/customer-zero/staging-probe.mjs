// Ephemeral staging probe. It reports only its deployed revision marker so the
// staging workflow can verify deployment, rollback and recovery. No customer
// data or production resource is reachable from it.
export const handler = async event => ({
  statusCode: 200,
  headers: { "cache-control": "no-store", "content-type": "application/json; charset=utf-8" },
  body: JSON.stringify({ probe: "paige-cloud-staging", revision: process.env.STAGING_REVISION ?? "1",
    requestId: event?.requestContext?.requestId ?? null })
});
