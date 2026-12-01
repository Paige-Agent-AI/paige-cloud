import { createHash } from "node:crypto";

const sha256 = /^[0-9a-f]{64}$/;
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const resourceId = /^[a-z0-9][a-z0-9-]{0,47}$/;
const maxPreviewBytes = 256 * 1024;
const maxPublishOperations = 25;
const maxOperations = 50;
const actionNames = ["metadata", "content", "publish", "rollback"];

export const maxPreviewRequestBytes = Math.ceil(maxPreviewBytes / 3) * 4 + 1024;

const digestOf = data => createHash("sha256").update(data).digest("hex");
const failure = (status, error) => ({ status, error });

export function parsePrivatePreviewGrants(target, serialized) {
  const [organization, project, application, environment, extra] = target.split("/");
  if (extra !== undefined || !idPattern.test(organization) || !resourceId.test(project) ||
      !resourceId.test(application) || environment !== "preview") throw new Error("Invalid private Preview target");
  const scope = { organization, project, application, environment };
  const entries = JSON.parse(serialized);
  if (!Array.isArray(entries) || !entries.length) throw new Error("Private Preview grants are required");
  const seen = new Set();
  return entries.map(({ account, actions, expiresAt, reviewedArtifacts = [] }) => {
    if (!idPattern.test(account) || seen.has(account) || !Array.isArray(actions) || !actions.length ||
        actions.some(action => !actionNames.includes(action)) || !Number.isFinite(Date.parse(expiresAt)) ||
        !Array.isArray(reviewedArtifacts) || reviewedArtifacts.some(item => !sha256.test(item.digest) ||
          !Number.isInteger(item.bytes) || item.bytes < 1 || item.bytes > maxPreviewBytes)) {
      throw new Error("Invalid private Preview grant");
    }
    seen.add(account);
    return { scope, account, actions, expiresAt, reviewedArtifacts };
  });
}

function matchesScope(left, right) {
  return left.organization === right.organization && left.project === right.project &&
    left.application === right.application && left.environment === right.environment;
}

export function previewDocument(content, digest) {
  return {
    statusCode: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "private, no-store",
      "content-security-policy": "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-paige-preview-sha256": digest
    },
    isBase64Encoded: true,
    body: content.toString("base64")
  };
}

export function createPrivatePreviewRelease({ grants, store, clock = () => new Date() }) {
  function grantFor(actor, scope, kind, action) {
    return grants.find(entry => entry.account === actor && (entry.kind ?? "account") === kind && matchesScope(entry.scope, scope) &&
      (!action || entry.actions.includes(action)) && Date.parse(entry.expiresAt) > clock().getTime());
  }

  async function eligible(actor, scope, kind, action, registeredApplications) {
    if (scope.environment !== "preview") return null;
    const grant = grantFor(actor, scope, kind, action);
    if (!grant) return null;
    const apps = await registeredApplications();
    const app = apps?.find(item => item.id === scope.application);
    return app?.privatePreview?.blueprint === "hosted-private-preview-v1" &&
      app.privatePreview.environment === scope.environment && app.environments?.includes(scope.environment) ? grant : null;
  }

  async function read(scope, mode) {
    const current = await store.readState(scope);
    if (!current) return mode === "content" ? failure(404, "preview_unpublished") : { status: 200, result: { serving: null } };
    if (mode === "metadata") return { status: 200, result: {
      serving: current.state.serving,
      operation: current.state.operations.at(-1)?.id ?? null,
      previous: [...new Set(current.state.operations.map(entry => entry.release.digest))]
        .filter(digest => digest !== current.state.serving.digest)
    } };
    const { digest, version, bytes } = current.state.serving;
    const content = await store.readArtifact(scope, digest, version);
    if (!Buffer.isBuffer(content) || content.length !== bytes || digestOf(content) !== digest) {
      return failure(503, "preview_integrity_unverified");
    }
    return { status: 200, document: previewDocument(content, digest) };
  }

  async function change(scope, grant, intent, revalidate) {
    const { action, operationId, expectedOperation, digest, html } = intent;
    if (typeof operationId !== "string" || !idPattern.test(operationId) ||
        (expectedOperation !== null && (typeof expectedOperation !== "string" || !idPattern.test(expectedOperation))) ||
        typeof digest !== "string" || !sha256.test(digest) || (action === "rollback" && html !== undefined)) {
      return failure(400, "invalid_preview_operation");
    }
    const current = await store.readState(scope);
    const state = current?.state ?? { serving: null, operations: [] };
    const existing = state.operations.find(entry => entry.id === operationId);
    if (existing) {
      const same = existing.action === action && existing.expectedOperation === expectedOperation &&
        existing.release.digest === digest && existing.actor === grant.account &&
        (existing.actorKind ?? "account") === (grant.kind ?? "account");
      return same ? { status: 200, result: { receipt: existing, serving: state.serving } }
        : failure(409, "preview_operation_conflict");
    }
    if ((state.operations.at(-1)?.id ?? null) !== expectedOperation) return failure(409, "preview_changed");
    if (state.operations.length >= maxOperations || (action === "publish" && state.operations.length >= maxPublishOperations)) {
      return failure(409, "preview_operation_limit");
    }

    let release;
    if (action === "publish") {
      const candidate = grant.reviewedArtifacts?.find(item => item.digest === digest);
      const content = typeof html === "string" ? Buffer.from(html, "base64") : null;
      if (!candidate || !content || content.length < 1 || content.length > maxPreviewBytes ||
          content.length !== candidate.bytes || content.toString("base64") !== html || digestOf(content) !== digest) {
        return failure(400, "preview_artifact_unverified");
      }
      if (!await revalidate()) return failure(404, "not_found");
      release = { digest, bytes: content.length, version: await store.putArtifact(scope, digest, content) };
    } else {
      release = state.operations.find(entry => entry.action === "publish" && entry.release.digest === digest)?.release;
      if (!release) return failure(404, "preview_release_not_found");
      const content = await store.readArtifact(scope, release.digest, release.version);
      if (!Buffer.isBuffer(content) || content.length !== release.bytes || digestOf(content) !== release.digest) {
        return failure(503, "preview_integrity_unverified");
      }
    }
    if (!release.version) return failure(503, "preview_integrity_unverified");
    if (!await revalidate()) return failure(404, "not_found");
    const receipt = { id: operationId, actor: grant.account, ...(grant.kind && { actorKind: grant.kind }),
      action, expectedOperation, release, at: clock().toISOString() };
    const next = { serving: release, operations: [...state.operations, receipt] };
    if (!await store.compareAndSetState(scope, current?.tag, next)) return failure(409, "preview_changed");
    return { status: 200, result: { receipt, serving: release } };
  }

  return {
    actionsFor(actor, scope, app) {
      if (app.privatePreview?.blueprint !== "hosted-private-preview-v1" || app.privatePreview.environment !== scope.environment) return [];
      return grantFor(actor, scope, "account")?.actions ?? [];
    },
    async execute({ actor, scope, kind = "account", action, intent, registeredApplications }) {
      if (!actionNames.includes(action)) return failure(404, "not_found");
      const revalidate = () => eligible(actor, scope, kind, action, registeredApplications);
      const grant = await revalidate();
      if (!grant) return failure(404, "not_found");
      if (action === "publish" || action === "rollback") return change(scope, grant, intent, revalidate);
      const result = await read(scope, action);
      return await revalidate() ? result : failure(404, "not_found");
    }
  };
}
