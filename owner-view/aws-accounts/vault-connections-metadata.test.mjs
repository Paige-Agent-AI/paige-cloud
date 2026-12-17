import assert from "node:assert/strict";
import test from "node:test";
import { createVaultConnectionsMetadataReader } from "./vault-connections-metadata.mjs";

const id = n => `aaaaaaaa-bbbb-cccc-dddd-${String(n).padStart(12, "0")}`;
const scope = { organization: id(1), project: "studio", application: "site", environment: "production" };
const request = { kind: "customer", actor: id(2), sessionRef: id(3), scope };
const billingAccountId = id(4);
const time = Date.parse("2026-12-16T20:00:00.000Z");
const observedAt = "2026-12-16T19:59:00.000Z";
const validUntil = "2026-12-16T20:05:00.000Z";
const operation = "vault.connections.metadata.read";
const reference = { reference: id(5), generation: 3 };
const connection = { ...reference, generation: "3", enabled: true, status: "connected", credentialExpiresAt: validUntil };
const evidence = { id: id(6), observedAt };
const capacity = { meter: "security.additionalSecrets", timing: "capacity", unit: "count", limit: 5, used: 2, held: 1, remaining: 2 };
const capacityCutoff = "2026-12-16T20:01:00.000Z";
const period = { id: "test-december", startsAt: "2026-12-01T00:00:00.000Z",
  endsAt: "2027-01-01T00:00:00.000Z", verifiedUntil: capacityCutoff };
const catalogRevision = "2026-12-16.3";
const commercialAccount = { schema: "paige.cloud.commercial-account.v1", state: "authorized", billingAccountId,
  scope, catalogRevision, period, balances: [capacity] };
const capacityAuthority = { ...request, state: "authorized", billingAccountId, catalogRevision, periodId: period.id,
  readReceiptId: evidence.id, accountValidUntil: validUntil, entitlementsValidUntil: validUntil };

function current(changes) {
  return { ...request, operation, state: "authorized", validUntil, bindingValidUntil: validUntil, billingAccountId,
    receipt: evidence, references: [reference], connections: [connection], commercialAccount, capacityAuthority, ...changes };
}

const read = (changes, input = request, clock = () => time) =>
  createVaultConnectionsMetadataReader(async () => current(changes), clock)(input);

test("exact original scope yields safe reference, recorded expiry, capacity and read evidence", async () => {
  const seen = [];
  const handle = createVaultConnectionsMetadataReader(async value => {
    seen.push(value);
    return current({
      connections: [{ ...connection, endpoint: "private", secret: "synthetic", nativeTenantId: id(30) }],
      receipt: { ...evidence, internalContext: "private" },
    });
  }, () => time);
  const value = await handle({ ...request, nativeTenantId: id(30), billingAccountId: id(31) });
  assert.deepEqual(seen, [{ ...request, operation }]);
  assert.deepEqual(value, {
    schema: "paige.cloud.vault-connections.metadata.v1", state: "authorized", scope, validUntil,
    connections: [{ reference: reference.reference, state: "connected", availability: "unverified",
      credentialExpiration: { state: "recorded", expiresAt: validUntil } }],
    managedSecretCapacity: { state: "observed", allowance: "additional", limit: 5, used: 2, held: 1, remaining: 2,
      validUntil: capacityCutoff },
    evidence: { readReceiptId: evidence.id, observedAt },
  });
});

test("delegated Agent disclosure requires its own admitted subject and exact binding", async () => {
  const agent = { ...request, kind: "agent", actor: id(7), sessionRef: id(8) };
  assert.equal((await read({}, agent)).state, "unavailable");
  assert.equal((await read(agent, agent)).state, "authorized");
  assert.equal((await read({ ...agent, state: "revoked" }, agent)).state, "revoked");
});

test("invalid requests do not reach the protected source", async () => {
  let calls = 0;
  const handle = createVaultConnectionsMetadataReader(async () => { calls++; });
  for (const value of [{ ...request, sessionRef: "bad" }, { ...request, kind: "worker" },
    { ...request, scope: { ...scope, project: "studio\n" } }]) {
    assert.equal((await handle(value)).state, "denied");
  }
  assert.equal(calls, 0);
});

