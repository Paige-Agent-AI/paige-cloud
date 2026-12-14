// The fixed query callbacks are installed by the original Work custodian.
// These two reads never call the original claim or dispatch functions.
const frame = 'event: ready\ndata: {}\n\n';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export function bindHostedAskNativeReads({ readWorkForIntent, readSavedPage }) {
  if (![readWorkForIntent, readSavedPage].every(callback => typeof callback === "function")) {
    throw new TypeError("Expected the original protected owner readers");
  }
  function readOriginalWorkForIntent(session, chatId, intentId, signal) {
    return readWorkForIntent({
      tenant: session.tenantId, actor: session.actorId, thread: chatId, intent: intentId,
    }, signal);
  }

  async function readOriginalRecordedPage(session, selected, work, signal) {
    const page = await readSavedPage({
      tenant: session.tenantId, actor: session.actorId, thread: selected.chatId, intent: selected.intentId,
      ...session.scope, after: selected.after,
    }, signal);
    if (!page || signal.aborted || page.chatId !== selected.chatId || page.intentId !== selected.intentId ||
        page.after !== selected.after || page.work?.workId !== work.workId || page.work?.turnId !== work.turnId ||
        page.work?.requestId !== work.requestId || page.work?.workVersion !== work.workVersion ||
        page.work?.workAttempt !== work.workAttempt || page.work?.status !== work.status) return null;

    let body = frame;
    if (work.status === "claimed") {
      if (page.event !== null || page.provenance !== null || selected.after !== null) return null;
    } else if (work.status === "succeeded") {
      const proof = page.provenance;
      const identity = proof?.servingIdentity;
      if (!identity || identity.workId !== work.workId || identity.workAttempt !== work.workAttempt ||
          identity.turnId !== work.turnId || identity.requestId !== work.requestId ||
          !Number.isSafeInteger(identity.workVersion) || identity.workVersion < 1 || identity.workVersion >= work.workVersion ||
          !Object.keys(session.scope).every(key => identity[key] === session.scope[key]) ||
          typeof proof.cursor !== "string" || !uuid.test(proof.cursor)) return null;
      if (selected.after !== null) {
        if (selected.after !== proof.cursor || page.event !== null) return null;
      } else {
        const event = page.event;
        if (!event || event.id !== proof.cursor || event.event !== "FINAL" ||
            event.data?.turn_id !== proof.cursor || event.data?.thread_id !== selected.chatId ||
            event.data?.interactive_intent_id !== selected.intentId || event.data?.role !== "assistant" ||
            typeof event.data?.content !== "string") return null;
        body += "id: " + event.id + "\nevent: FINAL\ndata: " + JSON.stringify(event.data) + "\n\n";
      }
    } else {
      return null;
    }
    return { chatId: selected.chatId, intentId: selected.intentId, after: selected.after, work,
      response: new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8" } }) };
  }

  return Object.freeze({ readOriginalWorkForIntent, readOriginalRecordedPage });
}

