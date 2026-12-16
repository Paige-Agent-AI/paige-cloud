const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const githubId = /^[1-9][0-9]{0,15}$/;
const workflowPath = /^\.github\/workflows\/[A-Za-z0-9][A-Za-z0-9_.-]{0,119}\.ya?ml$/;
const hexSha = /^[0-9a-f]{64}$/;
const artifactPrefix = /^[a-z0-9][a-z0-9-]{0,62}$/;
const scopeFields = ["organization", "project", "application", "environment"];
const maxBytes = 64 * 1024 * 1024;
const maxPolicyDuration = 90 * 24 * 60 * 60 * 1000;
const unavailable = Object.freeze({ state: "unavailable", reason: "enrollment-unverified" });

const matches = (pattern, value) => typeof value === "string" && pattern.exec(value)?.[0] === value;
const sameScope = (actual, expected) => scopeFields.every(field => actual?.[field] === expected[field]);

function utc(value) {
  if (typeof value !== "string" || value.length !== 24) return NaN;
  const result = Date.parse(value);
  return Number.isFinite(result) && new Date(result).toISOString() === value ? result : NaN;
}

function validPackageLimits(limits) {
  if (!limits || Object.keys(limits).length !== 3) return false;
  return [limits.files, limits.bytes, limits.archiveBytes].every(value => Number.isInteger(value) && value > 0) &&
    limits.files <= 9999 && limits.bytes <= limits.archiveBytes && limits.archiveBytes <= maxBytes;
}

// The protected port runs as the original Account policy writer. It locks
// the authenticated session, current owner grant and exact repository binding.
// It resolves workflow identity/metadata from trusted evidence before it
// calls the original enroll_github_production_website_policy_v1 ABI.
export function createGitHubWebsiteEnrollment(withLockedEnrollment, clock = Date.now) {
  return async ({ actor, sessionRef, scope, bindingId, operationId } = {}) => {
    if (![actor, sessionRef, bindingId, operationId, scope?.organization].every(value => matches(uuid, value)) ||
        !matches(slug, scope.project) || !matches(slug, scope.application) || scope.environment !== "production") {
      return { state: "denied", reason: "invalid-enrollment-scope" };
    }
    const target = Object.freeze(Object.fromEntries(scopeFields.map(field => [field, scope[field]])));
    const request = Object.freeze({ actor, sessionRef, bindingId, operationId, scope: target });
    let acknowledged;
    try {
      const outcome = await withLockedEnrollment(request, async ({ authority, repository, policy, enroll }) => {
        if (authority?.state === "denied" || authority?.state === "session-denied") return { state: "denied", reason: "current-authority-denied" };
        if (authority?.state !== "authorized" || authority.operation !== "enroll-website-policy" || authority.actor !== actor ||
            authority.sessionRef !== sessionRef || authority.operationId !== operationId || authority.bindingId !== bindingId ||
            !sameScope(authority.scope, target) || authority.projectRole !== "owner") return unavailable;
        if (repository?.state !== "verified" || repository.bindingId !== bindingId || !sameScope(repository.scope, target) ||
            !matches(githubId, repository.installationId) || !matches(githubId, repository.workflowId) ||
            !matches(workflowPath, repository.workflowPath) || !matches(hexSha, repository.workflowSha256)) return unavailable;

        const now = clock();
        const cutoff = Math.min(utc(authority.cutoffAt), utc(repository.evidenceUntil));
        const expiry = utc(policy?.validUntil);
        if (!(cutoff > now) || !(expiry > now && expiry - now <= maxPolicyDuration) ||
            !["agent", "github"].includes(policy?.reviewMode) || !matches(artifactPrefix, policy.siteArtifactPrefix) ||
            !validPackageLimits(policy.packageLimits)) return unavailable;
        const effectTime = clock();
        if (!(Math.min(cutoff, expiry) > effectTime) || typeof enroll !== "function") return unavailable;

        const status = await enroll(Object.freeze({ actor, scope: target, bindingId, operationId,
          evidenceInstallationId: repository.installationId, workflowId: repository.workflowId, workflowPath: repository.workflowPath,
          workflowSha256: repository.workflowSha256, reviewMode: policy.reviewMode, siteArtifactPrefix: policy.siteArtifactPrefix,
          packageLimits: Object.freeze({ ...policy.packageLimits }), validUntil: policy.validUntil, cutoffAt: new Date(cutoff).toISOString() }));
        if (status === "recorded" || status === "same") {
          acknowledged = Object.freeze({ state: status });
          return acknowledged;
        }
        return status === "denied" ? { state: "denied", reason: "original-policy-denied" } : unavailable;
      });
      if (outcome?.state === "recorded" || outcome?.state === "same") {
        return outcome.state === acknowledged?.state ? acknowledged : unavailable;
      }
      return outcome ?? unavailable;
    } catch {
      return unavailable;
    }
  };
}
