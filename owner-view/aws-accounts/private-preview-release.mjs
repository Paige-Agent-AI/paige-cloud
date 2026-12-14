import { createHash } from "node:crypto";

const sha256 = /^[0-9a-f]{64}$/;
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const resourceId = /^[a-z0-9][a-z0-9-]{0,47}$/;
const maxPreviewBytes = 256 * 1024;
const maxPublishOperations = 25;
const maxOperations = 50;
const maxSubmissions = 25;
const reviewWindow = 24 * 60 * 60 * 1000;
const grantActions = ["metadata", "content", "publish", "rollback", "submit", "review", "publish-reviewed"];
const writeFields = {
  submit: ["submissionId", "digest", "html"],
  review: ["submissionId", "digest", "decision"],
  publish: ["submissionId", "operationId", "expectedOperation", "digest", "html"],
  rollback: ["operationId", "expectedOperation", "digest"]
};

export const maxPreviewRequestBytes = Math.ceil(maxPreviewBytes / 3) * 4 + 1024;

const digestOf = data => createHash("sha256").update(data).digest("hex");
const failure = (status, error) => ({ status, error });
const validId = value => typeof value === "string" && idPattern.test(value);
const validDigest = value => typeof value === "string" && sha256.test(value);
const emptyState = () => ({ serving: null, operations: [] });

