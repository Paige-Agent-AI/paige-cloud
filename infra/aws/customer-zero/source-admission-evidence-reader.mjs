import { evidenceContract, evidenceDigest } from "./source-admission-worker.mjs";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha = /^[a-f0-9]{40}$/;
const providerId = /^[1-9][0-9]{0,19}$/;
const repositoryName = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_.-]{1,100}$/;
const workflowPath = /^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/;
const requestKeys = ["bindingId", "repositoryId", "ref", "workflowPath", "sourceCommit", "observationId"];
const approvalKeys = [
  "repositoryId", "workflowRunId", "rulesetId", "checkIntegrationId", "runAttempt",
  "byteCount", "workflowCommit", "sourceCommit", "sha256", "ref", "workflowPath",
  "bucket", "key", "versionId", "checkContext",
];

const id = value => typeof value === "string" ? value :
  Number.isSafeInteger(value) ? String(value) : "";
const match = (re, value) => typeof value === "string" && re.test(value);

function exactKeys(value, keys) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function branchFor(ref) {
  if (typeof ref !== "string" || !ref.startsWith("refs/heads/")) return null;
  const branch = ref.slice("refs/heads/".length);
  if (/[\x00-\x20\x7f]/u.test(branch) || branch.split("/").some(part => !part || part === "." || part === "..")) {
    return null;
  }
  return branch;
}

function validRef(ref, approved) {
  return ref?.ref === approved.ref && ref.object?.type === "commit" &&
    ref.object.sha === approved.workflowCommit;
}

// The private host supplies the independently governed selection and ruleset
// observation. The worker and its callers never receive either credential.
export function createProtectedSourceEvidenceReader({ readApprovedSource, readGitHub, readRuleset }) {
  if (![readApprovedSource, readGitHub, readRuleset].every(read => typeof read === "function")) {
    throw new Error("Protected source readers are required");
  }

  return async function readEvidence(event) {
    const request = event?.request;
    const branch = branchFor(request?.ref);
    if (!exactKeys(event, ["contract", "request"]) || event.contract !== evidenceContract ||
        !exactKeys(request, requestKeys) || !branch ||
        ![request.bindingId, request.observationId].every(value => match(uuid, value)) ||
        !match(providerId, request.repositoryId) || !match(workflowPath, request.workflowPath) ||
        !match(sha, request.sourceCommit)) {
      throw new Error("Invalid protected source observation request");
    }

    const selection = await readApprovedSource(Object.freeze({ ...request }));
    const approved = selection?.approved;
    const repository = selection?.repository;
    if (selection?.bindingId !== request.bindingId || !match(repositoryName, repository) ||
        !approved || id(approved.repositoryId) !== request.repositoryId || approved.ref !== request.ref ||
        approved.workflowPath !== request.workflowPath || approved.sourceCommit !== request.sourceCommit ||
        !match(sha, approved.workflowCommit) ||
        ![approved.rulesetId, approved.workflowRunId, approved.runAttempt].every(value => match(providerId, id(value)))) {
      throw new Error("Current approved source observation is unavailable");
    }

    const repoPath = "/repos/" + repository;
    const refPath = repoPath + "/git/ref/heads/" + branch.split("/").map(encodeURIComponent).join("/");
    const start = await readGitHub(refPath);
    if (!validRef(start, approved)) throw new Error("Current protected ref differs from the approved workflow");

    const rulesPath = repoPath + "/rules/branches/" + encodeURIComponent(branch);
    const runPath = repoPath + "/actions/runs/" + id(approved.workflowRunId) + "/attempts/" + id(approved.runAttempt);
    const rulesetPath = repoPath + "/rulesets/" + id(approved.rulesetId);
    const [repo, rules, ruleset, run] = await Promise.all([
      readGitHub(repoPath), readGitHub(rulesPath), readRuleset(rulesetPath), readGitHub(runPath),
    ]);
    const pinnedRules = Array.isArray(rules)
      ? rules.filter(rule => id(rule?.ruleset_id) === id(approved.rulesetId)) : [];
    if (id(repo?.id) !== request.repositoryId || repo.full_name !== repository ||
        !pinnedRules.length || id(ruleset?.id) !== id(approved.rulesetId) || ruleset.target !== "branch" ||
        ruleset.enforcement !== "active" || !Array.isArray(ruleset.bypass_actors) || ruleset.bypass_actors.length !== 0 ||
        id(run?.id) !== id(approved.workflowRunId) || id(run.run_attempt) !== id(approved.runAttempt) ||
        run.head_sha !== approved.workflowCommit || id(run.repository?.id) !== request.repositoryId ||
        id(run.head_repository?.id) !== request.repositoryId) {
      throw new Error("Current GitHub evidence differs from the approved source");
    }

    const end = await readGitHub(refPath);
    if (!validRef(end, approved)) throw new Error("Protected ref changed during observation");

    return {
      contract: evidenceContract,
      requestSha256: evidenceDigest(request),
      evidence: {
        approved: Object.fromEntries(approvalKeys.map(key => [key, approved[key]])),
        branch: { repositoryId: request.repositoryId, ref: end.ref, head: end.object.sha, rules: pinnedRules },
        ruleset: { id: ruleset.id, target: ruleset.target, enforcement: ruleset.enforcement, bypass_actors: [] },
        run: {
          id: run.id, run_attempt: run.run_attempt, head_sha: run.head_sha, head_branch: run.head_branch,
          path: run.path, event: run.event, status: run.status, conclusion: run.conclusion,
          repository: { id: run.repository.id }, head_repository: { id: run.head_repository.id },
        },
      },
    };
  };
}
