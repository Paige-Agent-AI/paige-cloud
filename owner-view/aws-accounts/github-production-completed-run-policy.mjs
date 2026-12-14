import { isDeepStrictEqual } from "node:util";
import { isGitHubDeploymentBranch } from "./github-deployment-events.mjs";
import { canonicalGitHubTime } from "./github-production-review.mjs";
import { validProductionCommit } from "./production-deployments.mjs";

const githubId = /^[1-9][0-9]{0,15}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const repositoryName = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i;
const workflowFile = /^\.github\/workflows\/[a-z0-9][a-z0-9_.-]{0,119}\.ya?ml$/i;
const sha256 = /^[a-f0-9]{64}$/;
const runFields = ["evidenceInstallationId", "repositoryId", "ref", "commit", "workflowId", "runId", "runAttempt"];
const scopeFields = ["organization", "project", "application", "environment"];
const projectFields = ["actor", "bindingId", "projectPolicyRevision", "installationId", "repository", "workflowPath", "workflowSha256",
  "connectionMode", "reviewMode"];
const matches = (pattern, value) => typeof value === "string" && pattern.exec(value)?.[0] === value;
const equalFields = (left, right, fields) => fields.every(field => left?.[field] === right?.[field]);

// Accounts selects one enrolled project before GitHub is read. The PR number
// is derived from the independently read merge, never from the webhook.
export function createGitHubCompletedRunPolicy({ readEnrolledProject, readAuthorizedRun, openEvidenceReader, clock = Date.now }) {
  if ([readEnrolledProject, readAuthorizedRun, openEvidenceReader].some(port => typeof port !== "function")) {
    throw new TypeError("Protected production project, review and GitHub reads required");
  }
  return async function loadCompletedRunPolicy(run) {
    if (!run || !runFields.filter(field => field !== "ref" && field !== "commit").every(field => matches(githubId, run[field])) ||
        !isGitHubDeploymentBranch(run.ref) || !validProductionCommit(run.commit)) return null;
    const signal = AbortSignal.timeout(6_000);
    const selection = Object.freeze(Object.fromEntries(runFields.map(field => [field, run[field]])));
    const enrolled = await readEnrolledProject(selection, signal);
    const scope = enrolled?.scope;
    const until = Date.parse(enrolled?.validUntil);
    if (enrolled?.status !== "current" || scope?.environment !== "production" || !matches(uuid, scope?.organization) ||
        ![scope?.project, scope?.application].every(value => matches(slug, value)) ||
        ![enrolled.actor, enrolled.bindingId, enrolled.projectPolicyRevision].every(value => matches(uuid, value)) ||
        !matches(githubId, enrolled.installationId) || !matches(repositoryName, enrolled.repository) ||
        /\/(?:\.|\.\.)$/.test(enrolled.repository) || !matches(workflowFile, enrolled.workflowPath) ||
        !matches(sha256, enrolled.workflowSha256) || ![undefined, "agent"].includes(enrolled.reviewMode) ||
        !equalFields(enrolled, selection, ["evidenceInstallationId", "repositoryId", "ref", "workflowId"]) ||
        !(until > clock()) || signal.aborted) return null;

    const project = Object.freeze({ ...Object.fromEntries(projectFields.map(field => [field, enrolled[field]])),
      status: "current", scope: Object.freeze(Object.fromEntries(scopeFields.map(field => [field, scope[field]]))), validUntil: enrolled.validUntil });
    const request = await openEvidenceReader(Object.freeze({ ...project, ...selection, phase: "website_merge_lookup" }), signal);
    if (typeof request !== "function" || !(until > clock()) || signal.aborted) return null;
    const repository = project.repository.split("/").map(encodeURIComponent).join("/");
    const response = await request(`https://api.github.com/repos/${repository}/commits/${selection.commit}/pulls?per_page=30`);
    if (response?.status !== 200 || response.headers.get("link") || signal.aborted || !(until > clock())) return null;
    const pulls = await response.json();
    if (!Array.isArray(pulls) || pulls.length > 30 || signal.aborted || !(until > clock())) return null;
    const candidates = pulls.filter(pull => {
      const base = pull?.base?.repo;
      return pull?.state === "closed" && pull.merge_commit_sha === selection.commit &&
        pull.base?.ref === selection.ref.slice("refs/heads/".length) && Number.isSafeInteger(base?.id) &&
        String(base.id) === selection.repositoryId && typeof base.full_name === "string" &&
        base.full_name.toLowerCase() === project.repository.toLowerCase();
    });
    if (candidates.length !== 1) return null;
    const [pull] = candidates;
    const mergedAt = canonicalGitHubTime(pull.merged_at);
    if (!Number.isSafeInteger(pull.number) || !matches(githubId, String(pull.number)) || !validProductionCommit(pull.head?.sha) ||
        !Number.isSafeInteger(pull.user?.id) || !matches(githubId, String(pull.user?.id)) || !mergedAt || Date.parse(mergedAt) > clock()) return null;
    const merge = Object.freeze({ pullNumber: String(pull.number), head: pull.head.sha,
      authorGitHubId: String(pull.user.id), mergedAt });

    // Original Trust and Accounts join the exact head review and funding
    // while the normal review verifier reads and verifies the PR and CI again.
    const policy = await readAuthorizedRun(Object.freeze({ project, run: selection, merge }), signal);
    const cutoff = Math.min(until, Date.parse(policy?.validUntil));
    if (policy?.status !== "current" || ![policy.reviewId, policy.operationId].every(value => matches(uuid, value)) ||
        !policy.decisionPin || !isDeepStrictEqual(policy.scope, project.scope) || !equalFields(policy, selection, runFields) ||
        !equalFields(policy, project, projectFields) || policy.pullNumber !== merge.pullNumber ||
        (project.reviewMode === "agent" && policy.reviewedHead !== merge.head) || !(cutoff > clock()) || signal.aborted) return null;
    return Object.freeze({ ...policy, validUntil: new Date(cutoff).toISOString() });
  };
}