test("foreign organization, project, application, environment or receipt cannot disclose rows", async () => {
  for (const other of [{ organization: id(9) }, { project: "other" }, { application: "other" }, { environment: "development" }]) {
    assert.equal((await read({ scope: { ...scope, ...other } })).state, "unavailable");
  }
  for (const receipt of [null, { ...evidence, id: "unknown" }, { ...evidence, observedAt: validUntil }]) {
    assert.equal((await read({ receipt })).state, "unavailable");
  }
});

test("original denial, withdrawal and expired decisions disclose neither evidence nor capacity", async () => {
  for (const state of ["denied", "revoked", "expired"]) {
    assert.deepEqual(await read({ state }), { schema: "paige.cloud.vault-connections.metadata.v1", state });
  }
  const atCutoff = "2026-12-16T20:00:00.000Z";
  assert.equal((await read({ bindingValidUntil: atCutoff })).state, "expired");
  assert.equal((await read({ validUntil: "2026-02-30T20:05:00.000Z" })).state, "unavailable");
  let checks = 0;
  const crossing = await read({}, request, () => checks++ ? Date.parse(validUntil) : time);
  assert.equal(crossing.state, "expired");
});

test("unknown and mismatched generations, foreign references and partial rows are withheld", async () => {
  for (const changes of [
    { connections: [{ ...connection, generation: 2 }] },
    { connections: [{ ...connection, generation: "03" }] },
    { connections: [{ ...connection, reference: id(10) }] },
    { connections: [] },
    { connections: [connection, connection], references: [reference, reference] },
    { connections: [{ ...connection, credentialExpiresAt: "2026-02-30T20:05:00.000Z" }] },
  ]) {
    assert.deepEqual(await read(changes), { schema: "paige.cloud.vault-connections.metadata.v1", state: "unavailable" });
  }
  assert.deepEqual((await read({ references: [], connections: [] })).connections, []);
  const originalBigint = "9007199254740993";
  assert.equal((await read({
    references: [{ ...reference, generation: originalBigint }],
    connections: [{ ...connection, generation: originalBigint }],
  })).state, "authorized");
});

test("expired, disabled, error and unknown expiry remain distinct", async () => {
  const cases = [
    [{ credentialExpiresAt: "2026-12-16T20:00:00.000Z" }, "expired", "unavailable", "expired"],
    [{ enabled: false, credentialExpiresAt: null }, "disabled", "unavailable", "unverified"],
    [{ status: "error" }, "error", "unavailable", "recorded"],
    [{ status: "arbitrary internal message", credentialExpiresAt: null }, "unverified", "unverified", "unverified"],
  ];
  for (const [fields, state, availability, expiration] of cases) {
    const { connections: [value] } = await read({ connections: [{ ...connection, ...fields }] });
    assert.deepEqual([value.state, value.availability, value.credentialExpiration.state], [state, availability, expiration]);
  }
});

test("capacity stays unknown for Free or unqualified commercial evidence without disabling authorized metadata", async () => {
  for (const snapshot of [
    null,
    { ...commercialAccount, billingAccountId: id(11) },
    { ...commercialAccount, balances: [] },
    { ...commercialAccount, scope: { ...scope, environment: "development" } },
    { ...commercialAccount, balances: [{ ...capacity, remaining: 5 }] },
    { ...commercialAccount, balances: [capacity, capacity] },
  ]) {
    const value = await read({ commercialAccount: snapshot });
    assert.equal(value.state, "authorized");
    assert.deepEqual(value.managedSecretCapacity, { state: "unavailable" });
    assert.equal(value.connections.length, 1);
  }
});

