import assert from "node:assert/strict";
import { test } from "node:test";
import { createOriginalAskExecutionPorts } from "./hosted-work-original-execution.mjs";

const base = {
  supabaseEndpoint: "https://project.supabase.co/rest/v1",
  chatEndpoint: "https://project.supabase.co",
  delegatedToken: async () => "jwt",
};

test("execution composition requires revocation signalFor", () => {
  assert.throws(() => createOriginalAskExecutionPorts({
    ...base, authorityMonitor: { isCurrent: async () => true },
  }), TypeError);
  assert.throws(() => createOriginalAskExecutionPorts({ ...base, authorityMonitor: null }), TypeError);
});

test("returned lease carries session revocation signal", async () => {
  const controller = new AbortController();
  const ports = createOriginalAskExecutionPorts({
    ...base,
    authorityMonitor: { isCurrent: async () => true, signalFor: () => controller.signal },
    fetchImpl: async () => ({ ok: true, json: async () => [] }),
  });
  const lease = await ports.acquireLease({
    scope: { organization: "o", project: "p", application: "a", environment: "e" },
    actorId: "actor-1", sessionId: "session-1",
  }, new AbortController().signal);
  assert.ok(lease.signal instanceof AbortSignal);
  assert.equal(lease.signal.aborted, false);
  controller.abort();
  assert.equal(lease.signal.aborted, true);
});
