import { createHash } from "node:crypto";
import { isGitHubDeploymentBranch } from "./github-deployment-events.mjs";
import { validProductionCommit } from "./production-deployments.mjs";

const api = "https://api.github.com";
const repositoryPattern = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i;
const workflowPattern = /^\.github\/workflows\/[a-z0-9][a-z0-9_.-]{0,119}\.ya?ml$/i;
const digestPattern = /^[a-f0-9]{64}$/;
const positiveId = /^[1-9][0-9]{0,15}$/;
const generationId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const scopeFields = ["organization", "project", "application", "environment"];
const reviewSelectionFields = ["actor", "reviewId", "operationId", "bindingId", "repositoryId", "ref",
  "pullNumber", "commit", "workflowPath", "workflowSha256", "workflowId", "runId", "runAttempt"];
const reviewPages = 5;
const reviewsPerPage = 100;
const timestampPattern = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

function matches(pattern, value) {
  return typeof value === "string" && pattern.exec(value)?.[0] === value;
}

function digits(value) {
  return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
}

function digest(values) {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

function sameRepository(record, policy) {
  return digits(record?.id) === policy.repositoryId && typeof record.full_name === "string" &&
    record.full_name.toLowerCase() === policy.repository.toLowerCase();
}

function instant(value) {
  const parsed = typeof value === "string" && timestampPattern.exec(value);
  if (!parsed || parsed[0] !== value) return null;
  const [_, whole, fraction = "", zone] = parsed;
  const wallTime = new Date(whole + "Z");
  if (!Number.isFinite(wallTime.getTime()) || wallTime.toISOString().slice(0, 19) !== whole) return null;
  const wholeMilliseconds = Date.parse(whole + zone);
  return Number.isFinite(wholeMilliseconds) ? { wholeMilliseconds, nanos: Number(fraction.padEnd(9, "0")) } : null;
}

function isBefore(left, right) {
  const a = instant(left);
  const b = instant(right);
  return Boolean(a && b && (a.wholeMilliseconds < b.wholeMilliseconds ||
    (a.wholeMilliseconds === b.wholeMilliseconds && a.nanos < b.nanos)));
}

export function canonicalGitHubTime(value) {
  const time = instant(value);
  if (!time) return null;
  return new Date(time.wholeMilliseconds).toISOString().slice(0, 19) + "." + String(time.nanos).padStart(9, "0") + "Z";
}

// readDecision resolves the authorized production binding and the original
// release decision. requestEvidence has a separate, scoped GitHub read identity.
// Tokens and selectors are never supplied by the customer request.
export function createGitHubProductionReview({ readDecision, requestEvidence, openEvidenceReader, readAgentReviewEvidence, clock = Date.now }) {
  const hasScopedReader = typeof openEvidenceReader === "function";
  if (typeof readDecision !== "function" || (typeof requestEvidence === "function") === hasScopedReader) {
    throw new TypeError("Production review requires the original decision and GitHub evidence ports");
  }

  return async function readReview(selection, sourceRun) {
    const policy = await readDecision(selection);
    if (policy?.status === "denied") return policy;
    const agentReview = policy?.reviewMode === "agent";
    const unified = policy?.connectionMode === "unified";
    if (policy?.status !== "current" || policy.actor !== selection.actor || policy.reviewId !== selection.reviewId ||
        policy.scope?.environment !== "production" || scopeFields.some(key => policy.scope[key] !== selection.scope?.[key]) ||
        !matches(repositoryPattern, policy.repository) || /\/(?:\.|\.\.)$/.test(policy.repository) ||
        !isGitHubDeploymentBranch(policy.ref) || !matches(workflowPattern, policy.workflowPath) ||
        !matches(digestPattern, policy.workflowSha256) || !validProductionCommit(policy.commit) ||
        ![undefined, "unified"].includes(policy.connectionMode) ||
        ![policy.repositoryId, policy.pullNumber, policy.workflowId, policy.runId, policy.runAttempt]
          .every(value => matches(positiveId, value)) ||
        (agentReview ? !validProductionCommit(policy.reviewedHead) || !validProductionCommit(policy.reviewedTree) ||
          !matches(digestPattern, policy.agentReviewSha256) :
          policy.reviewMode !== undefined ||
          ![policy.reviewerId, policy.requesterGitHubId, policy.approvalId].every(value => matches(positiveId, value)) ||
          policy.reviewerId === policy.requesterGitHubId)) return null;
    if (sourceRun && (!matches(positiveId, policy.evidenceInstallationId) ||
      unified !== (policy.evidenceInstallationId === policy.installationId) ||
      ["evidenceInstallationId", "repositoryId", "ref", "commit", "workflowId", "runId", "runAttempt"]
        .some(field => policy[field] !== sourceRun[field]))) return null;
    const expiresAt = Date.parse(policy.validUntil);
    if (!Number.isFinite(expiresAt) || expiresAt <= clock()) return null;
    const signal = AbortSignal.timeout(6_000);
    const request = hasScopedReader ? await openEvidenceReader(policy, signal) : requestEvidence;
    if (typeof request !== "function" || signal.aborted || expiresAt <= clock()) return null;
    const base = `${api}/repos/${policy.repository.split("/").map(encodeURIComponent).join("/")}`;
    const pullPath = `/pulls/${policy.pullNumber}`;

    async function evidence(path) {
      const response = await request(`${base}${path}`, { signal, redirect: "error", headers: {
        accept: "application/vnd.github+json", "x-github-api-version": "2026-03-10",
      } });
      if (response.status !== 200 || signal.aborted) throw new Error("GitHub release evidence unavailable");
      return { body: await response.json(), link: response.headers.get("link") ?? "" };
    }

    const [{ body: pull }, { body: run }, { body: workflow }] = await Promise.all([
      evidence(pullPath), evidence(`/actions/runs/${policy.runId}`),
      evidence(`/contents/${policy.workflowPath.split("/").map(encodeURIComponent).join("/")}?ref=${policy.commit}`),
    ]);
    const branch = policy.ref.slice("refs/heads/".length);
    const mergedAt = Date.parse(pull?.merged_at);
    const author = digits(pull?.user?.id);
    if (digits(pull?.number) !== policy.pullNumber || pull.merged !== true || pull.merge_commit_sha !== policy.commit ||
        pull.base?.ref !== branch || !sameRepository(pull.base.repo, policy) || !validProductionCommit(pull.head?.sha) ||
        !author || (!agentReview && author === policy.reviewerId) || !Number.isFinite(mergedAt) || mergedAt > clock()) return null;

    const frontier = policy.automaticFrontier;
    let automaticAdmission;
    if (frontier !== undefined) {
      if (!frontier || Object.keys(frontier).length !== 3 || !matches(generationId, frontier.generation) ||
          !matches(generationId, frontier.policyRevision) ||
          !isBefore(frontier.resumedAt, pull.merged_at)) return null;
      automaticAdmission = Object.freeze({ policyRevision: frontier.policyRevision, generation: frontier.generation, mergedAt: pull.merged_at });
    }

    const runStartedAt = Date.parse(run?.run_started_at);
    if (digits(run?.id) !== policy.runId || digits(run.run_attempt) !== policy.runAttempt ||
        digits(run.workflow_id) !== policy.workflowId || run.event !== "push" || run.status !== "completed" ||
        run.conclusion !== "success" || run.head_sha !== policy.commit || run.head_branch !== branch ||
        run.path !== policy.workflowPath || !sameRepository(run.repository, policy) ||
        !sameRepository(run.head_repository, policy) || !Number.isFinite(runStartedAt) ||
        runStartedAt < mergedAt || runStartedAt > clock() || workflow?.path !== policy.workflowPath ||
        workflow.type !== "file" || workflow.encoding !== "base64" || typeof workflow.content !== "string" ||
        workflow.content.length > 128_000) return null;
    const bytes = Buffer.from(workflow.content, "base64");
    if (bytes.length === 0 || bytes.toString("base64") !== workflow.content.replace(/\n/g, "") ||
        createHash("sha256").update(bytes).digest("hex") !== policy.workflowSha256) return null;

    let reviewEvidenceSha256;
    if (agentReview) {
      if (pull.head.sha !== policy.reviewedHead) return null;
      // The native policy projects the two locked Trust receipts. An external
      // verified evidence port, when configured, must bind the exact invocation.
      let checked = policy.independentReview;
      if (typeof readAgentReviewEvidence === "function") {
        const reviewSelection = Object.freeze({
          ...Object.fromEntries(reviewSelectionFields.map(field => [field, policy[field]])),
          scope: Object.freeze(Object.fromEntries(scopeFields.map(field => [field, policy.scope[field]]))),
          head: pull.head.sha,
        });
        checked = await readAgentReviewEvidence(reviewSelection, signal);
        if (checked?.status !== "verified" || reviewSelectionFields.some(field => checked[field] !== reviewSelection[field]) ||
            scopeFields.some(field => checked.scope?.[field] !== reviewSelection.scope[field])) return null;
      }
      if (checked?.head !== pull.head.sha ||
          checked.sha256 !== policy.agentReviewSha256 || checked.tree !== policy.reviewedTree ||
          !isBefore(checked.finalReviewedAt, pull.merged_at) || signal.aborted || expiresAt <= clock()) return null;
      const { body: merged } = await evidence(`/git/commits/${policy.commit}`);
      if (merged?.sha !== policy.commit || merged.tree?.sha !== checked.tree) return null;
      reviewEvidenceSha256 = checked.sha256;
    } else {
      let effective;
      for (let page = 1; page <= reviewPages; page++) {
        const { body, link } = await evidence(`${pullPath}/reviews?per_page=${reviewsPerPage}&page=${page}`);
        if (!Array.isArray(body) || body.length > reviewsPerPage) return null;
        for (const review of body) {
          if (digits(review?.user?.id) === policy.reviewerId &&
              ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state)) effective = review;
        }
        if (!link.includes('rel="next"')) break;
        if (page === reviewPages || body.length !== reviewsPerPage) return null;
      }

      if (digits(effective?.id) !== policy.approvalId || effective.state !== "APPROVED" ||
          effective.commit_id !== pull.head.sha || !isBefore(effective.submitted_at, pull.merged_at)) return null;
      reviewEvidenceSha256 = digest(["github-production-review.v1", policy.repositoryId, policy.ref, policy.commit,
        policy.pullNumber, pull.head.sha, policy.approvalId, policy.reviewerId, effective.submitted_at, pull.merged_at]);
    }
    if (signal.aborted || expiresAt <= clock()) return null;

    let verifiedDecision;
    if (policy.decisionPin !== undefined) {
      const { grantId, generation, fundingReservationId, accountsMembershipRevision, accountsProjectGrantRevision, reviewUntil }
        = policy.decisionPin ?? {};
      const deadline = Date.parse(reviewUntil);
      if (![grantId, fundingReservationId, accountsMembershipRevision, accountsProjectGrantRevision]
          .every(value => matches(generationId, value)) || !matches(positiveId, generation) ||
          !Number.isFinite(deadline) || deadline <= clock() || deadline > expiresAt ||
          (policy.projectPolicyRevision !== undefined && !matches(generationId, policy.projectPolicyRevision)) ||
          !matches(positiveId, policy.evidenceInstallationId)) return null;
      const reviewFields = agentReview ? ["reviewMode", "reviewedHead", "reviewedTree", "agentReviewSha256"]
        : ["reviewerId", "requesterGitHubId", "approvalId"];
      const evidenceFields = ["evidenceInstallationId", "pullNumber", "workflowPath", "workflowSha256", "workflowId", "runId", "runAttempt",
        ...reviewFields, ...(unified ? ["connectionMode"] : [])];
      verifiedDecision = Object.freeze({ grantId, reviewUntil,
        ...(policy.projectPolicyRevision !== undefined && { projectPolicyRevision: policy.projectPolicyRevision }),
        approval: Object.freeze({ reviewId: policy.reviewId, generation,
        fundingReservationId, accountsMembershipRevision, accountsProjectGrantRevision,
        evidence: Object.freeze(Object.fromEntries(evidenceFields.map(key => [key, policy[key]]))) }) });
    }

    // The same provider merge has one digest across CI retries and equivalent
    // time-zone encodings. The generation is pinned separately by Trust.
    let mergeProofSha256;
    if (automaticAdmission) {
      const { wholeMilliseconds, nanos } = instant(automaticAdmission.mergedAt);
      mergeProofSha256 = digest(["github-production-merge.v1", policy.repositoryId, policy.ref,
        policy.pullNumber, pull.head.sha, policy.commit, wholeMilliseconds, nanos]);
    }
    return Object.freeze({ status: "current", actor: selection.actor, scope: selection.scope, reviewId: selection.reviewId,
      operationId: policy.operationId, bindingId: policy.bindingId, installationId: policy.installationId,
      repositoryId: policy.repositoryId, repository: policy.repository, ref: policy.ref, commit: policy.commit,
      validUntil: new Date(expiresAt).toISOString(),
      reviewEvidenceSha256,
      ...(verifiedDecision && { verifiedDecision }),
      ...(automaticAdmission && { automaticAdmission, mergeProofSha256 }),
      ciEvidenceSha256: digest(["github-production-ci.v1", policy.repositoryId, policy.ref, policy.commit,
        policy.workflowPath, policy.workflowSha256, policy.workflowId, policy.runId, policy.runAttempt, run.run_started_at]),
    });
  };
}
