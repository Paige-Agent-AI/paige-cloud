import { isDeepStrictEqual } from "node:util";
import { createPinnedOhioCodeBuildStart } from "./ask-preview-codebuild-start.mjs";
import { createCodeBuildStartReadback, createCodeBuildTerminalReadback } from "./codebuild-start-readback.mjs";
import { createProductionBuildDispatcher, prepareProductionBuildLaunch } from "./production-build-dispatch.mjs";

const args = "CAST(:tenant AS uuid),CAST(:actor AS uuid),CAST(:operation AS uuid),CAST(:work AS uuid),CAST(:version AS bigint),CAST(:attempt AS integer)";
const claimLaunch = "CAST(:claim AS jsonb),CAST(:launch AS jsonb)";
const issuerArg = "CAST(:issuer AS jsonb)";
const sendArg = "CAST(:send AS uuid)";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const unavailable = Object.freeze({ status: "outcome_unknown" });

// One host for the first production build. Its Work/Accounts queries must be
// confined to these routines and its AWS identity to the pinned project.
export function createProductionBuildCarrier({ actor, claim, launch, target, queryAccounts, queryWork,
  readProject, readCaller, lookupEvents, batchGetBuilds, transport }) {
  if (![queryAccounts, queryWork, readProject, readCaller].every(port => typeof port === "function") ||
      typeof actor !== "string" || !uuid.test(actor) || claim?.environment !== "production" ||
      !uuid.test(claim.organization ?? "") || !uuid.test(launch?.artifactOperationId ?? "") ||
      launch.recipe?.kind !== "codebuild-inline-buildspec.v1" || !isDeepStrictEqual(launch.recipe, target?.recipe)) {
    throw new TypeError("Verified production Work caller and scoped build target required");
  }
  const project = /^arn:aws:codebuild:us-east-2:([0-9]{12}):project\/([A-Za-z0-9][A-Za-z0-9_-]{1,149})$/.exec(target?.projectArn ?? "");
  if (!project || project[0] !== target.projectArn) throw new TypeError("Exact Ohio production build project required");
  const [projectArn, accountId, projectName] = project;
  const tenant = claim.organization;
  const approvedClaim = JSON.stringify(claim);
  const approvedLaunch = JSON.stringify(launch);
  const approvedTarget = structuredClone(target);
  const scope = Object.freeze({ organization: tenant, project: claim.project, application: claim.application,
    environment: claim.environment, commit: claim.commit });
  const receipt = createCodeBuildStartReadback({ lookupEvents, batchGetBuilds });
  const terminalReceipt = createCodeBuildTerminalReadback({ batchGetBuilds, clock: transport.clock });

  function selection(work, version) {
    if (!uuid.test(work?.operationId ?? "") || !uuid.test(work?.workId ?? "") ||
        typeof version !== "string" || !/^[1-9][0-9]{0,18}$/.test(version) ||
        !Number.isSafeInteger(work.attempt) || work.attempt < 1) throw new TypeError("Exact Work attempt required");
    return { tenant, actor, operation: work.operationId, work: work.workId, version, attempt: work.attempt };
  }
  const startBuild = createPinnedOhioCodeBuildStart({ ...transport, accountId, projectName, senderRole: approvedTarget.senderRole,
    async canSend({ work, sendId, caller }, signal) {
      const currentProject = await readProject(projectArn, signal);
      if (!prepareProductionBuildLaunch({ scope, target: approvedTarget, project: currentProject, launch: JSON.parse(approvedLaunch) })) {
        return false;
      }
      return await queryAccounts(`SELECT CAST(to_jsonb(cloud_accounts.can_send_github_production_build_v1(
        ${args},${claimLaunch},${sendArg},${issuerArg})) AS text)`, { ...selection(work, work.markedVersion),
        claim: approvedClaim, launch: approvedLaunch, send: sendId, issuer: JSON.stringify(caller) }, signal) === true;
    },
  });

  const dispatch = createProductionBuildDispatcher({ startBuild, clock: transport.clock,
    async claimSend(work) {
      const values = selection(work, work.markedVersion);
      const issuer = await readCaller(work);
      if (!issuer) return null;
      const grant = await queryAccounts(`SELECT CAST(cloud_accounts.claim_github_production_build_send_v1(
        ${args},${claimLaunch},${issuerArg}) AS text)`, { ...values, claim: approvedClaim, launch: approvedLaunch,
        issuer: JSON.stringify(issuer) });
      if (!grant?.sendId) return null;
      // The dispatcher compares both this fresh provider read and the retained
      // claim. A mismatch records only a proven pre-transport refusal.
      const providerProject = isDeepStrictEqual(grant.target, approvedTarget) ? await readProject(projectArn) : null;
      return { ...grant, status: "claimed", work, scope, project: providerProject, launch: JSON.parse(approvedLaunch) };
    },
    settle({ work, sendId, id }) {
      return queryAccounts(`SELECT CAST(to_jsonb(cloud_accounts.settle_github_production_build_send_v1(
        ${args},${sendArg},CAST(:build AS text))) AS text)`, { ...selection(work, work.markedVersion), send: sendId, build: id });
    },
  });

  async function readStart(work, signal) {
    const start = await queryAccounts(`SELECT CAST(cloud_accounts.read_github_production_build_send_v1(${args}) AS text)`,
      selection(work, work.markedVersion), signal);
    const { sourceArchive, recipe } = JSON.parse(approvedLaunch);
    if (start?.projectArn !== projectArn || start.serviceRoleArn !== approvedTarget.serviceRoleArn ||
        start.disposition === "not_sent" || !isDeepStrictEqual(start.sourceArchive, sourceArchive) ||
        !isDeepStrictEqual(start.recipe, recipe) || !uuid.test(start.sendId ?? "") ||
        start.request?.idempotencyToken !== work.operationId.replaceAll("-", "")) return null;
    return start;
  }

  async function recover(work, start, signal) {
    const found = await receipt(start);
    if (found.status !== "build_found" || (start.buildId !== null && found.id !== start.buildId)) return null;
    if (await queryAccounts(`SELECT CAST(to_jsonb(cloud_accounts.settle_github_production_build_send_v1(
      ${args},${sendArg},CAST(:build AS text))) AS text)`, { ...selection(work, work.markedVersion), send: start.sendId, build: found.id }, signal) !== true) {
      return null;
    }
    return found;
  }

  return {
    recordSource(work, signal) {
      const { artifactOperationId, sourceArchive } = JSON.parse(approvedLaunch);
      return queryAccounts(`SELECT CAST(to_jsonb(cloud_accounts.record_github_production_build_source_v1(
        ${args},CAST(:claim AS jsonb),CAST(:publication AS uuid),CAST(:archive AS jsonb),CAST(:target AS jsonb))) AS text)`,
      { ...selection(work, work.workVersion), claim: approvedClaim, publication: artifactOperationId,
        archive: JSON.stringify(sourceArchive), target: JSON.stringify(approvedTarget) }, signal);
    },
    markWork(work, signal) {
      return queryWork(`SELECT CAST(private.mark_and_record_github_standing_work_start_v1(${args},${claimLaunch}) AS text)`,
        { ...selection(work, work.workVersion), claim: approvedClaim, launch: approvedLaunch }, signal);
    },
    dispatch,
    async reconcile(work, signal) {
      const start = await readStart(work, signal);
      return start ? (await recover(work, start, signal)) ?? unavailable : unavailable;
    },
    async releaseCapacity(work, signal) {
      let start = await readStart(work, signal);
      if (!start) return unavailable;
      if (start.disposition === null && start.buildId === null) {
        const recovered = await recover(work, start, signal);
        if (!recovered) return unavailable;
        const acknowledged = await readStart(work, signal);
        if (acknowledged?.sendId !== start.sendId || acknowledged.buildId !== recovered.id) return unavailable;
        start = acknowledged;
      }
      const found = await terminalReceipt(start);
      if (found.status !== "build_found") return unavailable;
      return await queryAccounts(`SELECT CAST(to_jsonb(cloud_accounts.release_github_production_build_capacity_v1(
        ${args},${sendArg},CAST(:build AS text),CAST(:terminal AS jsonb))) AS text)`, {
        ...selection(work, work.markedVersion), send: start.sendId, build: found.id, terminal: JSON.stringify(found.terminal),
      }, signal) === true ? { status: "capacity_released", buildId: found.id } : unavailable;
    },
  };
}
