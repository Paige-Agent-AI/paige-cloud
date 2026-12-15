import { createHash } from "node:crypto";
import { createPrivatePreviewRelease } from "./private-preview-release.mjs";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const positiveId = /^[1-9][0-9]{0,15}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const refPattern = /^refs\/heads\/[A-Za-z0-9][A-Za-z0-9_/-]{0,119}$/;
const maxUnitLifetimeMs = 14 * 24 * 60 * 60 * 1000;

// The unit is stable across commits of one pull request or branch so an update
// replaces the preview instead of creating a second deployment.
export function previewUnitId({ repositoryId, pullNumber, ref }) {
  if (!positiveId.test(String(repositoryId ?? "")) ||
      (pullNumber === undefined ? !refPattern.test(ref ?? "") : !positiveId.test(String(pullNumber ?? "")))) {
    throw new Error("Preview unit requires one repository and pull request or branch");
  }
  const name = pullNumber === undefined ? `branch:${ref}` : `pull:${pullNumber}`;
  const bytes = createHash("sha256").update(`paige.cloud.private-preview.unit.v1:${repositoryId}:${name}`).digest();
  const hex = bytes.subarray(0, 16);
  hex[6] = (hex[6] & 0x0f) | 0x50;
  hex[8] = (hex[8] & 0x3f) | 0x80;
  const value = hex.toString("hex");
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

// Each unit keeps the original release engine and its exact state machine, but
// gets an isolated storage namespace and its own grant set. No second engine.
function unitStorage(store, unitId) {
  const scoped = scope => ({ ...scope, environment: `${scope.environment}/${unitId}` });
  return {
    readState: scope => store.readState(scoped(scope)),
    putArtifact: (scope, digest, content) => store.putArtifact(scoped(scope), digest, content),
    readArtifact: (scope, digest, version) => store.readArtifact(scoped(scope), digest, version),
    compareAndSetState: (scope, tag, state) => store.compareAndSetState(scoped(scope), tag, state),
  };
}

function memoryRegistry() {
  let entries = {};
  return {
    async read() { return structuredClone(entries); },
    async write(next) { entries = structuredClone(next); },
  };
}

export function createPreviewUnits({ store, registry = memoryRegistry(), clock = () => new Date() }) {
  if (typeof store?.readState !== "function" || typeof registry?.read !== "function" ||
      typeof registry?.write !== "function") throw new TypeError("Original private preview storage and unit registry required");
  const engines = new Map();

  function engineFor(entry) {
    if (!engines.has(entry.id)) {
      const grants = [];
      const release = createPrivatePreviewRelease({ grants, store: unitStorage(store, entry.id),
        clock: () => new Date(clock()) });
      engines.set(entry.id, { release, grants });
      for (const grant of entry.grants) grants.push(grant);
    }
    return engines.get(entry.id);
  }

  function validScope(scope) {
    return scope?.environment === "preview" && uuid.test(scope.organization ?? "") &&
      slug.test(scope.project ?? "") && slug.test(scope.application ?? "");
  }

  async function save(entries) {
    await registry.write(entries);
    return entries;
  }

  function normalizeGrant(scope, grant) {
    if (!uuid.test(grant?.account ?? "") || !Array.isArray(grant?.actions) || !grant.actions.length ||
        grant.actions.some(action => typeof action !== "string") || !Number.isFinite(Date.parse(grant?.expiresAt))) return null;
    return { ...grant, scope: { ...scope }, kind: grant.kind ?? "account" };
  }

  return Object.freeze({
    async open({ scope, repositoryId, pullNumber, ref, commit, grants = [], expiresAt }) {
      if (!validScope(scope) || !Array.isArray(grants) || !/^[a-f0-9]{40}$/.test(commit ?? "")) return null;
      const normalized = grants.map(grant => normalizeGrant(scope, grant));
      if (normalized.some(grant => grant === null)) return null;
      const id = previewUnitId({ repositoryId, pullNumber, ref });
      const entries = await registry.read();
      const expiry = expiresAt ?? new Date(Math.min(Date.parse(clock()) + maxUnitLifetimeMs,
        Date.parse(clock()) + 7 * 24 * 60 * 60 * 1000)).toISOString();
      const prior = entries[id];
      if (prior) {
        if (JSON.stringify(prior.scope) !== JSON.stringify(scope)) return null;
        const updated = { ...prior, commit, updatedAt: new Date(clock()).toISOString(),
          expiresAt: Date.parse(expiry) < Date.parse(prior.expiresAt) ? expiry : prior.expiresAt };
        entries[id] = updated;
        return (await save(entries))[id];
      }
      entries[id] = { id, scope, repositoryId: String(repositoryId), pullNumber: pullNumber === undefined ? null : String(pullNumber),
        ref: ref ?? null, commit, grants: normalized, createdAt: new Date(clock()).toISOString(),
        updatedAt: new Date(clock()).toISOString(), expiresAt: expiry, revokedAt: null };
      return (await save(entries))[id];
    },
    async execute(id, input) {
      const entries = await registry.read();
      const entry = entries[id];
      if (!entry || entry.revokedAt || Date.parse(entry.expiresAt) <= Date.parse(clock()) ||
          !validScope(input?.scope) || JSON.stringify(input.scope) !== JSON.stringify(entry.scope)) return null;
      return engineFor(entry).release.execute(input);
    },
    async share(id, grant) {
      const entries = await registry.read();
      const entry = entries[id];
      if (!entry || entry.revokedAt || Date.parse(entry.expiresAt) <= Date.parse(clock())) return null;
      const normalized = normalizeGrant(entry.scope, grant);
      if (!normalized || Date.parse(normalized.expiresAt) > Date.parse(entry.expiresAt)) return null;
      const grants = [...entry.grants.filter(item => item.account !== normalized.account), normalized];
      engines.get(id)?.grants.splice(0, engines.get(id).grants.length, ...grants);
      entries[id] = { ...entry, grants };
      return (await save(entries))[id];
    },
    async revoke(id, account) {
      const entries = await registry.read();
      const entry = entries[id];
      if (!entry || !uuid.test(account ?? "")) return null;
      const grants = entry.grants.filter(item => item.account !== account);
      engines.get(id)?.grants.splice(0, engines.get(id).grants.length, ...grants);
      entries[id] = { ...entry, grants };
      return (await save(entries))[id];
    },
    async close(id) {
      const entries = await registry.read();
      const entry = entries[id];
      if (!entry) return null;
      entries[id] = { ...entry, revokedAt: new Date(clock()).toISOString(), grants: [] };
      engines.get(id)?.grants.splice(0);
      return (await save(entries))[id];
    },
    async cleanup() {
      const entries = await registry.read();
      const removed = [];
      for (const [id, entry] of Object.entries(entries)) {
        if (entry.revokedAt || Date.parse(entry.expiresAt) <= Date.parse(clock())) {
          removed.push(id);
          delete entries[id];
          engines.delete(id);
        }
      }
      if (removed.length) await save(entries);
      return removed.sort();
    },
    async list() {
      const entries = await registry.read();
      return Object.values(entries).map(({ id, scope, repositoryId, pullNumber, ref, commit, createdAt, updatedAt,
        expiresAt, revokedAt, grants }) => ({ id, scope, repositoryId, pullNumber, ref, commit, createdAt, updatedAt,
        expiresAt, revokedAt, sharedWith: grants.map(grant => grant.account).sort() }))
        .sort((left, right) => left.id.localeCompare(right.id));
    },
    async status(id) {
      const entries = await registry.read();
      const entry = entries[id];
      if (!entry) return null;
      const state = await store.readState({ ...entry.scope, environment: `${entry.scope.environment}/${id}` });
      return { id, expiresAt: entry.expiresAt, revokedAt: entry.revokedAt,
        serving: state?.state?.serving?.digest ?? null, operations: state?.state?.operations?.length ?? 0,
        submissions: state?.state?.submissions?.length ?? 0, sharedWith: entry.grants.map(grant => grant.account).sort() };
    },
  });
}
