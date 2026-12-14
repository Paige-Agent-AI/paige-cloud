import { isDeepStrictEqual } from "node:util";
import { prepareAskPreviewBuildLaunch } from "./ask-preview-build-launch.mjs";
import { codeBuildStartNotSent } from "./ask-preview-codebuild-start.mjs";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const unknown = Object.freeze({ status: "outcome_unknown" });
const matches = (pattern, value) => typeof value === "string" && pattern.test(value);

// claimSend atomically consumes the single sender on the committed Work start
// record under current lease, Trust, slot and budget authority. Its caller is
// the actual pinned AWS session used by startBuild. The provider port must
// disable SDK retries and enforce its send cutoff. recordAcknowledgement
// attaches identity to this same attempt, before independent build readback.
// recordNotSent settles proven pre-transport refusal through the same record.
export function createAskPreviewBuildDispatcher({
  claimSend, startBuild, recordAcknowledgement, recordNotSent, clock = Date.now,
}) {
  if (![claimSend, startBuild, recordAcknowledgement, recordNotSent, clock]
    .every(port => typeof port === "function")) {
    throw new TypeError("Qualified Work sender and CodeBuild ports are required");
  }

  return async function dispatch(selector) {
    try {
      const { operationId, workId, markedVersion, attempt } = selector ?? {};
      if (!matches(uuid, operationId) || !matches(uuid, workId) ||
          !matches(/^[1-9][0-9]*$/, markedVersion) || !Number.isSafeInteger(attempt) || attempt < 1) return unknown;
      const work = Object.freeze({ operationId, workId, markedVersion, attempt });
      const grant = structuredClone(await claimSend(work));
      if (grant?.status !== "claimed" || !isDeepStrictEqual(grant.work, work)) return unknown;
      const { publication, project, starting, sendId, leaseUntil } = grant;
      if (!matches(uuid, sendId)) return unknown;
      const settleNotSent = async () => await recordNotSent(Object.freeze({ work, sendId })) === true
        ? Object.freeze({ status: "not_sent" }) : unknown;
      const leaseEnd = typeof leaseUntil === "string" ? Date.parse(leaseUntil) : NaN;
      const launch = prepareAskPreviewBuildLaunch(publication, project);
      const token = starting?.request?.idempotencyToken;
      const caller = starting?.caller;
      const { sentNotBefore, sentNotAfter, providerCompletionNotAfter } = starting ?? {};
      if (!launch || !matches(/^[A-Za-z0-9_-]{1,64}$/, token) ||
          !matches(/^arn:aws:sts::915087794461:assumed-role\/[^\s]+$/, caller?.arn) ||
          typeof caller.principalId !== "string" || !caller.principalId ||
          !matches(/^[a-f0-9]{64}$/, caller.accessKeyIdSha256) ||
          !Number.isSafeInteger(sentNotBefore) || !Number.isSafeInteger(sentNotAfter) ||
          !Number.isSafeInteger(providerCompletionNotAfter) || sentNotBefore <= 0 || sentNotAfter <= sentNotBefore ||
          !Number.isFinite(leaseEnd) || sentNotAfter > leaseEnd ||
          providerCompletionNotAfter < sentNotAfter || starting.projectArn !== project.arn ||
          starting.serviceRoleArn !== project.serviceRole ||
          !isDeepStrictEqual(starting.sourceArchive, launch.markerPayload.sourceArchive) ||
          !isDeepStrictEqual(starting.recipe, launch.markerPayload.recipe) ||
          !isDeepStrictEqual(starting.request, { ...launch.startBuild, idempotencyToken: token })) return await settleNotSent();

      const now = clock();
      if (!(now >= sentNotBefore && now < sentNotAfter)) return await settleNotSent();
      const request = Object.freeze({ ...launch.startBuild, idempotencyToken: token });
      const response = await startBuild(request, Object.freeze({ work, sendId, caller: Object.freeze(caller), sentNotAfter }));
      if (response === codeBuildStartNotSent) return await settleNotSent();
      const { id, arn } = response?.build ?? {};
      const prefix = `${request.projectName}:`;
      if (typeof id !== "string" || !id.startsWith(prefix) || !matches(uuid, id.slice(prefix.length)) ||
          arn !== `arn:aws:codebuild:us-east-2:915087794461:build/${id}`) return unknown;

      const acknowledged = Object.freeze({ work, sendId, id, arn });
      if (await recordAcknowledgement(acknowledged) !== true) return unknown;
      return Object.freeze({ status: "provider_acknowledged", id, arn });
    } catch {
      return unknown;
    }
  };
}
