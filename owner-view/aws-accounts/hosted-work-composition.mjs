import { createHostedWorkHost } from "./hosted-work-host.mjs";
import { createOriginalReplayPorts } from "./hosted-work-original-binding.mjs";

// Deployment composition for the signed hosted Work host (ANT-176/183).
//
// This is the single seam where the qualified edge is bound to the original
// durable ports. It composes:
//   - replayStore/recoverOutcome -> original durable Work RPCs
//   - acquireLease/dispatchWork/openWorkEvents -> injected ORIGINAL ports,
//     which production must bind through the recovered createAskWorkHost
//     adapter and the original paige-ai-chat execution surface.
// The authority monitor (federation module) is the current-authority gate
// used by those original ports; it is injected here, never derived.
//
// Fails closed: no port is synthesized, no in-memory store is ever composed,
// and missing/invalid bindings throw at construction rather than serving a
// partially bound edge.
export function createHostedOriginalWorkHost({
  secret,
  acquireLease,
  dispatchWork,
  openWorkEvents,
  supabaseEndpoint,
  supabaseServiceRoleKey,
  authorityMonitor = null,
  windowSeconds,
  nonceTtlSeconds,
  fetchImpl = fetch,
} = {}) {
  if (!authorityMonitor || typeof authorityMonitor.isCurrent !== "function" ||
      typeof authorityMonitor.signalFor !== "function") {
    throw new TypeError("Expected the current Cloud authority monitor");
  }
  for (const port of [acquireLease, dispatchWork, openWorkEvents]) {
    if (typeof port !== "function") throw new TypeError("Expected all original Work ports");
  }
  const { replayStore, recoverOutcome } = createOriginalReplayPorts({
    endpoint: supabaseEndpoint,
    serviceRoleKey: supabaseServiceRoleKey,
    fetchImpl,
  });
  // Mechanically gate every original port on CURRENT authority: the
  // injected implementations cannot silently ignore the monitor. A denied
  // lease is opaque, a denied dispatch is a non-2xx (no effect is created),
  // and a denied feed is an empty stream.
  const current = context => authorityMonitor.isCurrent(context, undefined);
  const gatedAcquireLease = async (context, signal) => {
    if (!await current(context)) return null;
    return acquireLease(context, signal);
  };
  const gatedDispatchWork = async input => {
    if (!await current(input?.context)) return { status: 503, body: { error: "work_unavailable" } };
    return dispatchWork(input);
  };
  const gatedOpenWorkEvents = async input => {
    if (!await current(input?.context)) return {
      async *[Symbol.asyncIterator]() {},
    };
    return openWorkEvents(input);
  };
  const options = {
    secret,
    acquireLease: gatedAcquireLease,
    dispatchWork: gatedDispatchWork,
    openWorkEvents: gatedOpenWorkEvents,
    replayStore, recoverOutcome,
  };
  if (windowSeconds !== undefined) options.windowSeconds = windowSeconds;
  if (nonceTtlSeconds !== undefined) options.nonceTtlSeconds = nonceTtlSeconds;
  return Object.freeze({
    handle: createHostedWorkHost(options),
    authorityMonitor,
  });
}
