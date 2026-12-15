const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const sha256 = /^[a-f0-9]{64}$/;
const gitSha = /^[a-f0-9]{40}$/;
const repositoryId = /^[1-9][0-9]{0,19}$/;
const ref = /^refs\/heads\/[a-zA-Z0-9][a-zA-Z0-9_/-]{0,119}$/;
const scopeKeys = ["organization", "project", "application", "environment"];

const denied = () => ({ status: 404 });
const invalid = () => ({ status: 400 });
const unavailable = () => ({ status: 503 });
const matches = (a, b) => b && scopeKeys.every(key => a[key] === b[key]);
const valid = (pattern, value) => typeof value === "string" && pattern.test(value);

function projectRelease(row) {
  if (row === null) return null;
  return {
    operationId: row.operationId, revision: row.revision, manifestDigest: row.manifestDigest,
  };
}

// CI-neutral protected release adapter. Original Accounts/Trust authenticates
// and resolves the current principal; original Work/Rail owns durable, guarded
// receipt publication, compare-and-swap, exact replay and rollback. The final
// port checks authority at the mutation itself, not only before the read.
export function createHostedDelivery({
  authorize, readVerifiedBuild, readVerifiedHistoricalRelease, readServing, commitCurrentRelease,
}) {
  if (![authorize, readVerifiedBuild, readVerifiedHistoricalRelease, readServing, commitCurrentRelease]
    .every(port => typeof port === "function")) throw new TypeError("Original hosted delivery ports required");

  async function resolve(scope, credential, action) {
    if (!valid(uuid, scope?.organization) || !["project", "application", "environment"].every(key => valid(slug, scope[key]))) return null;
    const selected = Object.freeze(Object.fromEntries(scopeKeys.map(key => [key, scope[key]])));
    const principal = await authorize({ scope: selected, credential, action });
    if (!principal || !matches(selected, principal.scope) || principal.releaseClass !== "private-preview" ||
        typeof principal.authorityRef !== "string" || !principal.authorityRef ||
        typeof principal.actorId !== "string" || !principal.actorId ||
        (action === "deploy" ? principal.kind !== "ci" : principal.kind !== "account")) return null;
    return Object.freeze({ scope: selected, actorId: principal.actorId, authorityRef: principal.authorityRef,
      repositoryId: principal.repositoryId, ref: principal.ref });
  }

  function validMutation(intent) {
    return valid(uuid, intent?.operationId) &&
      (intent.expectedOperation === null || valid(uuid, intent.expectedOperation));
  }

  return Object.freeze({
    async deploy(scope, credential, intent) {
      if (!validMutation(intent) || !valid(repositoryId, intent.repositoryId) || !valid(ref, intent.ref) ||
          !valid(gitSha, intent.revision) || !valid(sha256, intent.manifestDigest)) return invalid();
      const selected = Object.freeze({ repositoryId: intent.repositoryId, ref: intent.ref, revision: intent.revision,
        manifestDigest: intent.manifestDigest, operationId: intent.operationId, expectedOperation: intent.expectedOperation });
      const actor = await resolve(scope, credential, "deploy");
      if (!actor || actor.repositoryId !== selected.repositoryId || actor.ref !== selected.ref) return denied();
      const build = await readVerifiedBuild(actor, selected);
      if (!build || !matches(actor.scope, build.scope) || build.repositoryId !== selected.repositoryId ||
          build.ref !== selected.ref || build.revision !== selected.revision || build.manifestDigest !== selected.manifestDigest ||
          typeof build.verifiedBuildRef !== "string" || !build.verifiedBuildRef) return denied();
      return commitCurrentRelease(Object.freeze({ ...actor, ...selected,
        action: "deploy", verifiedBuildRef: build.verifiedBuildRef }));
    },
    async status(scope, credential) {
      const actor = await resolve(scope, credential, "status");
      if (!actor) return denied();
      const readback = await readServing(actor);
      if (!readback || !matches(actor.scope, readback.scope) ||
          (readback.serving !== null && (!valid(uuid, readback.serving?.operationId) ||
            !valid(gitSha, readback.serving?.revision) || !valid(sha256, readback.serving?.manifestDigest)))) return unavailable();
      return { status: 200, serving: projectRelease(readback.serving) };
    },
    async rollback(scope, credential, intent) {
      if (!validMutation(intent) || !valid(uuid, intent.expectedOperation) ||
          !valid(uuid, intent.targetOperationId)) return invalid();
      const selected = Object.freeze({ operationId: intent.operationId,
        expectedOperation: intent.expectedOperation, targetOperationId: intent.targetOperationId });
      const actor = await resolve(scope, credential, "rollback");
      if (!actor) return denied();
      const historical = await readVerifiedHistoricalRelease(actor, selected.targetOperationId);
      if (!historical || !matches(actor.scope, historical.scope) || historical.operationId !== selected.targetOperationId ||
          !valid(gitSha, historical.revision) || !valid(sha256, historical.manifestDigest) ||
          typeof historical.verifiedBuildRef !== "string" || !historical.verifiedBuildRef) return denied();
      return commitCurrentRelease(Object.freeze({ ...actor, ...selected, action: "rollback",
        verifiedBuildRef: historical.verifiedBuildRef, revision: historical.revision, manifestDigest: historical.manifestDigest }));
    },
  });
}
