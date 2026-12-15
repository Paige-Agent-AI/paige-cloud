// AppData/Local/Temp/opencode/ask-work-host-original.ts
var scopeFields = [
  "organization",
  "project",
  "application",
  "environment"
];
var bindingFields = [
  ...scopeFields,
  "workId",
  "workVersion",
  "workAttempt",
  "turnId",
  "requestId",
  "contractRevision",
  "servingRelease",
  "model",
  "artifactDigest"
];
var reference = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/;
function sameScope(left, right) {
  return scopeFields.every((field) => left[field] === right?.[field]);
}
function snapshotContext(context) {
  const { organization, project, application, environment } = context.scope;
  return Object.freeze({
    scope: Object.freeze({
      organization,
      project,
      application,
      environment
    }),
    actorId: context.actorId,
    sessionId: context.sessionId
  });
}
function validAttempt(work) {
  return typeof work.workId === "string" && reference.test(work.workId) && Number.isSafeInteger(work.workVersion) && work.workVersion >= 1 && Number.isSafeInteger(work.workAttempt) && work.workAttempt >= 1;
}
function sameRecordedWork(work, observed) {
  return observed !== void 0 && sameWorkIdentity(work, observed) && work.workVersion === observed.workVersion && work.workAttempt === observed.workAttempt;
}
function sameWorkIdentity(work, observed) {
  return sameScope(work.scope, observed.scope) && work.actorId === observed.actorId && work.chatId === observed.chatId && work.workId === observed.workId;
}
function permitsReplay(after, work, cursor) {
  if (after === null) return cursor === null;
  return cursor?.id === after && !!cursor.work && validAttempt(cursor.work) && sameWorkIdentity(work, cursor.work) && cursor.work.workVersion <= work.workVersion && cursor.work.workAttempt <= work.workAttempt;
}
function createAskWorkHost(ports) {
  async function isCurrent(context, signal) {
    return !signal.aborted && await ports.sessionCurrent(context, signal) === true && !signal.aborted;
  }
  return {
    async acquireLease(context, selection, turnSignal) {
      const scoped = snapshotContext(context);
      const binding = Object.freeze(Object.fromEntries(bindingFields.map((field) => [
        field,
        selection[field]
      ])));
      if (!sameScope(scoped.scope, binding) || !validAttempt(binding) || !await isCurrent(scoped, turnSignal)) return null;
      const lease = await ports.readTurnLease(scoped, binding, turnSignal);
      if (!lease || lease.actorId !== scoped.actorId || !bindingFields.every((field) => lease.binding?.[field] === binding[field]) || !(lease.signal instanceof AbortSignal) || !Number.isSafeInteger(lease.expiresAt)) return null;
      const { expiresAt, signal } = lease;
      const current = AbortSignal.any([
        turnSignal,
        signal
      ]);
      if (expiresAt <= Date.now() || !await isCurrent(scoped, current) || expiresAt <= Date.now()) return null;
      return Object.freeze({
        binding,
        expiresAt,
        signal: current
      });
    },
    async openRecordedWork(context, requested, sessionSignal) {
      const scoped = snapshotContext(context);
      const selection = Object.freeze({
        chatId: requested.chatId,
        after: requested.after
      });
      if ([
        selection.chatId,
        selection.after
      ].some((id) => id !== null && (typeof id !== "string" || !reference.test(id))) || !await isCurrent(scoped, sessionSignal)) return null;
      const recorded = await ports.readRecordedWork(scoped, selection, sessionSignal);
      if (!recorded || !(recorded.subscription?.events instanceof ReadableStream)) {
        return null;
      }
      const { cursor, signal, events, work: observed } = recorded.subscription;
      let retained = false;
      try {
        const work = recorded.work;
        if (!work || !sameScope(scoped.scope, work.scope) || work.actorId !== scoped.actorId || typeof work.chatId !== "string" || !reference.test(work.chatId) || selection.chatId !== null && work.chatId !== selection.chatId || !validAttempt(work) || !sameRecordedWork(work, observed) || !permitsReplay(selection.after, work, cursor) || !(signal instanceof AbortSignal)) return null;
        const { workId, workVersion, workAttempt, chatId } = work;
        const current = AbortSignal.any([
          sessionSignal,
          signal
        ]);
        if (!await isCurrent(scoped, current)) return null;
        const guarded = events.pipeThrough(new TransformStream({
          transform(bytes, controller) {
            current.throwIfAborted();
            controller.enqueue(bytes);
          }
        }), {
          signal: current
        });
        retained = true;
        return Object.freeze({
          workId,
          workVersion,
          workAttempt,
          chatId,
          events: guarded
        });
      } finally {
        if (!retained) void events.cancel().catch(() => {
        });
      }
    }
  };
}
export {
  createAskWorkHost
};
