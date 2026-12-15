import assert from "node:assert/strict";
import test from "node:test";
import { createPreviewUnits, memoryPreviewUnitRegistry } from "./private-preview-units.mjs";
import { createPreviewTrigger } from "./private-preview-trigger.mjs";

const organization = "00000000-0000-4000-8000-000000000001";
const account = "00000000-0000-4000-8000-000000000002";
const scope = { organization, project: "design", application: "design", environment: "preview" };
const origin = "https://preview.example.test";
const expiresAt = "2026-12-02T00:00:00Z";
const commit = letter => letter.repeat(40);
const repositoryId = "1474828190";
const installationId = "192556814";
const enrollment = { scope, grants: [{ account, actions: ["metadata"], expiresAt }], expiresAt };

function setup({ readEnrollment = async () => enrollment } = {}) {
  const states = new Map();
  const store = {
    async readState(key) { return states.get(JSON.stringify(key)) ?? null; },
    async putArtifact(key, digest) { return digest; },
    async readArtifact() { return null; },
    async compareAndSetState(key, tag, state) {
      const current = states.get(JSON.stringify(key));
      if ((current?.tag ?? undefined) !== (tag ?? undefined)) return false;
      states.set(JSON.stringify(key), { state, tag: (current?.tag ?? 0) + 1 });
      return true;
    },
  };
  const units = createPreviewUnits({ store, registry: memoryPreviewUnitRegistry(), origin,
    clock: () => new Date("2026-12-01T00:00:00Z") });
  return { units, trigger: createPreviewTrigger({ units, readEnrollment }) };
}

const push = overrides => ({ event: "push", action: "updated", repositoryId, installationId,
  ref: "refs/heads/topic", commit: commit("a"), ...overrides });
const pull = overrides => ({ event: "pull_request", action: "opened", repositoryId, installationId,
  pullNumber: "7", commit: commit("b"), ...overrides });

test("branch and pull request events open and update one deterministic unit", async () => {
  const f = setup();
  const first = await f.trigger(push());
  assert.equal(first.status, "opened");
  assert.equal(first.url, `${origin}/preview/${first.unitId}/`);
  assert.deepEqual(await f.trigger(push()), { ...first, status: "opened" });

  const pr = await f.trigger(pull());
  assert.equal(pr.status, "opened");
  assert.notEqual(pr.unitId, first.unitId);
  const updated = await f.trigger(pull({ action: "synchronize", commit: commit("c") }));
  assert.equal(updated.unitId, pr.unitId);
  assert.equal(updated.commit, commit("c"));
  const closed = await f.trigger(pull({ action: "closed", commit: commit("c") }));
  assert.deepEqual(closed, { status: "closed", unitId: pr.unitId });
  assert.equal((await f.units.status(pr.unitId, scope)).revokedAt, "2026-12-01T00:00:00.000Z");
});

test("unauthorized enrollment, malformed events and foreign scope change nothing", async () => {
  const denied = setup({ readEnrollment: async () => null });
  assert.deepEqual(await denied.trigger(push()), { status: "ineligible" });
  assert.deepEqual(await denied.units.list(), []);

  const foreign = setup({ readEnrollment: async () => ({ ...enrollment,
    scope: { ...scope, environment: "production" } }) });
  assert.deepEqual(await foreign.trigger(push()), { status: "ineligible" });
  assert.deepEqual(await foreign.units.list(), []);

  const f = setup();
  for (const invalid of [push({ ref: "refs/tags/v1" }), push({ commit: "0".repeat(40) }),
    push({ repositoryId: "x" }), pull({ pullNumber: "0" }), pull({ action: "labeled" }),
    { event: "workflow_run", repositoryId, installationId }]) {
    assert.deepEqual(await f.trigger(invalid), { status: "ineligible" });
  }
  assert.deepEqual(await f.units.list(), []);
});

test("the same repository and pull request in two customer bindings never share a unit", async () => {
  const f = setup();
  const other = { ...scope, project: "shop" };
  const second = createPreviewTrigger({ units: f.units,
    readEnrollment: async () => ({ ...enrollment, scope: other }) });
  const first = await f.trigger(pull());
  const foreign = await second(pull());
  assert.notEqual(first.unitId, foreign.unitId);
  await f.trigger(pull({ action: "closed" }));
  assert.notEqual((await f.units.status(first.unitId, scope)).revokedAt, null);
  assert.equal((await f.units.status(foreign.unitId, other)).revokedAt, null);
  assert.equal(await f.units.close(foreign.unitId, scope), null);
});
