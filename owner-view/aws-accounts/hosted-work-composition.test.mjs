import assert from "node:assert/strict";
import { test } from "node:test";
import { createHostedOriginalWorkHost } from "./hosted-work-composition.mjs";

const endpoint = "https://example.supabase.co/rest/v1";
const key = "service-role-key";
const secret = "0123456789abcdef0123456789abcdef-test-secret";
const monitor = { isCurrent: async () => true, signalFor: () => new AbortController().signal };
const acquireLease = async () => null;
const dispatchWork = async () => ({ status: 202, body: {} });
const openWorkEvents = async () => [];

test("composition fails closed without the authority monitor or original ports", () => {
  const base = { secret, supabaseEndpoint: endpoint, supabaseServiceRoleKey: key, acquireLease, dispatchWork, openWorkEvents };
  assert.throws(() => createHostedOriginalWorkHost({ ...base, authorityMonitor: null }), TypeError);
  assert.throws(() => createHostedOriginalWorkHost({ ...base, authorityMonitor: { isCurrent: async () => true } }), TypeError);
  assert.throws(() => createHostedOriginalWorkHost({ ...base, authorityMonitor: monitor, dispatchWork: null }), TypeError);
  assert.throws(() => createHostedOriginalWorkHost({ ...base, authorityMonitor: monitor, supabaseEndpoint: "http://x/rest/v1" }), TypeError);
});

test("composition binds the durable RPC store and rejects unknown routes", async () => {
  const composed = createHostedOriginalWorkHost({
    secret, supabaseEndpoint: endpoint, supabaseServiceRoleKey: key,
    authorityMonitor: monitor, acquireLease, dispatchWork, openWorkEvents,
  });
  assert.equal(typeof composed.handle, "function");
  assert.equal(composed.authorityMonitor, monitor);
  const response = await composed.handle(new Request("https://host.test/other", { method: "POST" }));
  assert.equal(response.status, 404);
});
