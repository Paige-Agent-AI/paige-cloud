import { isGitHubDeploymentBranch } from "./github-deployment-events.mjs";
import { validProductionCommit } from "./production-deployments.mjs";

const ids = /^[1-9][0-9]{0,15}$/;
const repositoryName = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const scopeKeys = ["organization", "project", "application", "environment"];
const id = value => Number.isSafeInteger(value) && value > 0 ? String(value) : null;

export function reviewGrantExpiration(grant, scope, reviewId, subject) {
  const deadline = Date.parse(grant?.validUntil);
  if (grant?.status !== "current" || !uuid.test(grant.id ?? "") || grant.reviewId !== reviewId ||
      Object.keys(subject).some(field => grant[field] !== subject[field]) ||
      scopeKeys.some(field => grant.scope?.[field] !== scope[field]) || !Number.isFinite(deadline)) return 0;
  return deadline;
}

// Resolve the reviewer grant and exact enrolled target before opening a
// single-repository GitHub read token. GitHub supplies current PR state and
// immutable head/tree; it does not identify the independent reviewer.
export function createGitHubProductionReviewTargetReader({ readEnrolledTarget, openEvidenceReader, clock = Date.now }) {
  if ([readEnrolledTarget, openEvidenceReader].some(port => typeof port !== "function")) {
    throw new TypeError("Protected GitHub review target and repository evidence ports required");
  }
  return async function readOriginalTarget(key, reviewer) {
    if (!ids.test(key?.repositoryId ?? "") || !ids.test(key?.pullNumber ?? "") ||
        !validProductionCommit(key?.head) || !validProductionCommit(key?.tree)) return null;
    const signal = AbortSignal.timeout(6_000);
    const target = await readEnrolledTarget(key, reviewer, signal);
    if (target?.status !== "current" || target.scope?.environment !== "production" ||
        Object.keys(key).some(field => target[field] !== key[field]) ||
        !isGitHubDeploymentBranch(target.ref) || typeof target.repository !== "string" || !repositoryName.test(target.repository) ||
        /\/(?:\.|\.\.)$/.test(target.repository) || !ids.test(target.authorGitHubId ?? "")) return null;
    const expires = Math.min(Date.parse(target.validUntil),
      reviewGrantExpiration(target.reviewerGrant, target.scope, key.reviewId, reviewer));
    if (!Number.isFinite(expires) || expires <= clock() || signal.aborted) return null;

    const request = await openEvidenceReader(Object.freeze({ ...target, phase: "head_review", reviewedHead: key.head,
      validUntil: new Date(expires).toISOString() }), signal);
    if (typeof request !== "function" || signal.aborted) return null;
    const base = "https://api.github.com/repos/" + target.repository.split("/").map(encodeURIComponent).join("/");
    async function read(path) {
      const response = await request(base + path);
      return response?.status === 200 ? response.json() : null;
    }
    const [pull, commit] = await Promise.all([read("/pulls/" + key.pullNumber), read("/git/commits/" + key.head)]);
    const repository = pull?.base?.repo;
    if (signal.aborted || expires <= clock() ||
        id(pull?.number) !== key.pullNumber || pull.base?.ref !== target.ref.slice("refs/heads/".length) ||
        id(repository?.id) !== key.repositoryId || typeof repository?.full_name !== "string" ||
        repository.full_name.toLowerCase() !== target.repository.toLowerCase() ||
        id(pull.user?.id) !== target.authorGitHubId || pull.head?.sha !== key.head ||
        commit?.sha !== key.head || commit.tree?.sha !== key.tree) return null;
    const state = pull.state === "open" && pull.draft === false && pull.merged === false && pull.merged_at === null ? "open"
      : pull.state === "closed" && pull.merged === true && Number.isFinite(Date.parse(pull.merged_at)) ? "merged" : null;
    return state ? Object.freeze({ ...target, state }) : null;
  };
}
