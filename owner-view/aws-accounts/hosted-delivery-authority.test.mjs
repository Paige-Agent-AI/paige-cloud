import assert from "node:assert/strict";
import { test } from "node:test";
import { createHostedDeliveryAuthority, parseHostedDeliveryAuthorities } from "./hosted-delivery-authority.mjs";

const scopeA = { organization: "10000000-0000-4000-8000-000000000001", project: "ask-paige", application: "ask-paige", environment: "preview" };
const scopeB = { organization: "20000000-0000-4000-8000-000000000002", project: "storefront", application: "web", environment: "qa" };
const future = "2099-01-01T00:00:00.000Z";

const grants = [
  { scope: scopeA, account: "ci-a", kind: "ci", actions: ["deploy", "status"], repositoryId: "9001", ref: "refs/heads/main", authorityRef: "authority-a", expiresAt: future },
  { scope: scopeA, account: "admin-a", kind: "account", actions: ["status", "rollback"], authorityRef: "authority-a-admin", expiresAt: future },
  { scope: scopeB, account: "ci-b", kind: "ci", actions: ["deploy"], repositoryId: "9002", ref: "refs/heads/releases", authorityRef: "authority-b", expiresAt: future },
  { scope: scopeB, account: "expired-b", kind: "account", actions: ["rollback"], authorityRef: "authority-b-expired", expiresAt: "2000-01-01T00:00:00.000Z" },
];

test("scoped grants authorize only their principal, scope and actions", async () => {
  const authorize = createHostedDeliveryAuthority({ authorities: grants });
  const ci = await authorize({ scope: scopeA, credential: "ci-a", action: "deploy" });
  assert.equal(ci.kind, "ci");
  assert.equal(ci.repositoryId, "9001");
  assert.equal(ci.releaseClass, "private-preview");
  assert.equal(await authorize({ scope: scopeB, credential: "ci-a", action: "deploy" }), null);
  assert.equal(await authorize({ scope: scopeA, credential: "ci-a", action: "rollback" }), null);
  assert.equal(await authorize({ scope: scopeA, credential: "admin-a", action: "deploy" }), null);
  assert.equal((await authorize({ scope: scopeA, credential: "admin-a", action: "rollback" })).kind, "account");
  assert.equal(await authorize({ scope: scopeB, credential: "expired-b", action: "rollback" }), null);
  assert.equal(await authorize({ scope: scopeA, credential: "unknown", action: "status" }), null);
});

test("authority configuration rejects ambiguity and unpinned CI grants", () => {
  assert.throws(() => parseHostedDeliveryAuthorities([...grants, grants[0]]), TypeError);
  assert.throws(() => parseHostedDeliveryAuthorities([
    { ...grants[0], repositoryId: undefined, ref: undefined },
  ]), TypeError);
  assert.throws(() => parseHostedDeliveryAuthorities([
    { ...grants[1], repositoryId: "9001", ref: "refs/heads/main" },
  ]), TypeError);
  assert.throws(() => parseHostedDeliveryAuthorities([
    { ...grants[0], actions: ["destroy"] },
  ]), TypeError);
});
