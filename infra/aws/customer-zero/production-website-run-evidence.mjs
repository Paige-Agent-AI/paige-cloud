import { isDeepStrictEqual } from "node:util";
import { createGitHubWebsitePackageReader } from "../../../owner-view/aws-accounts/github-website-package.mjs";
import { selectWebsiteArtifact, websiteArtifactList } from "../../../owner-view/aws-accounts/github-website-artifact-selection.mjs";
import { canonicalGitHubTime } from "../../../owner-view/aws-accounts/github-production-review.mjs";
import { inspectProductionWebsitePackage } from "./production-static-website-publisher.mjs";

const sourceKeys = ["repositoryId", "ref", "commit", "workflowId", "runId", "runAttempt"];
const scopeKeys = ["organization", "project", "application", "environment"];
const decisionKeys = ["actor", "reviewId", "operationId"];
const digest = /^[a-f0-9]{64}$/;
const positiveId = /^[1-9][0-9]{0,15}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const equals = (left, right, keys) => left && right && keys.every(key => left[key] === right[key]);
const finalizeWebsite = `SELECT CAST(cloud_accounts.finalize_github_production_website_event_v1(
  CAST(:tenant AS uuid),CAST(:actor AS uuid),:project,:application,CAST(:review AS uuid),CAST(:operation AS uuid),
  CAST(:grant AS uuid),CAST(:binding AS uuid),CAST(:source AS jsonb),CAST(:approval AS jsonb),CAST(:website AS jsonb),
  CAST(:proof AS jsonb),CAST(:reviewUntil AS timestamptz),CAST(:packageUntil AS timestamptz)) AS text)`;

// The protected event finalizer uses the live registered package policy to
// select the upload. A GitHub webhook cannot supply a revision or an artifact.
export function createProductionWebsiteRunRecorder({ loadPackagePolicy, recordVerifiedRun, openEvidenceReader,
  verifyAttemptUpload, unpackWebsite, clock = Date.now }) {
  if ([loadPackagePolicy, recordVerifiedRun].some(port => typeof port !== "function")) {
    throw new TypeError("The original registered package policy and Work evidence writer are required");
  }
  return async function recordCompletedRun({ selection, proof }) {
    if (selection?.scope?.environment !== "production" || proof?.status !== "current" ||
        !equals(proof, selection, decisionKeys) || !equals(proof.scope, selection.scope, scopeKeys) ||
        !equals(proof, selection.run, ["repositoryId", "ref", "commit"]) ||
        ![proof.reviewEvidenceSha256, proof.ciEvidenceSha256].every(value => typeof value === "string" && digest.test(value))) {
      return "denied";
    }

    const signal = AbortSignal.timeout(8_000);
    let policy = await loadPackagePolicy(selection, signal);
    const cutoff = Math.min(Date.parse(proof.validUntil), Date.parse(policy?.validUntil));
    if (policy?.status !== "current" || !equals(policy, selection, decisionKeys) ||
        !equals(policy.scope, selection.scope, scopeKeys) || !equals(policy, selection.run, sourceKeys) ||
        policy.bindingId !== proof.bindingId || typeof policy.staticOnly !== "boolean" ||
        !(Number.isFinite(cutoff) && cutoff > clock()) || signal.aborted) return "denied";

    if (policy.artifacts === undefined) {
      const listing = websiteArtifactList(policy);
      const { repository, limits } = policy;
      if (!listing || typeof repository !== "string" || !/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i.test(repository) ||
          /\/(?:\.|\.\.)$/.test(repository) || policy.evidenceInstallationId !== selection.run.evidenceInstallationId ||
          !Number.isSafeInteger(limits?.archiveBytes) || limits.archiveBytes < 1) return "denied";
      const base = "https://api.github.com/repos/" + repository.split("/").map(encodeURIComponent).join("/");
      policy = Object.freeze({ ...policy, validUntil: new Date(cutoff).toISOString() });
      const request = await openEvidenceReader(Object.freeze({ ...policy, phase: "website_artifact_lookup" }), signal);
      if (typeof request !== "function" || signal.aborted || cutoff <= clock()) return "denied";
      const response = await request(base + listing.path);
      if (response?.status !== 200 || response.headers.get("link")) return "denied";
      const site = selectWebsiteArtifact(await response.json(), selection.run, listing.name, limits.archiveBytes, clock());
      if (!site || signal.aborted || cutoff <= clock()) return "denied";
      policy = Object.freeze({ ...policy, artifacts: Object.freeze({ site }) });
    }

    const site = policy.artifacts?.site;
    const digestValue = typeof site?.digest === "string" && /^sha256:([a-f0-9]{64})$/.exec(site.digest);
    if (typeof site?.id !== "string" || !positiveId.test(site.id) || !digestValue || digestValue[0] !== site.digest ||
        ![policy.limits?.files, policy.limits?.bytes].every(value => Number.isSafeInteger(value) && value > 0)) return "denied";
    const source = Object.freeze(Object.fromEntries(sourceKeys.map(key => [key, selection.run[key]])));
    const artifact = Object.freeze({ id: site.id, sha256: digestValue[1] });
    const limits = Object.freeze({ files: policy.limits?.files, bytes: policy.limits?.bytes });
    const verifyPackage = createGitHubWebsitePackageReader({
      readPolicy: async () => policy, openEvidenceReader, verifyAttemptUpload, unpackWebsite, clock,
    });
    const bundle = await verifyPackage(source, artifact, signal);
    const inspected = bundle && inspectProductionWebsitePackage({ source, artifact, limits }, bundle, policy.staticOnly);
    if (!inspected || signal.aborted || cutoff <= clock()) return "denied";

    const website = Object.freeze({ source, artifact, revision: inspected.revision,
      inventory: Object.freeze(inspected.inventory.map(file => Object.freeze(file))), limits, staticOnly: policy.staticOnly });
    // The original writer validates current authority in the same transaction
    // and retains only evidence. Bytes are fetched again by the publisher.
    return recordVerifiedRun(Object.freeze({ selection, proof, website,
      validUntil: new Date(cutoff).toISOString() }), signal);
  };
}

