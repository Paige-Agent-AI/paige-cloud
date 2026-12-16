import assert from "node:assert/strict";
import { test } from "node:test";
import { createHostingEligibility, createPreviewManagement } from "./deployment-account-authority.mjs";

const actor = "10000000-0000-4000-8000-000000000001";
const sessionRef = "20000000-0000-4000-8000-000000000001";
const organization = "30000000-0000-4000-8000-000000000001";
const other = "30000000-0000-4000-8000-000000000002";
const bindingId = "40000000-0000-4000-8000-000000000001";
const policyId = "50000000-0000-4000-8000-000000000001";
const operationId = "60000000-0000-4000-8000-000000000001";
const unitId = "70000000-0000-4000-8000-000000000001";
const recipient = "80000000-0000-4000-8000-000000000001";
const grantId = "90000000-0000-4000-8000-000000000001";
const receiptId = "a0000000-0000-4000-8000-000000000001";
const production = { organization, project: "project", application: "site", environment: "production" };
const preview = { ...production, environment: "preview" };
const now = Date.parse("2026-12-16T16:00:00.000Z");
const cutoffAt = "2026-12-16T16:01:00.000Z";
const expiresAt = "2026-12-16T17:00:00.000Z";
const validUntil = "2026-12-16T18:00:00.000Z";
const hostingRequest = { actor, sessionRef, scope: production, operationId };
const hostingInputs = {
  ...hostingRequest, state: "authorized", cutoffAt, mayStart: true,
  binding: { id: bindingId, scope: production },
  policy: { id: policyId, bindingId, scope: production, validUntil },
  entitlement: { state: "eligible", service: "cloud.deployment", actor, bindingId, policyId,
    scope: production, planRevision: grantId, validUntil },
  funding: { state: "covered", actor, operationId, bindingId, scope: production,
    reservationId: receiptId, validUntil }
};

test("saved binding and current deployment policy do not establish a hosting plan or funding", async () => {
  const read = createHostingEligibility(async () => ({ ...hostingInputs, entitlement: null }), () => now);
  assert.deepEqual(await read(hostingRequest), { state: "authorized", scope: production, repository: "connected",
    deploymentPolicy: "current", hostingEligibility: "unverified", financialCoverage: "unverified" });
});

test("hosting eligibility and operation funding each need exact, current authoritative evidence", async () => {
  const read = patch => createHostingEligibility(async () => ({ ...hostingInputs, ...patch }), () => now)(hostingRequest);
  assert.equal((await read({})).financialCoverage, "covered");
  assert.equal((await read({ funding: { ...hostingInputs.funding, scope: { ...production, organization: other } } })).financialCoverage, "unverified");
  assert.equal((await read({ funding: { ...hostingInputs.funding, operationId: receiptId } })).financialCoverage, "unverified");
  assert.equal((await read({ funding: { ...hostingInputs.funding, validUntil: new Date(now).toISOString() } })).financialCoverage, "unverified");
  assert.equal((await read({ entitlement: { ...hostingInputs.entitlement, bindingId: other } })).hostingEligibility, "unverified");
  assert.equal((await read({ mayStart: false })).hostingEligibility, "unverified");
  assert.deepEqual(await read({ cutoffAt: new Date(now).toISOString() }), { state: "authority-unavailable" });
  assert.deepEqual(await read({ state: "denied" }), { state: "denied" });
});

test("an authorized empty binding differs from an incomplete or foreign response", async () => {
  const read = binding => createHostingEligibility(async () => ({ ...hostingInputs, binding }), () => now)(hostingRequest);
  assert.equal((await read(null)).repository, "not-connected");
  assert.deepEqual(await read(undefined), { state: "authority-unavailable" });
  assert.deepEqual(await read({ id: bindingId, scope: { ...production, application: "foreign" } }), { state: "authority-unavailable" });
});

const previews = { actor, sessionRef, scope: preview, unitId };
const share = { action: "share", operationId, account: recipient, grantActions: ["metadata", "content"], expiresAt };
const revoke = { action: "revoke", operationId, account: recipient };
const close = { action: "close", operationId };

function previewFixture({ changeAuthority = a => a, changeUnit = u => u, replay, clock = () => now } = {}) {
  const writes = [];
  const manage = createPreviewManagement(async (request, act) => {
    const authority = changeAuthority({ ...request, state: "authorized", cutoffAt, grantId, recipient: {
      account: recipient, scope: preview, unitId, state: "eligible", validUntil, delegableActions: ["metadata", "content"]
    }});
    const unit = changeUnit({ id: unitId, scope: preview, tag: '"unit-version"', expiresAt: validUntil, revokedAt: null,
      grants: [{ account: recipient, kind: "account", scope: preview }] });
    return act({ authority, unit, replay, async commit(decision) {
      writes.push(decision);
      return { ...decision, state: "committed", receiptId };
    }});
  }, clock);
  return { manage, writes };
}

