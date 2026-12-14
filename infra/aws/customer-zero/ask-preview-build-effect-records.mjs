const approved = Object.freeze({
  organization: "e5e8967a-215f-4716-8daa-3b6346e08c0d",
  project: "ask-paige",
  application: "ask-paige",
  environment: "preview",
  repositoryId: "1491701857",
  repository: "paige-agent-ai/ask-paige-preview-private",
  ref: "refs/heads/ask-preview-reviewed",
  commit: "306728536cb8c53a321f43b7172e8042846c7453",
  lockfileSha256: "df4e1bce95cddbce6bce68669a04562ac988a6818115192b4ca8c0b57e5cb105",
});
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const decimal = /^[1-9][0-9]{0,19}$/;
const match = (pattern, value) => typeof value === "string" && pattern.test(value);
const args = "CAST(:tenant AS uuid), CAST(:actor AS uuid), CAST(:operation AS uuid), CAST(:work AS uuid), CAST(:version AS bigint), CAST(:attempt AS integer)";
const claimArg = "CAST(:claim AS jsonb)";
const launchArg = "CAST(:launch AS jsonb)";
const sendArg = "CAST(:send AS uuid)";
const issuerArg = "CAST(:issuer AS jsonb)";
const claimKeys = ["organization", "project", "application", "environment", "bindingId",
  "installationId", "repositoryId", "ref", "commit", "grantId", "grantGeneration"];

// Instantiate only after resolving the signed-in actor and exact one-time
// Trust claim. The database independently checks the claim and original lease.
// queryOne holds the narrowly entitled runtime identity and takes bound values.
export function createAskPreviewBuildEffectRecords({ queryOne, actor, claim }) {
  if (typeof queryOne !== "function" || !match(uuid, actor) ||
      !claim || Object.keys(claim).length !== claimKeys.length || !claimKeys.every(key => Object.hasOwn(claim, key)) ||
      !Object.entries(approved).filter(([name]) => claimKeys.includes(name))
        .every(([name, value]) => claim[name] === value) ||
      !match(uuid, claim.bindingId) || !match(uuid, claim.grantId) || claim.grantGeneration !== "1" ||
      !match(decimal, claim.installationId)) throw new TypeError("Exact approved Ask Work scope required");
  const authority = JSON.stringify(claim);
  const { bindingId, installationId } = claim;

  function selectors(work, version) {
    if (!match(uuid, work?.workId) || !match(uuid, work?.operationId) || !match(decimal, version) ||
        !Number.isSafeInteger(work.attempt) || work.attempt < 1 || work.attempt > 25) {
      throw new TypeError("Exact Work attempt required");
    }
    return { tenant: approved.organization, actor, operation: work.operationId, work: work.workId,
      version, attempt: work.attempt };
  }

  function readSourceClaim(work, signal) {
    const sql = `SELECT CAST(cloud_accounts.claim_ask_preview_build_source_v1(${args}, ${claimArg}) AS text)`;
    return queryOne(sql, { ...selectors(work, work?.workVersion), claim: authority }, signal);
  }

  async function claimPublication(work, signal) {
    const result = await readSourceClaim(work, signal);
    if (!match(uuid, result?.artifactOperationId) || !Number.isFinite(Date.parse(result.publishNotAfter))) return null;
    if (result.retainedPublicationId != null &&
        (!match(uuid, result.retainedPublicationId) || !result.retainedSourceArchive)) return null;
    return { status: "claimed", work, artifactOperationId: result.artifactOperationId,
      bindingId, installationId, source: approved, publishNotAfter: result.publishNotAfter,
      retainedArchive: result.retainedPublicationId == null ? result.sourceArchive : result.retainedSourceArchive,
      retainedPublicationId: result.retainedPublicationId };
  }

  async function canPublish({ work, artifactOperationId, bindingId: expectedBinding }, signal) {
    if (expectedBinding !== bindingId || !match(uuid, artifactOperationId)) return false;
    const current = await readSourceClaim(work, signal);
    return current?.artifactOperationId === artifactOperationId;
  }

  async function recordPublication({ work, publication, bindingId: expectedBinding }, signal) {
    if (expectedBinding !== bindingId || !match(uuid, publication?.artifactOperationId)) return false;
    const sql = `SELECT CAST(to_jsonb(cloud_accounts.record_ask_preview_build_source_v1(
      ${args}, ${claimArg}, CAST(:publication AS uuid), CAST(:archive AS jsonb))) AS text)`;
    return await queryOne(sql, { ...selectors(work, work?.workVersion), claim: authority, publication: publication.artifactOperationId,
      archive: JSON.stringify(publication.sourceArchive) }, signal) === true;
  }

  return Object.freeze({
    claimPublication, canPublish, recordPublication,
    openWork(operationId, signal) {
      if (!match(uuid, operationId)) throw new TypeError("Exact approved operation required");
      return queryOne(`SELECT CAST(cloud_accounts.open_ask_preview_github_work_v1(
        CAST(:actor AS uuid), CAST(:operation AS uuid), ${claimArg}) AS text)`,
      { actor, operation: operationId, claim: authority }, signal);
    },
    markWork(work, launch, signal) {
      const { tenant: _tenant, ...values } = selectors(work, work?.workVersion);
      return queryOne(`SELECT CAST(cloud_accounts.mark_ask_preview_github_work_v1(
        CAST(:actor AS uuid), CAST(:operation AS uuid), CAST(:work AS uuid),
        CAST(:version AS bigint), CAST(:attempt AS integer), ${claimArg}, ${launchArg}) AS text)`,
      { ...values, claim: authority, launch: JSON.stringify(launch) }, signal);
    },
    claimSender(work, launch, caller, signal) {
      return queryOne(`SELECT CAST(cloud_accounts.claim_ask_preview_build_send_v1(
        ${args}, ${claimArg}, ${launchArg}, ${issuerArg}) AS text)`,
      { ...selectors(work, work.markedVersion), claim: authority,
        launch: JSON.stringify(launch), issuer: JSON.stringify(caller) }, signal);
    },
    async canSend(work, launch, send, caller, signal) {
      if (!match(uuid, send)) return false;
      return await queryOne(`SELECT CAST(to_jsonb(cloud_accounts.can_send_ask_preview_build_v1(
        ${args}, ${claimArg}, ${launchArg}, ${sendArg}, ${issuerArg})) AS text)`,
      { ...selectors(work, work.markedVersion), claim: authority, launch: JSON.stringify(launch),
        send, issuer: JSON.stringify(caller) }, signal) === true;
    },
    async settleSender({ work, sendId, id = null }, signal) {
      if (!match(uuid, sendId)) return false;
      return await queryOne(`SELECT CAST(to_jsonb(cloud_accounts.settle_ask_preview_build_send_v1(
        ${args}, ${sendArg}, CAST(:build AS text))) AS text)`,
      { ...selectors(work, work.markedVersion), send: sendId, build: id }, signal) === true;
    },
    readSender(work, signal) {
      return queryOne(`SELECT CAST(cloud_accounts.read_ask_preview_build_send_v1(${args}) AS text)`,
        selectors(work, work.markedVersion), signal);
    },
  });
}