// Only the same-primary finalizer can retain the review and package. The
// existing Work registrar subsequently reopens that durable pair.
export function createProductionWebsiteEventFinalizer({ queryAccounts, loadAuthorizedDecision, ...artifactPorts }) {
  if ([queryAccounts, loadAuthorizedDecision].some(port => typeof port !== "function")) {
    throw new TypeError("The original protected website decision and finalization ports are required");
  }
  return createProductionWebsiteRunRecorder({ ...artifactPorts,
    async recordVerifiedRun({ selection, proof, website, validUntil }, signal) {
      const decision = await loadAuthorizedDecision(selection, signal);
      const { organization, project, application } = selection.scope;
      const { reviewEvidenceSha256, ciEvidenceSha256 } = proof;
      const pinned = proof.verifiedDecision;
      if (signal.aborted || decision?.status !== "current" || !equals(decision, selection, decisionKeys) ||
          !equals(decision.scope, selection.scope, scopeKeys) ||
          !equals(decision.source, selection.scope, scopeKeys) || !equals(decision.source, selection.run, ["repositoryId", "ref", "commit"]) ||
          !equals(decision.approval?.evidence, selection.run, ["evidenceInstallationId", "workflowId", "runId", "runAttempt"]) ||
          decision.source.bindingId !== proof.bindingId || !uuid.test(decision.grantId ?? "") ||
          decision.source.installationId !== proof.installationId ||
          (decision.projectPolicyRevision !== undefined && !uuid.test(decision.projectPolicyRevision)) ||
          !isDeepStrictEqual(pinned, { grantId: decision.grantId, reviewUntil: decision.validUntil, approval: decision.approval,
            ...(decision.projectPolicyRevision !== undefined && { projectPolicyRevision: decision.projectPolicyRevision }) })) return "denied";

      const verified = { reviewEvidenceSha256, ciEvidenceSha256 };
      if (decision.projectPolicyRevision !== undefined) verified.projectPolicyRevision = decision.projectPolicyRevision;
      if (decision.automatic !== undefined || proof.automaticAdmission !== undefined || proof.mergeProofSha256 !== undefined) {
        const mergedAt = canonicalGitHubTime(proof.automaticAdmission?.mergedAt);
        const { policyRevision, generation } = decision.automatic ?? {};
        if (!uuid.test(policyRevision ?? "") || !uuid.test(generation ?? "") ||
            generation !== proof.automaticAdmission?.generation || policyRevision !== proof.automaticAdmission?.policyRevision || !mergedAt ||
            !digest.test(proof.mergeProofSha256 ?? "")) return "denied";
        verified.automaticPin = { policyRevision, generation, mergedAt, mergeProofSha256: proof.mergeProofSha256 };
      }

      const result = await queryAccounts(finalizeWebsite, {
        tenant: organization, actor: selection.actor, project, application, review: selection.reviewId,
        operation: selection.operationId, grant: decision.grantId, binding: proof.bindingId,
        source: JSON.stringify(decision.source), approval: JSON.stringify({ ...decision.approval, reviewEvidenceSha256, ciEvidenceSha256 }),
        website: JSON.stringify(website), proof: JSON.stringify(verified),
        reviewUntil: decision.validUntil, packageUntil: validUntil,
      }, signal);
      return ["committed", "same", "denied"].includes(result) ? result : "outcome_unknown";
    },
  });
}