function checkedContent(html, digest) {
  if (typeof html !== "string") return null;
  const bytes = Buffer.from(html, "base64");
  return bytes.length >= 1 && bytes.length <= maxPreviewBytes &&
    bytes.toString("base64") === html && digestOf(bytes) === digest ? bytes : null;
}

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
        actions.some(action => !grantActions.includes(action)) || !Number.isFinite(Date.parse(expiresAt)) ||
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
      app.privatePreview.environment === scope.environment && app.environments?.includes(scope.environment) &&
      grantFor(actor, scope, kind, action) === grant ? grant : null;
  }

  function submissionStatus(entry) {
    if (entry.decision?.value === "rejected") return "rejected";
    if (Date.parse(entry.expiresAt) <= clock().getTime()) return "expired";
    return entry.decision?.value ?? "pending";
  }

  function submissionSummary(entry) {
    return { id: entry.id, digest: entry.release.digest, bytes: entry.release.bytes,
      submittedAt: entry.submittedAt, expiresAt: entry.expiresAt, status: submissionStatus(entry),
      ...(entry.decision && { decision: entry.decision }) };
  }

  async function checkedArtifact(scope, { digest, version, bytes }) {
    const content = await store.readArtifact(scope, digest, version);
    return Buffer.isBuffer(content) && content.length === bytes && digestOf(content) === digest ? content : null;
  }

  function observe(scope, state, evidence) {
    return { status: 200, result: {
      schema: "paige.cloud.service-observation.v1",
      service: "cloud.deployment",
      source: "private_preview_serving_artifact",
      scope, state, observedAt: clock().toISOString(),
      ...(evidence && { evidence })
    } };
  }

  async function read(scope, mode, grant, submissionId) {
    const { state = emptyState() } = await store.readState(scope) ?? {};
    if (mode === "metadata") {
      const latest = state.operations.at(-1);
      const submissions = (state.submissions ?? []).filter(entry => grant.actions.includes("review") ||
        entry.actor === grant.account || (grant.actions.includes("publish-reviewed") && submissionStatus(entry) === "approved"));
      if (!state.serving && !submissions.length) return { status: 200, result: { serving: null } };
      const available = grant.kind === "agent" ? state.operations.filter(entry => !entry.approval) : state.operations;
      return { status: 200, result: { serving: state.serving, operation: latest?.id ?? null,
        previous: [...new Set(available.map(entry => entry.release.digest))].filter(digest => digest !== state.serving?.digest),
        ...(submissions.length && { submissions: submissions.map(submissionSummary) }),
        ...(latest?.approval && grant.kind !== "agent" && { approval: latest.approval }) } };
    }
    let release = state.serving;
    let entry;
    if (mode === "review-content") {
      entry = state.submissions?.find(item => item.id === submissionId);
      if (!entry || !["pending", "approved"].includes(submissionStatus(entry))) return failure(404, "not_found");
      release = entry.release;
    }
    if (!release) return mode === "observe" ? observe(scope, "no_release") : failure(404, "preview_unpublished");
    const content = await checkedArtifact(scope, release);
    if (entry && submissionStatus(entry) === "expired") return failure(404, "not_found");
    if (!content) return failure(503, "preview_integrity_unverified");
    if (mode === "observe") {
      const current = (await store.readState(scope))?.state?.serving;
      if (current?.digest !== release.digest || current?.version !== release.version || current?.bytes !== release.bytes) {
        return failure(409, "preview_changed");
      }
      return observe(scope, "verified", { sha256: release.digest, bytes: release.bytes });
    }
    const document = previewDocument(content, release.digest);
    if (entry) document.headers["content-type"] = "text/plain; charset=utf-8";
    return { status: 200, document };
  }

  async function intake(scope, grant, intent, revalidate) {
    const { action, submissionId, digest, html, decision } = intent;
    if (!validId(submissionId) || !validDigest(digest) || (action === "review" && !["approved", "rejected"].includes(decision))) {
      return failure(400, "invalid_preview_operation");
    }
    const current = await store.readState(scope);
    const state = current?.state ?? emptyState();
    const submissions = state.submissions ?? [];
    const entry = submissions.find(item => item.id === submissionId);
    let next;
    if (action === "submit") {
      const content = checkedContent(html, digest);
      if (!content) return failure(400, "preview_artifact_unverified");
      if (entry) return entry.actor === grant.account && entry.release.digest === digest
        ? { status: 200, result: { submission: submissionSummary(entry) } } : failure(409, "preview_changed");
      if (submissions.length >= maxSubmissions) return failure(409, "preview_submission_limit");
      if (!await revalidate()) return failure(404, "not_found");
      const version = await store.putArtifact(scope, digest, content);
      if (!version) return failure(503, "preview_integrity_unverified");
      const now = clock();
      next = { id: submissionId, actor: grant.account, release: { digest, bytes: content.length, version },
        submittedAt: now.toISOString(), expiresAt: new Date(now.getTime() + reviewWindow).toISOString() };
    } else {
      if (!entry || entry.release.digest !== digest) return failure(409, "preview_changed");
      if (entry.decision) return entry.decision.reviewer === grant.account && entry.decision.value === decision
        ? { status: 200, result: { submission: submissionSummary(entry) } } : failure(409, "preview_changed");
      if (submissionStatus(entry) !== "pending") return failure(409, "preview_approval_required");
      if (decision === "approved" && !await checkedArtifact(scope, entry.release)) return failure(503, "preview_integrity_unverified");
      next = { ...entry, decision: { value: decision, reviewer: grant.account, at: clock().toISOString() } };
    }
    if (!await revalidate()) return failure(404, "not_found");
    if (action === "review" && submissionStatus(entry) !== "pending") return failure(409, "preview_approval_required");
    const updated = entry ? submissions.map(item => item === entry ? next : item) : [...submissions, next];
    if (!await store.compareAndSetState(scope, current?.tag, { ...state, submissions: updated })) return failure(409, "preview_changed");
    return { status: 200, result: { submission: submissionSummary(next) } };
  }

  async function change(scope, grant, intent, revalidate) {
    const { action, operationId, expectedOperation, digest, html, submissionId } = intent;
    if (!validId(operationId) || (expectedOperation !== null && !validId(expectedOperation)) || !validDigest(digest) ||
        (submissionId !== undefined && (!validId(submissionId) || html !== undefined))) {
      return failure(400, "invalid_preview_operation");
    }
    const current = await store.readState(scope);
    const state = current?.state ?? emptyState();
    const existing = state.operations.find(entry => entry.id === operationId);
    if (existing) {
      const same = existing.action === action && existing.expectedOperation === expectedOperation &&
        existing.release.digest === digest && (action !== "publish" || existing.approval?.submissionId === submissionId) &&
        existing.actor === grant.account &&
        (existing.actorKind ?? "account") === (grant.kind ?? "account");
      return same ? { status: 200, result: { receipt: existing, serving: state.serving } }
        : failure(409, "preview_operation_conflict");
    }
    if ((state.operations.at(-1)?.id ?? null) !== expectedOperation) return failure(409, "preview_changed");
    if (state.operations.length >= maxOperations || (action === "publish" && state.operations.length >= maxPublishOperations)) {
      return failure(409, "preview_operation_limit");
    }

    let release, approval;
    const approved = submissionId === undefined ? null : state.submissions?.find(entry => entry.id === submissionId);
    if (action === "publish") {
      if (submissionId !== undefined) {
        if (!approved || approved.release.digest !== digest || submissionStatus(approved) !== "approved") {
          return failure(409, "preview_approval_required");
        }
        release = approved.release;
        if (!await checkedArtifact(scope, release)) return failure(503, "preview_integrity_unverified");
        approval = { submissionId, reviewer: approved.decision.reviewer, at: approved.decision.at };
      } else {
        const candidate = grant.reviewedArtifacts?.find(item => item.digest === digest);
        const content = checkedContent(html, digest);
        if (!candidate || !content || content.length !== candidate.bytes) return failure(400, "preview_artifact_unverified");
        if (!await revalidate()) return failure(404, "not_found");
        release = { digest, bytes: content.length, version: await store.putArtifact(scope, digest, content) };
      }
    } else {
      const prior = state.operations.find(entry => entry.action === "publish" && entry.release.digest === digest &&
        (!entry.approval || grant.kind !== "agent"));
      if (!prior) return failure(404, "preview_release_not_found");
      release = prior.release;
      approval = prior.approval;
      if (!await checkedArtifact(scope, release)) return failure(503, "preview_integrity_unverified");
    }
    if (!release.version) return failure(503, "preview_integrity_unverified");
    if (!await revalidate()) return failure(404, "not_found");
    if (approved && submissionStatus(approved) !== "approved") return failure(409, "preview_approval_required");
    const receipt = { id: operationId, actor: grant.account, ...(grant.kind && { actorKind: grant.kind }),
      action, expectedOperation, release, at: clock().toISOString(), ...(approval && { approval }) };
    const next = { ...state, serving: release, operations: [...state.operations, receipt] };
    if (!await store.compareAndSetState(scope, current?.tag, next)) return failure(409, "preview_changed");
    return { status: 200, result: { receipt, serving: release } };
  }

  return {
    actionsFor(actor, scope, app) {
      if (app.privatePreview?.blueprint !== "hosted-private-preview-v1" || app.privatePreview.environment !== scope.environment) return [];
      return grantFor(actor, scope, "account")?.actions ?? [];
    },
    async execute({ actor, scope, kind = "account", action, intent, submissionId, registeredApplications }) {
      const grantAction = action === "observe" ? "content" : action === "review-content" ? "review" :
        action === "publish" && intent?.submissionId !== undefined ? "publish-reviewed" : action;
      if (action === "publish-reviewed" || !grantActions.includes(grantAction) ||
          (kind === "agent" && (action === "observe" || ["submit", "review", "publish-reviewed"].includes(grantAction)))) return failure(404, "not_found");
      const fields = Object.hasOwn(writeFields, action) ? writeFields[action] : null;
      if (fields && (!intent || Object.keys(intent).some(key => key !== "action" && !fields.includes(key)))) {
        return failure(400, "invalid_preview_operation");
      }
      const revalidate = () => eligible(actor, scope, kind, grantAction, registeredApplications);
      const grant = await revalidate();
      if (!grant) return failure(404, "not_found");
      if (action === "submit" || action === "review") return intake(scope, grant, intent, revalidate);
      if (fields) return change(scope, grant, intent, revalidate);
      const result = await read(scope, action, grant, submissionId);
      return await revalidate() ? result : failure(404, "not_found");
    }
  };
}
