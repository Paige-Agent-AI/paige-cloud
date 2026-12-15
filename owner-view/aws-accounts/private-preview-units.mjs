import { createHash } from "node:crypto";
import { createPrivatePreviewRelease } from "./private-preview-release.mjs";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const positiveId = /^[1-9][0-9]{0,15}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const refPattern = /^refs\/heads\/[A-Za-z0-9][A-Za-z0-9_/-]{0,119}$/;
const maxUnitLifetimeMs = 14 * 24 * 60 * 60 * 1000;

// The unit is stable across commits of one pull request or branch and is
// scoped to one customer binding, so the same repository and PR in two
// bindings never share an identity.
export function previewUnitId({ organization, project, application, repositoryId, pullNumber, ref }) {
  if (!uuid.test(String(organization ?? "")) || !slug.test(String(project ?? "")) ||
      !slug.test(String(application ?? "")) || !positiveId.test(String(repositoryId ?? "")) ||
      (pullNumber === undefined ? !refPattern.test(ref ?? "") : !positiveId.test(String(pullNumber ?? "")))) {
    throw new Error("Preview unit requires one customer scope, repository and pull request or branch");
  }
  const name = pullNumber === undefined ? `branch:${ref}` : `pull:${pullNumber}`;
  const bytes = createHash("sha256")
    .update(`paige.cloud.private-preview.unit.v1:${organization}:${project}:${application}:${repositoryId}:${name}`)
    .digest();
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

export function memoryPreviewUnitRegistry() {
  const entries = new Map();
  const tags = new Map();
  const snapshot = (id) => entries.has(id) ? { entry: structuredClone(entries.get(id)), tag: tags.get(id) } : null;
  return {
    async read(id) { return snapshot(id); },
    async write(id, entry, tag) {
      if ((tag ?? null) !== (tags.get(id) ?? null)) return false;
      entries.set(id, structuredClone(entry));
      tags.set(id, (tags.get(id) ?? 0) + 1);
      return true;
    },
    async list() { return [...entries.keys()].sort().map(id => snapshot(id)); },
    async remove(id, tag) {
      if ((tag ?? null) !== (tags.get(id) ?? null)) return false;
      entries.delete(id);
      tags.delete(id);
      return true;
    },
  };
}

export function createPreviewUnits({ store, registry = memoryPreviewUnitRegistry(), origin, clock = () => new Date() }) {
  if (typeof store?.readState !== "function" || typeof registry?.read !== "function" ||
      typeof registry?.write !== "function" || typeof registry?.list !== "function" ||
      typeof registry?.remove !== "function" ||
      (origin !== undefined && !/^https:\/\/[a-z0-9][a-z0-9.-]*[a-z0-9]$/.test(origin ?? ""))) {
    throw new TypeError("Original private preview storage and unit registry required");
  }
  const urlFor = id => origin ? `${origin}/preview/${id}/` : null;
  const engines = new Map();

  function engineFor(entry) {
    if (!engines.has(entry.id)) {
      const grants = [...entry.grants];
      const release = createPrivatePreviewRelease({ grants, store: unitStorage(store, entry.id),
        clock: () => new Date(clock()) });
      engines.set(entry.id, { release, grants });
    }
    return engines.get(entry.id);
  }

  function validScope(scope) {
    return scope?.environment === "preview" && uuid.test(scope.organization ?? "") &&
      slug.test(scope.project ?? "") && slug.test(scope.application ?? "");
  }

  function sameScope(left, right) {
    return ["organization", "project", "application", "environment"].every(field => left?.[field] === right?.[field]);
  }

  function normalizeGrant(scope, grant) {
    if (!uuid.test(grant?.account ?? "") || !Array.isArray(grant?.actions) || !grant.actions.length ||
        grant.actions.some(action => typeof action !== "string") || !Number.isFinite(Date.parse(grant?.expiresAt))) return null;
    return { ...grant, scope: { ...scope }, kind: grant.kind ?? "account" };
  }

  async function current(id) {
    const saved = await registry.read(id);
    return saved && { ...saved.entry, tag: saved.tag };
  }

  async function persist(entry, tag) {
    const { tag: _ignored, ...value } = entry;
    return registry.write(entry.id, value, tag);
  }

  async function cleanupEntries() {
    const removed = [];
    for (const { entry, tag } of await registry.list()) {
      if (Date.parse(entry.expiresAt) <= Date.parse(clock())) {
        if (await registry.remove(entry.id, tag)) {
          removed.push(entry.id);
          engines.delete(entry.id);
        }
      }
    }
    return removed.sort();
  }

  return Object.freeze({
    async open({ scope, repositoryId, pullNumber, ref, commit, grants = [], expiresAt }) {
      if (!validScope(scope) || !Array.isArray(grants) || !/^[a-f0-9]{40}$/.test(commit ?? "")) return null;
      await cleanupEntries();
      const normalized = grants.map(grant => normalizeGrant(scope, grant));
      if (normalized.some(grant => grant === null)) return null;
      const id = previewUnitId({ organization: scope.organization, project: scope.project,
        application: scope.application, repositoryId, pullNumber, ref });
      const instant = new Date(clock());
      const expiry = expiresAt ?? new Date(Math.min(instant.getTime() + maxUnitLifetimeMs,
        instant.getTime() + 7 * 24 * 60 * 60 * 1000)).toISOString();
      const prior = await current(id);
      if (prior) {
        if (JSON.stringify(prior.scope) !== JSON.stringify(scope)) return null;
        const updated = { ...prior, commit, url: prior.url ?? urlFor(id), updatedAt: instant.toISOString(),
          expiresAt: Date.parse(expiry) < Date.parse(prior.expiresAt) ? expiry : prior.expiresAt };
        return await persist(updated, prior.tag) ? updated : null;
      }
      const entry = { id, scope, repositoryId: String(repositoryId),
        pullNumber: pullNumber === undefined ? null : String(pullNumber), ref: ref ?? null, commit,
        url: urlFor(id), grants: normalized, createdAt: instant.toISOString(), updatedAt: instant.toISOString(),
        expiresAt: expiry, revokedAt: null };
      return await persist(entry, null) ? entry : null;
    },
    async execute(id, input) {
      const entry = await current(id);
      if (!entry || entry.revokedAt || Date.parse(entry.expiresAt) <= Date.parse(clock()) ||
          !validScope(input?.scope) || !sameScope(input.scope, entry.scope)) return null;
      return engineFor(entry).release.execute(input);
    },
    async find({ scope, repositoryId, pullNumber, ref }) {
      if (!validScope(scope)) return null;
      for (const entry of (await registry.list()).map(saved => saved.entry)) {
        if (sameScope(entry.scope, scope) && entry.repositoryId === String(repositoryId) &&
            (pullNumber === undefined ? entry.ref === ref : entry.pullNumber === String(pullNumber))) return entry;
      }
      return null;
    },
    async share(id, grant, scope) {
      const entry = await current(id);
      if (!entry || !sameScope(entry.scope, scope) || entry.revokedAt ||
          Date.parse(entry.expiresAt) <= Date.parse(clock())) return null;
      const normalized = normalizeGrant(entry.scope, grant);
      if (!normalized || Date.parse(normalized.expiresAt) > Date.parse(entry.expiresAt)) return null;
      const grants = [...entry.grants.filter(item => item.account !== normalized.account), normalized];
      engines.get(id)?.grants.splice(0, engines.get(id).grants.length, ...grants);
      const updated = { ...entry, grants };
      return await persist(updated, entry.tag) ? updated : null;
    },
    async revoke(id, account, scope) {
      const entry = await current(id);
      if (!entry || !sameScope(entry.scope, scope) || !uuid.test(account ?? "")) return null;
      const grants = entry.grants.filter(item => item.account !== account);
      engines.get(id)?.grants.splice(0, engines.get(id).grants.length, ...grants);
      const updated = { ...entry, grants };
      return await persist(updated, entry.tag) ? updated : null;
    },
    async close(id, scope) {
      const entry = await current(id);
      if (!entry || !sameScope(entry.scope, scope)) return null;
      engines.get(id)?.grants.splice(0);
      const updated = { ...entry, revokedAt: new Date(clock()).toISOString(), grants: [] };
      return await persist(updated, entry.tag) ? updated : null;
    },
    async cleanup() {
      return cleanupEntries();
    },
    async list() {
      await cleanupEntries();
      const entries = await registry.list();
      return entries.map(({ entry }) => ({ id: entry.id, scope: entry.scope, repositoryId: entry.repositoryId,
        pullNumber: entry.pullNumber, ref: entry.ref, commit: entry.commit, url: entry.url ?? urlFor(entry.id),
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt, expiresAt: entry.expiresAt, revokedAt: entry.revokedAt,
        sharedWith: entry.grants.map(grant => grant.account).sort() }))
        .sort((left, right) => left.id.localeCompare(right.id));
    },
    async status(id, scope) {
      const entry = await current(id);
      if (!entry || !sameScope(entry.scope, scope)) return null;
      const state = await store.readState({ ...entry.scope, environment: `${entry.scope.environment}/${id}` });
      return { id, scope: entry.scope, url: entry.url ?? urlFor(entry.id), expiresAt: entry.expiresAt, revokedAt: entry.revokedAt,
        serving: state?.state?.serving?.digest ?? null, operations: state?.state?.operations?.length ?? 0,
        submissions: state?.state?.submissions?.length ?? 0, sharedWith: entry.grants.map(grant => grant.account).sort() };
    },
  });
}