test("capacity requires a current Accounts period and uses the earliest disclosure cutoff", async () => {
  for (const invalid of [
    null,
    { ...period, id: null },
    { ...period, startsAt: "2026-12-16T20:00:01.000Z" },
    { ...period, verifiedUntil: "2026-12-16T20:00:00.000Z" },
    { ...period, verifiedUntil: "2027-01-01T00:00:00.001Z" },
  ]) {
    const value = await read({ commercialAccount: { ...commercialAccount, period: invalid } });
    assert.equal(value.state, "authorized");
    assert.ok(value.connections.length > 0);
    assert.deepEqual(value.managedSecretCapacity, { state: "unavailable" });
  }
  let checks = 0;
  const crossed = await read({}, request, () => checks++ ? Date.parse(capacityCutoff) : time);
  assert.equal(crossed.state, "authorized");
  assert.deepEqual(crossed.managedSecretCapacity, { state: "unavailable" });

  const bindingEnds = "2026-12-16T20:00:30.000Z";
  const earlierBinding = await read({ bindingValidUntil: bindingEnds });
  assert.equal(earlierBinding.managedSecretCapacity.validUntil, bindingEnds);
});

test("a shorter original account or entitlement grant withholds capacity at disclosure while metadata remains authorized", async () => {
  const expiresAt = "2026-12-16T20:00:30.000Z";
  for (const key of ["accountValidUntil", "entitlementsValidUntil"]) {
    const changes = { capacityAuthority: { ...capacityAuthority, [key]: expiresAt } };
    const currentView = await read(changes, request, () => Date.parse(expiresAt) - 1);
    assert.equal(currentView.managedSecretCapacity.validUntil, expiresAt);
    let calls = 0;
    const atDisclosure = await read(changes, request, () => calls++ ? Date.parse(expiresAt) : time);
    assert.equal(atDisclosure.state, "authorized");
    assert.equal(atDisclosure.connections.length, 1);
    assert.deepEqual(atDisclosure.managedSecretCapacity, { state: "unavailable" });
  }
});

test("capacity must carry authority from this subject, scope, billing period and read receipt", async () => {
  const changes = [
    null,
    { state: "revoked" },
    { actor: id(11) },
    { sessionRef: id(12) },
    { scope: { ...scope, environment: "staging" } },
    { billingAccountId: id(13) },
    { readReceiptId: id(14) },
    { periodId: "different-period" },
    { catalogRevision: "other-catalog" },
    { accountValidUntil: "2026-02-30T20:05:00.000Z" },
    { entitlementsValidUntil: null },
  ];
  for (const change of changes) {
    const value = await read({ capacityAuthority: change && { ...capacityAuthority, ...change } });
    assert.equal(value.state, "authorized");
    assert.deepEqual(value.managedSecretCapacity, { state: "unavailable" });
  }
});

test("metadata and capacity each honor the final response cutoff", async () => {
  const clockAtReturn = cutoff => {
    const times = [time, time, Date.parse(cutoff)];
    return () => times.shift();
  };
  assert.deepEqual(await read({}, request, clockAtReturn(validUntil)), {
    schema: "paige.cloud.vault-connections.metadata.v1", state: "expired",
  });
  const result = await read({}, request, clockAtReturn(capacityCutoff));
  assert.equal(result.state, "authorized");
  assert.equal(result.connections.length, 1);
  assert.deepEqual(result.managedSecretCapacity, { state: "unavailable" });
});

test("credential state uses the same final response time as metadata authority", async () => {
  const expiresAt = "2026-12-16T20:00:30.000Z";
  const finalizeAt = Date.parse(expiresAt);
  const times = [time, time, finalizeAt];
  const { state, connections, managedSecretCapacity } = await read({
    connections: [{ ...connection, credentialExpiresAt: expiresAt }],
  }, request, () => times.shift());
  assert.equal(state, "authorized");
  assert.deepEqual(connections, [{ reference: reference.reference, state: "expired", availability: "unavailable",
    credentialExpiration: { state: "expired", expiresAt } }]);
  assert.equal(managedSecretCapacity.state, "observed");
});

test("a source error returns only unavailable and never retries the read", async () => {
  let calls = 0;
  const handle = createVaultConnectionsMetadataReader(async () => {
    calls++;
    throw new Error("internal provider details");
  }, () => time);
  assert.deepEqual(await handle(request), { schema: "paige.cloud.vault-connections.metadata.v1", state: "unavailable" });
  assert.equal(calls, 1);
});
