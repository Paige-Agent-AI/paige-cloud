import { isGitHubDeploymentBranch } from "./github-deployment-events.mjs";
import { normalizeDomainHostname } from "./domain-dns-provider.mjs";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const providerId = /^[1-9][0-9]{0,19}$/;
const repositoryName = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i;
const evidenceSha256 = /^[a-f0-9]{64}$/;
const scopeFields = ["organization", "project", "application", "environment"];
const buildStates = new Set(["queued", "building", "built", "failed", "unconfirmed"]);
const candidateStates = new Set(["building", "waiting_for_checks", "checks_failed", "awaiting_promotion",
  "promotion_paused", "publishing", "failed", "unconfirmed"]);
const unavailable = Object.freeze({ status: 503 });
const denied = Object.freeze({ status: 404 });
const changed = Object.freeze({ status: 409 });

function matches(pattern, value) {
  return typeof value === "string" && pattern.exec(value)?.[0] === value;
}

export function validProductionCommit(value) {
  return matches(/^[a-f0-9]{40}$/, value) && value !== "0".repeat(40);
}

export function projectProductionReviews(reviews) {
  if (!Array.isArray(reviews) || reviews.length > 8) return null;
  const ids = new Set();
  const projected = [];
  for (const review of reviews) {
    if (!matches(uuid, review?.reviewId) || ids.has(review.reviewId) ||
        !matches(repositoryName, review.repository) || /\/(?:\.|\.\.)$/.test(review.repository) ||
        !isGitHubDeploymentBranch(review.ref) || !validProductionCommit(review.commit)) return null;
    const { reviewId, repository, ref, commit } = review;
    ids.add(reviewId);
    projected.push({ reviewId, repository, ref, commit });
  }
  return projected;
}

function sameRequest(record, request) {
  return record?.actor === request.actor && record?.reviewId === request.reviewId &&
    scopeFields.every(field => record.scope?.[field] === request.scope[field]);
}

function deadline(value) {
  if (typeof value !== "string") return NaN;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value ? timestamp : NaN;
}

function projectWork(record, request, status, operationId) {
  if (!sameRequest(record, request) || !matches(uuid, record.operationId) || !matches(uuid, record.workId) ||
      !validProductionCommit(record.commit) || !buildStates.has(record.state) ||
      (operationId !== undefined && record.operationId !== operationId)) return unavailable;
  if (request.commit !== undefined && record.commit !== request.commit) return changed;
  const { reviewId, workId, commit, state } = record;
  return { status, deployment: { reviewId, operationId: record.operationId, workId, commit, state } };
}

export function projectProductionDeliveries(deliveries) {
  if (!Array.isArray(deliveries) || deliveries.length > 8) return null;
  const projected = [];
  const seen = new Set();
  for (const row of deliveries) {
    if (!matches(uuid, row?.reviewId) || !matches(uuid, row.operationId) || !matches(uuid, row.workId) ||
        !validProductionCommit(row.commit) || !buildStates.has(row.state) || seen.has(row.workId)) return null;
    seen.add(row.workId);
    const { reviewId, operationId, workId, commit, state } = row;
    projected.push({ reviewId, operationId, workId, commit, state });
  }
  return projected;
}

export function projectProductionLifecycle(value) {
  if (!isGitHubDeploymentBranch(value?.ref) || !["automatic", "manual"].includes(value.mode) ||
      typeof value.paused !== "boolean") return null;
  let live = null;
  let candidate = null;
  let rollback = null;
  if (value.live !== null) {
    const item = value.live;
    if (!matches(uuid, item?.releaseId) || (item.workId !== null && !matches(uuid, item.workId)) ||
        !validProductionCommit(item.commit) ||
        typeof item.hostname !== "string" || normalizeDomainHostname(item.hostname) !== item.hostname) return null;
    const { releaseId, workId, commit, hostname } = item;
    live = { releaseId, workId, commit, hostname };
  }
  if (value.candidate !== null) {
    const item = value.candidate;
    if (!matches(uuid, item?.workId) || item.workId === live?.workId || !validProductionCommit(item.commit) ||
        !candidateStates.has(item.state) || !Array.isArray(item.checks) ||
        item.checks.some(check => !matches(/^[^\x00-\x1f\x7f]{1,160}$/, check?.name) ||
          !["pending", "passed", "failed"].includes(check.status)) ||
        new Set(item.checks.map(check => check.name)).size !== item.checks.length) return null;
    const { workId, commit, state, checks } = item;
    candidate = { workId, commit, state, checks: checks.map(({ name, status }) => ({ name, status })) };
  }
  if (value.rollback !== null) {
    const item = value.rollback;
    if (!live || item?.expectedReleaseId !== live.releaseId || !matches(uuid, item.targetReleaseId) ||
        item.targetReleaseId === live.releaseId || !validProductionCommit(item.commit)) return null;
    const { expectedReleaseId, targetReleaseId, commit } = item;
    rollback = { expectedReleaseId, targetReleaseId, commit };
  }
  let lastRollback;
  if (value.lastRollback !== undefined && value.lastRollback !== null) {
    const item = value.lastRollback;
    if (![item?.operationId, item?.workId, item?.targetReleaseId].every(id => matches(uuid, id)) ||
        !validProductionCommit(item.commit) || !["unconfirmed", "restored", "failed"].includes(item.state)) return null;
    const { operationId, workId, targetReleaseId, commit, state } = item;
    lastRollback = { operationId, workId, targetReleaseId, commit, state };
  }
  return { ref: value.ref, mode: value.mode, paused: value.paused, live, candidate, rollback, ...(lastRollback && { lastRollback }) };
}

