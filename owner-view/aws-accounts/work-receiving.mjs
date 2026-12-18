// Cloud-side receiving adapter for one Work operation.
//
// It composes the versioned envelope and reply ledger with a native Work port
// (the reconstructed conformance model locally, the managed same-primary port
// in production once separately authorized). A lost acknowledgment is
// reconciled by re-reading the same operation, never by starting a new one.
// This adapter is implemented source; the managed production transaction it
// would call is not available here.

import { acceptWorkReadback, createWorkReplyLedger, createWorkRequest } from "./work-contract.mjs";

export function createWorkReceiving({ native, store, clock = () => new Date() }) {
  if (typeof native?.start !== "function" || typeof native?.settle !== "function") {
    throw new TypeError("A native Work port with start and settle is required");
  }
  if (store !== undefined && (typeof store?.read !== "function" || typeof store?.write !== "function")) {
    throw new TypeError("A durable operation store must provide read and conditional write");
  }
  const ledger = createWorkReplyLedger();
  const inflight = new Map();

  async function reconcile(key, cutoff, operationId) {
    try {
      return await native.start({ key, cutoff, intent: { action: "start", operationId } });
    } catch {
      // The effect may have committed before its reply was lost. Re-read the
      // exact same operation once; a replay returns the durable receipt.
      try {
        return await native.start({ key, cutoff, intent: { action: "start", operationId } });
      } catch {
        return null;
      }
    }
  }

  async function run({ key, cutoff, request }) {
    const operationId = request.operationId;
    const reply = await reconcile(key, cutoff, operationId);
    if (reply === null) return Object.freeze({ status: "unknown", operationId });
    if (reply.status === "withheld") return Object.freeze({ status: "withheld" });
    if (reply.status === "conflict") return Object.freeze({ status: "conflict" });

    // The carrier acknowledgment is allowed only against the staged mark.
    const settled = native.settle({ key, mark: reply.receipt?.mark, operationId });
    if (settled?.status !== "acknowledged") return Object.freeze({ status: "unknown", operationId });
    const readback = acceptWorkReadback(request, { version: request.version, operationId,
      workId: key?.workId, workVersion: reply.receipt?.workVersion, attempt: key?.attempt, status: "found" });
    if (!readback) return Object.freeze({ status: "unknown", operationId });
    const recorded = ledger.record(request, readback);
    return recorded
      ? Object.freeze({ status: reply.status === "replayed" ? "replayed" : "completed", readback: recorded })
      : Object.freeze({ status: "conflict" });
  }

  return Object.freeze({
    async receive({ key, cutoff, operationId, validUntil }) {
      const request = createWorkRequest({ organization: key?.organization, project: key?.project,
        application: key?.application, environment: key?.environment, operationId,
        attempt: key?.attempt, action: "read", validUntil }, clock);
      if (!request) return Object.freeze({ status: "denied" });
      // A durable operation identity survives a process restart.
      const saved = store ? await store.read(operationId) : null;
      if (saved) return Object.freeze({ status: "replayed", readback: saved });
      const prior = ledger.read(operationId);
      let result;
      if (prior.status !== "unknown") {
        result = Object.freeze({ status: "replayed", readback: prior });
      } else {
        // Concurrent duplicates join one operation; the mark and settlement stay single.
        if (!inflight.has(operationId)) {
          inflight.set(operationId, run({ key, cutoff, request })
            .finally(() => inflight.delete(operationId)));
        }
        result = await inflight.get(operationId);
      }
      if (store && result.readback) {
        const stored = await store.write(operationId, result.readback);
        if (!stored) return Object.freeze({ status: "unknown", operationId });
      }
      return result;
    }
  });
}