test("share, revoke and close commit exact attributable scoped decisions", async () => {
  for (const intent of [share, revoke, close]) {
    const { manage, writes } = previewFixture();
    assert.deepEqual(await manage({ ...previews, intent }), { state: "committed", receiptId });
    assert.equal(writes.length, 1);
    assert.equal(writes[0].actor, actor);
    assert.equal(writes[0].action, intent.action);
    assert.equal(writes[0].account, intent.account);
    assert.equal(writes[0].operationId, operationId);
    assert.equal(writes[0].unitId, unitId);
    assert.equal(writes[0].unitTag, '"unit-version"');
    assert.equal(writes[0].grantId, grantId);
    assert.equal(writes[0].cutoffAt, cutoffAt);
    assert.equal(Object.hasOwn(writes[0], "sessionRef"), false);
  }
});

test("foreign scope, unit, revoked actor and disallowed recipient rights withhold mutation", async () => {
  const variants = [
    [{ changeUnit: u => ({ ...u, scope: { ...preview, organization: other } }) }, "authority-unavailable"],
    [{ changeUnit: u => ({ ...u, id: other }) }, "authority-unavailable"],
    [{ changeAuthority: a => ({ ...a, action: "close" }) }, "authority-unavailable"],
    [{ changeAuthority: a => ({ ...a, state: "denied" }) }, "denied"],
    [{ changeAuthority: a => ({ ...a, state: "session-denied" }) }, "session-denied"],
    [{ changeAuthority: a => ({ ...a, recipient: { ...a.recipient, account: other } }) }, "denied"],
    [{ changeAuthority: a => ({ ...a, recipient: { ...a.recipient, delegableActions: ["metadata"] } }) }, "denied"],
  ];
  for (const [config, state] of variants) {
    const { manage, writes } = previewFixture(config);
    assert.deepEqual(await manage({ ...previews, intent: share }), { state });
    assert.equal(writes.length, 0);
  }
  const wrongShare = previewFixture({ changeUnit: u => ({ ...u, grants: [{ account: other, scope: preview }] }) });
  assert.deepEqual(await wrongShare.manage({ ...previews, intent: revoke }), { state: "denied" });
  assert.equal(wrongShare.writes.length, 0);
});

test("replay needs current authority and a matching original action without a duplicate write", async () => {
  const replay = { actor, scope: preview, unitId, ...share, grantActions: ["content", "metadata"], receiptId };
  const valid = previewFixture({ replay });
  assert.deepEqual(await valid.manage({ ...previews, intent: share }), { state: "replayed", receiptId });
  assert.equal(valid.writes.length, 0);
  assert.deepEqual(await valid.manage({ ...previews, intent: revoke }), { state: "conflict" });
  assert.equal(valid.writes.length, 0);
  const withdrawn = previewFixture({ replay, changeAuthority: a => ({ ...a, state: "denied" }) });
  assert.deepEqual(await withdrawn.manage({ ...previews, intent: share }), { state: "denied" });
  assert.equal(withdrawn.writes.length, 0);
});

test("the decision checks the authorization cutoff again before commit", async () => {
  let calls = 0;
  const { manage, writes } = previewFixture({ clock: () => calls++ === 0 ? now : Date.parse(cutoffAt) });
  assert.deepEqual(await manage({ ...previews, intent: share }), { state: "authority-unavailable" });
  assert.equal(writes.length, 0);
});

test("share expiry is an exclusive commit boundary, even with later requester and unit authority", async () => {
  const shortShare = { ...share, expiresAt: "2026-12-16T16:00:30.000Z" };
  for (const recipientUntil of [shortShare.expiresAt, validUntil]) {
    const changeAuthority = a => ({ ...a, recipient: { ...a.recipient, validUntil: recipientUntil } });
    let sampled = false;
    const expired = previewFixture({ changeAuthority, clock: () => {
      if (sampled) return Date.parse(shortShare.expiresAt);
      sampled = true;
      return now;
    } });
    assert.deepEqual(await expired.manage({ ...previews, intent: shortShare }), { state: "authority-unavailable" });
    assert.equal(expired.writes.length, 0);

    const current = previewFixture({ changeAuthority, clock: () => Date.parse(shortShare.expiresAt) - 1 });
    assert.deepEqual(await current.manage({ ...previews, intent: shortShare }), { state: "committed", receiptId });
    assert.equal(current.writes.length, 1);
    assert.equal(current.writes[0].cutoffAt, shortShare.expiresAt);
  }
});

test("a prior share receipt can be replayed after the share expires under current requester authority", async () => {
  const shortShare = { ...share, expiresAt: "2026-12-16T16:00:30.000Z" };
  const replay = { actor, scope: preview, unitId, ...shortShare, grantActions: ["content", "metadata"], receiptId };
  const { manage, writes } = previewFixture({ replay, clock: () => Date.parse(shortShare.expiresAt) });
  assert.deepEqual(await manage({ ...previews, intent: shortShare }), { state: "replayed", receiptId });
  assert.equal(writes.length, 0);
});