// This adapter watches the original Work record; it never starts a provider build.
// The protected registrar must lock the current production review, Trust, repository binding
// and funded admission, and recover the same operation under contention or acknowledgement loss.
export function createProductionDeployments({ readWork, readReview, readCurrentRepository, registerWork,
  readDeployableReviews, readSavedDeliveries, readLifecycle, registerRollback, wakeProductionWork, clock = Date.now }) {
  if ([readWork, readReview, readCurrentRepository, registerWork].some(port => typeof port !== "function")) {
    throw new TypeError("Production deployments require protected review, source and Work ports");
  }
  const canQueueRollback = typeof registerRollback === "function" && typeof wakeProductionWork === "function";

  return {
    async lifecycle({ actor, scope, revalidate }) {
      try {
        if (scope.environment !== "production" || await revalidate() !== true) return denied;
        if (typeof readLifecycle !== "function") return unavailable;
        const result = await readLifecycle(Object.freeze({ actor, scope }));
        if (await revalidate() !== true || result?.status === "denied") return denied;
        if (result?.status !== "found" || result.actor !== actor ||
            !scopeFields.every(field => result.scope?.[field] === scope[field])) return unavailable;
        const deployment = projectProductionLifecycle(result.deployment);
        if (deployment && !canQueueRollback) deployment.rollback = null;
        return deployment ? { status: 200, deployment } : unavailable;
      } catch {
        return unavailable;
      }
    },

    async rollback({ actor, scope, operationId, expectedReleaseId, targetReleaseId, revalidate }) {
      try {
        if (scope.environment !== "production" || await revalidate() !== true) return denied;
        if (![operationId, expectedReleaseId, targetReleaseId].every(id => matches(uuid, id)) || targetReleaseId === expectedReleaseId) {
          return changed;
        }
        if (!canQueueRollback) return unavailable;
        // The protected registrar holds current access and checks both the
        // observed live receipt and eligible retained rollback destination.
        const result = await registerRollback(Object.freeze({ actor, scope, operationId, expectedReleaseId, targetReleaseId }));
        if (await revalidate() !== true || result?.status === "denied") return denied;
        if (result?.status === "changed") return changed;
        if (!["accepted", "duplicate"].includes(result?.status) || result.operationId !== operationId ||
            result.expectedReleaseId !== expectedReleaseId || result.targetReleaseId !== targetReleaseId ||
            !matches(uuid, result.workId)) return unavailable;
        const { workId } = result;
        // A retry wakes the same original Work after an uncertain handoff. The
        // worker still has to claim that Work before any provider request.
        const scheduled = await wakeProductionWork(Object.freeze({ scope, operationId, workId }));
        if (await revalidate() !== true) return denied;
        return scheduled === true ? { status: result.status === "accepted" ? 202 : 200, operationId, workId } : unavailable;
      } catch {
        return unavailable;
      }
    },

    async saved({ actor, scope, revalidate }) {
      try {
        if (scope.environment !== "production" || await revalidate() !== true) return denied;
        if (typeof readSavedDeliveries !== "function") return unavailable;
        const result = await readSavedDeliveries(Object.freeze({ actor, scope }));
        if (await revalidate() !== true || result?.status === "denied") return denied;
        if (result?.status !== "found" || result.actor !== actor ||
            !scopeFields.every(field => result.scope?.[field] === scope[field])) return unavailable;
        const deliveries = projectProductionDeliveries(result.deliveries);
        return deliveries ? { status: 200, deliveries } : unavailable;
      } catch {
        return unavailable;
      }
    },

    async discover({ actor, scope, revalidate }) {
      try {
        if (scope.environment !== "production" || await revalidate() !== true) return denied;
        if (typeof readDeployableReviews !== "function") return unavailable;
        const result = await readDeployableReviews(Object.freeze({ actor, scope }));
        if (await revalidate() !== true || result?.status === "denied") return denied;
        if (result?.status !== "found" || result.actor !== actor ||
            !scopeFields.every(field => result.scope?.[field] === scope[field])) return unavailable;
        const reviews = projectProductionReviews(result.reviews);
        return reviews ? { status: 200, reviews } : unavailable;
      } catch {
        return unavailable;
      }
    },

    async read(request) {
      try {
        if (request.scope.environment !== "production" || await request.revalidate() !== true) return denied;
        const { actor, scope, reviewId } = request;
        const result = await readWork(Object.freeze({ actor, scope, reviewId }));
        if (await request.revalidate() !== true) return denied;
        if (result?.status === "found") return projectWork(result.work, request, 200);
        return ["absent", "denied"].includes(result?.status) ? denied : unavailable;
      } catch {
        return unavailable;
      }
    },

    async start(request) {
      try {
        if (request.scope.environment !== "production" || !validProductionCommit(request.commit) ||
            await request.revalidate() !== true) return denied;
        const { actor, scope, reviewId, commit, operationId } = request;
        const selection = Object.freeze({ actor, scope, reviewId });
        const existing = await readWork(selection);
        if (await request.revalidate() !== true) return denied;
        if (existing?.status === "found") return projectWork(existing.work, request, 200, operationId);
        if (existing?.status === "denied") return denied;
        // A pending or uncertain read cannot authorize another registration.
        if (existing?.status !== "absent") return unavailable;

        const review = await readReview(selection, request.sourceRun, operationId);
        if (review?.status === "denied") return denied;
        if (review?.status !== "current" || !sameRequest(review, request) ||
            (operationId !== undefined && review.operationId !== operationId) ||
            !matches(uuid, review.operationId) || !matches(uuid, review.bindingId) ||
            !matches(providerId, review.installationId) || !matches(providerId, review.repositoryId) ||
            !matches(repositoryName, review.repository) || !isGitHubDeploymentBranch(review.ref) ||
            !matches(evidenceSha256, review.reviewEvidenceSha256) || !matches(evidenceSha256, review.ciEvidenceSha256)) {
          return unavailable;
        }
        const reviewDeadline = deadline(review.validUntil);
        if (!Number.isFinite(reviewDeadline) || reviewDeadline <= clock() || review.commit !== commit) return changed;
        const approved = Object.freeze({ ...selection, commit, operationId: review.operationId, bindingId: review.bindingId,
          installationId: review.installationId, repositoryId: review.repositoryId, repository: review.repository,
          ref: review.ref, reviewEvidenceSha256: review.reviewEvidenceSha256, ciEvidenceSha256: review.ciEvidenceSha256 });
        if (await request.revalidate() !== true) return denied;
        if (reviewDeadline <= clock()) return changed;
        const provider = await readCurrentRepository(Object.freeze({ installationId: approved.installationId,
          repositoryId: approved.repositoryId, repository: approved.repository, ref: approved.ref }));
        if (provider?.status === "ineligible") return denied;
        if (provider?.status !== "authorized" || provider.installationId !== approved.installationId ||
            provider.repositoryId !== approved.repositoryId || typeof provider.repository !== "string" ||
            provider.repository.toLowerCase() !== approved.repository.toLowerCase() || provider.ref !== approved.ref ||
            !validProductionCommit(provider.commit)) return unavailable;
        if (provider.commit !== commit) return changed;

        const validUntil = Math.min(reviewDeadline, deadline(provider.providerValidUntil));
        if (await request.revalidate() !== true) return denied;
        if (!Number.isFinite(validUntil) || validUntil <= clock()) return unavailable;
        const result = await registerWork(Object.freeze({ ...approved, validUntil: new Date(validUntil).toISOString() }));
        if (await request.revalidate() !== true) return denied;
        if (result?.status === "denied") return denied;
        if (result?.status === "changed") return changed;
        if (!["accepted", "duplicate"].includes(result?.status)) return unavailable;
        return projectWork(result.work, request, result.status === "accepted" ? 202 : 200, approved.operationId);
      } catch {
        return unavailable;
      }
    },
  };
}
