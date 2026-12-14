import { createAskPreviewBuildEffectRecords } from "./ask-preview-build-effect-records.mjs";
import { createAskPreviewBuildDispatcher } from "./ask-preview-build-dispatch.mjs";
import { prepareAskPreviewBuildLaunch } from "./ask-preview-build-launch.mjs";
import { createAskPreviewSourcePublisher } from "./ask-preview-source-publication.mjs";

const unavailable = Object.freeze({ status: "unavailable" });
const unknown = Object.freeze({ status: "outcome_unknown" });
const projectArn = "arn:aws:codebuild:us-east-2:915087794461:project/paige-cloud-ask-preview-build-runner";

// The protected host supplies the native Work writer, AWS identities and a
// send transaction. It retains an opened Work fence through provider request
// entry. The source and launch callers share the original Work operation.
export function createAskPreviewManagedBuild({
  queryOne, openSendFence, markWork, readRunner, issueSender, buildStart,
  readApprovedSource, readCurrentRepository, proveAbsentSource, s3, HeadObjectCommand, PutObjectCommand, clock = Date.now,
}) {
  if (![queryOne, openSendFence, markWork, readRunner, issueSender, buildStart].every(port => typeof port === "function")) {
    throw new TypeError("Protected Ask Work launcher ports required");
  }

  return async function run({ actor, claim, work, phase = "launch" }, signal) {
    if (!signal || signal.aborted || !["publish-source", "launch"].includes(phase)) return unavailable;
    let marking = false;
    try {
      const records = createAskPreviewBuildEffectRecords({ queryOne, actor, claim });
      const publish = createAskPreviewSourcePublisher({
        ...records, readApprovedSource, readCurrentRepository, proveAbsentSource, s3, HeadObjectCommand, PutObjectCommand, clock,
      });
      const uploaded = await publish(work, signal);
      if (uploaded.status !== "published" || signal.aborted) return unavailable;
      if (phase === "publish-source") {
        return Object.freeze({ status: "source_published", commit: uploaded.publication.commit,
          versionId: uploaded.publication.sourceArchive.versionId, sha256: uploaded.publication.sourceArchive.sha256 });
      }

      const stage = await readRunner(uploaded.publication, signal);
      if (stage?.projectArn !== projectArn || signal.aborted) return unavailable;
      const publication = Object.freeze({ ...uploaded.publication, projectArn, serviceRoleArn: stage.serviceRoleArn });
      const project = structuredClone(stage.project);
      const launch = prepareAskPreviewBuildLaunch(publication, project);
      if (!launch) return unavailable;

      // Publication is immutable and verified before the original Work mark.
      // Any lost mark stays unknown, with no fresh operation or second attempt.
      marking = true;
      const marker = await markWork(work, launch.markerPayload, signal);
      if (marker?.dispatchMarked !== true || marker.operationId !== work.operationId ||
          marker.workId !== work.workId || marker.attempt !== work.attempt || signal.aborted) return unknown;
      const marked = Object.freeze({ workId: work.workId, operationId: work.operationId,
        attempt: work.attempt, markedVersion: marker.workVersion });
      const issuance = await issueSender(marked, signal);
      if (!issuance?.caller || typeof issuance.getCredentials !== "function" || signal.aborted) return unknown;
      const caller = Object.freeze({ ...issuance.caller });

      const dispatch = createAskPreviewBuildDispatcher({
        async claimSend(selector) {
          const permit = await records.claimSender(selector, launch.markerPayload, caller, signal);
          if (!permit) return null;
          return { status: "claimed", work: selector, publication, project,
            sendId: permit.sendId, leaseUntil: permit.leaseUntil, starting: {
              projectArn, serviceRoleArn: publication.serviceRoleArn,
              sourceArchive: launch.markerPayload.sourceArchive, recipe: launch.markerPayload.recipe,
              caller: permit.caller, sentNotBefore: permit.sentNotBefore, sentNotAfter: permit.sentNotAfter,
              providerCompletionNotAfter: permit.providerCompletionNotAfter,
              request: { ...launch.startBuild, idempotencyToken: permit.idempotencyToken },
            } };
        },
        startBuild(request, context) {
          return openSendFence(async lockedQueryOne => {
            const locked = createAskPreviewBuildEffectRecords({ queryOne: lockedQueryOne, actor, claim });
            const start = buildStart({
              getCredentials: issuance.getCredentials,
              canSend: (fence, sendSignal) => locked.canSend(fence.work, launch.markerPayload, fence.sendId,
                fence.caller, sendSignal),
            });
            return start(request, context);
          }, signal);
        },
        recordAcknowledgement: outcome => records.settleSender(outcome, signal),
        recordNotSent: outcome => records.settleSender(outcome, signal),
        clock,
      });
      return await dispatch(marked);
    } catch {
      return marking ? unknown : unavailable;
    }
  };
}
