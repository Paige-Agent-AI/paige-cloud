const outcomeUnknown = Object.freeze({ status: "outcome_unknown" });
const ineligible = Object.freeze({ status: "ineligible" });
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

// Adapt the protected Accounts/Trust resolver and provider observation to the
// existing Work intake. The native registrar owns effect-time grant validation.
// The resolver must return the complete current binding set for the delivery.
export function createGitHubStandingWorkIngress({ resolveBindings, readCurrentRepository,
  admitVerifiedGitHubPush, registerAuthorizedWork, reconcileBranchDeletion }) {
  if ([resolveBindings, readCurrentRepository, admitVerifiedGitHubPush, registerAuthorizedWork,
    reconcileBranchDeletion].some(port => typeof port !== "function")) {
    throw new Error("Original GitHub binding, provider and Work ports are required");
  }

  return async function registerPush(push) {
    const authority = await resolveBindings(push);
    if (authority?.status === "ineligible") return ineligible;
    const bindings = authority?.bindings;
    if (authority?.status !== "authorized" || !Array.isArray(bindings) || !bindings.length) return outcomeUnknown;

    const grants = bindings.map(value => value && Object.freeze({
      organization: value.organization, project: value.project, application: value.application, environment: value.environment,
      bindingId: value.bindingId, grantId: value.grantId, grantGeneration: value.grantGeneration,
      installationId: value.installationId, repositoryId: value.repositoryId, repository: value.repository, ref: value.ref,
    }));
    const first = grants[0];
    const name = typeof first?.repository === "string" && first.repository.toLowerCase();
    if (!name || grants.some(grant => grant?.installationId !== push.installationId || grant.repositoryId !== push.repositoryId ||
        grant.ref !== push.ref || grant.environment !== "preview" || typeof grant.repository !== "string" ||
        grant.repository.toLowerCase() !== name || typeof grant.bindingId !== "string" || !uuid.test(grant.bindingId)) ||
        new Set(grants.map(grant => grant.bindingId)).size !== grants.length) return outcomeUnknown;

    const provider = await readCurrentRepository(Object.freeze({ installationId: first.installationId,
      repositoryId: first.repositoryId, repository: first.repository }));
    if (provider?.status === "ineligible") return ineligible;
    if (provider?.status !== "authorized" || provider.installationId !== push.installationId ||
        provider.repositoryId !== push.repositoryId || typeof provider.repository !== "string" ||
        provider.repository.toLowerCase() !== name) return outcomeUnknown;

    const workIds = [];
    for (const grant of grants) {
      let work;
      try {
        work = push.commit === null ? await reconcileBranchDeletion(Object.freeze({ push, grant }))
          : await admitVerifiedGitHubPush(push, { resolveStandingGrant: async () => grant, registerAuthorizedWork });
      } catch {
        // Keep each existing Work operation independent, including on redelivery.
        continue;
      }
      if (work?.organization !== grant.organization || work.bindingId !== grant.bindingId ||
          typeof work.workId !== "string" || !uuid.test(work.workId) || workIds.includes(work.workId)) continue;
      workIds.push(work.workId);
    }
    return workIds.length === grants.length ? { status: "accepted", workIds } : outcomeUnknown;
  };
}
