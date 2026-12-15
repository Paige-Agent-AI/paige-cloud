import assert from "node:assert/strict";
import test from "node:test";
import { createPreviewUnits, previewUnitId } from "./private-preview-units.mjs";

const organization = "00000000-0000-4000-8000-000000000001";
const publisher = "00000000-0000-4000-8000-000000000002";
const reviewer = "00000000-0000-4000-8000-000000000003";
const scope = { organization, project: "design", application: "design", environment: "preview" };
const commit = letter => letter.repeat(40);
const expiresAt = "2026-12-02T00:00:00Z";

function setup() {
  const states = new Map();
  const blobs = new Map();
  let now = new Date("2026-12-01T00:00:00Z");
  const store = {
    async readState(key) {
      const value = states.get(JSON.stringify(key));
      return value ? { state: value.state, tag: value.tag } : null;
    },
    async putArtifact(key, digest, content) { blobs.set(digest, content); return digest; },
    async readArtifact(key, digest) { return blobs.get(digest); },
    async compareAndSetState(key, tag, state) {
      const name = JSON.stringify(key);
      const current = states.get(name);
      if ((current?.tag ?? undefined) !== (tag ?? undefined)) return false;
      states.set(name, { state, tag: (current?.tag ?? 0) + 1 });
      return true;
    },
  };
  const units = createPreviewUnits({ store, clock: () => now });
  const applications = async () => [{ id: "design", environments: ["preview"],
    privatePreview: { blueprint: "hosted-private-preview-v1", environment: "preview" } }];
  const grant = (account, actions = ["metadata"]) => ({ account, actions, expiresAt });
  return { units, grant, applications, states, advance: date => { now = new Date(date); } };
}

test("pull request and branch units are isolated and stable across commits", async () => {
  const f = setup();
  const first = await f.units.open({ scope, repositoryId: "1474828190", pullNumber: 7, commit: commit("a"),
    grants: [f.grant(publisher)] });
  const second = await f.units.open({ scope, repositoryId: "1474828190", pullNumber: 8, commit: commit("b"),
    grants: [f.grant(reviewer)] });
  const branch = await f.units.open({ scope, repositoryId: "1474828190", ref: "refs/heads/topic", commit: commit("c"),
    grants: [f.grant(publisher)] });
  assert.equal(new Set([first.id, second.id, branch.id]).size, 3);
  assert.equal(first.id, previewUnitId({ organization, project: "design", application: "design", repositoryId: "1474828190", pullNumber: 7 }));
  const updated = await f.units.open({ scope, repositoryId: "1474828190", pullNumber: 7, commit: commit("d"),
    grants: [f.grant(publisher)] });
  assert.equal(updated.id, first.id);
  assert.equal(updated.commit, commit("d"));

  assert.equal((await f.units.execute(first.id, { actor: publisher, scope, kind: "account", action: "metadata",
    registeredApplications: f.applications }))?.status, 200);
  assert.ok(((r) => r === null || r.status === 404)(await f.units.execute(second.id, { actor: publisher, scope, kind: "account", action: "metadata",
    registeredApplications: f.applications })));
  assert.ok(((r) => r === null || r.status === 404)(await f.units.execute(first.id, { actor: reviewer, scope, kind: "account", action: "metadata",
    registeredApplications: f.applications })));
  assert.equal((await f.units.status(first.id, scope)).serving, null);
});

test("sharing and revocation change only the named unit and account", async () => {
  const f = setup();
  const unit = await f.units.open({ scope, repositoryId: "1474828190", pullNumber: 9, commit: commit("a"),
    grants: [f.grant(publisher)] });
  assert.ok(((r) => r === null || r.status === 404)(await f.units.execute(unit.id, { actor: reviewer, scope, kind: "account", action: "metadata",
    registeredApplications: f.applications })));
  const shared = await f.units.share(unit.id, f.grant(reviewer), scope);
  assert.deepEqual(shared.grants.map(grant => grant.account), [publisher, reviewer].sort());
  assert.equal((await f.units.execute(unit.id, { actor: reviewer, scope, kind: "account", action: "metadata",
    registeredApplications: f.applications }))?.status, 200);
  const revoked = await f.units.revoke(unit.id, reviewer, scope);
  assert.deepEqual(revoked.grants.map(grant => grant.account), [publisher]);
  assert.ok(((r) => r === null || r.status === 404)(await f.units.execute(unit.id, { actor: reviewer, scope, kind: "account", action: "metadata",
    registeredApplications: f.applications })));
  assert.equal(await f.units.share(unit.id, { ...f.grant(reviewer), expiresAt: "2027-01-01T00:00:00Z" }, scope), null);
});

test("closing and expiry remove service and history deterministically", async () => {
  const f = setup();
  const open = await f.units.open({ scope, repositoryId: "1474828190", pullNumber: 10, commit: commit("a"),
    grants: [f.grant(publisher)], expiresAt: "2026-12-01T06:00:00Z" });
  const closed = await f.units.open({ scope, repositoryId: "1474828190", pullNumber: 11, commit: commit("b"),
    grants: [f.grant(publisher)], expiresAt: "2026-12-01T06:00:00Z" });
  assert.equal((await f.units.close(closed.id, scope)).revokedAt, "2026-12-01T00:00:00.000Z");
  assert.ok(((r) => r === null || r.status === 404)(await f.units.execute(closed.id, { actor: publisher, scope, kind: "account", action: "metadata",
    registeredApplications: f.applications })));
  assert.deepEqual((await f.units.list()).map(unit => unit.id), [open.id, closed.id].sort());
  assert.deepEqual(await f.units.cleanup(), []);
  f.advance("2026-12-01T06:00:00Z");
  assert.deepEqual(await f.units.cleanup(), [closed.id, open.id].sort());
  assert.deepEqual(await f.units.list(), []);
});

test("two customers on the same repository complete isolated preview journeys", async () => {
  const f = setup();
  const second = { ...scope, project: "shop" };
  const other = "00000000-0000-4000-8000-000000000004";
  const first = await f.units.open({ scope, repositoryId: "1474828190", pullNumber: 7, commit: commit("a"),
    grants: [f.grant(publisher)], expiresAt: "2026-12-01T05:00:00Z" });
  const foreign = await f.units.open({ scope: second, repositoryId: "1474828190", pullNumber: 7, commit: commit("b"),
    grants: [f.grant(other)], expiresAt: "2026-12-01T05:00:00Z" });
  assert.notEqual(first.id, foreign.id);
  assert.equal((await f.units.open({ scope, repositoryId: "1474828190", pullNumber: 7, commit: commit("c"),
    grants: [f.grant(publisher)], expiresAt: "2026-12-01T05:00:00Z" })).commit, commit("c"));
  const shared = await f.units.share(first.id, { ...f.grant(reviewer), expiresAt: "2026-12-01T04:00:00Z" }, scope);
  assert.deepEqual(shared.grants.map(grant => grant.account), [publisher, reviewer].sort());
  const read = { actor: reviewer, scope, kind: "account", action: "metadata", registeredApplications: f.applications };
  assert.equal((await f.units.execute(first.id, read))?.status, 200);
  assert.equal(await f.units.execute(first.id, { ...read, scope: second }), null);
  await f.units.revoke(first.id, reviewer, scope);
  assert.notEqual((await f.units.execute(first.id, read))?.status, 200);
  await f.units.close(first.id, scope);
  assert.equal((await f.units.status(foreign.id, second)).revokedAt, null);
  f.advance("2026-12-01T05:00:00Z");
  assert.ok((await f.units.cleanup()).includes(foreign.id));
  assert.deepEqual(await f.units.list(), []);
});
