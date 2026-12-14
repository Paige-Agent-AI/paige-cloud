// Bind only to the protected Accounts receipt host, not its ordinary runtime login.
export function createGitHubRepositoryInstallationRecords(queryOne) {
  if (typeof queryOne !== "function") throw new Error("Protected Accounts receipt transport is required");

  const scopeArgs = "CAST(:actor AS uuid), CAST(:organization AS uuid), :project, :application, :environment";
  const operationArgs = `CAST(:operationId AS uuid), ${scopeArgs}, :installationId`;
  const boundedArgs = ":witness, CAST(:expiresAt AS timestamptz)";

  function scopeValues({ actor, scope: { organization, project, application, environment } }) {
    return { actor, organization, project, application, environment };
  }

  function operationValues(operation) {
    const { operationId, installationId, witness, expiresAt } = operation;
    return { ...scopeValues(operation), operationId, installationId, witness, expiresAt };
  }

  async function recordConsent(operation) {
    const { repositoryId, repository, githubUserId } = operation;
    const result = await queryOne(`SELECT CAST(cloud_accounts.record_github_repository_installation_v1(${operationArgs},
      :repositoryId, :repository, :githubUserId, ${boundedArgs}) AS text)`,
    { ...operationValues(operation), repositoryId, repository, githubUserId });
    return result?.operationId === operation.operationId && typeof result.replayed === "boolean"
      ? { operationId: result.operationId, replayed: result.replayed } : null;
  }

  return {
    readProductionSetup({ actor, scope: { organization, project, application } }) {
      return queryOne(`SELECT CAST(cloud_accounts.read_github_production_connection_setup_v1(
        CAST(:actor AS uuid), CAST(:organization AS uuid), :project, :application) AS text)`,
      { actor, organization, project, application });
    },

    readRegistration(scope) {
      return queryOne(`SELECT CAST(cloud_accounts.read_github_repository_installation_scope_v1(${scopeArgs}) AS text)`,
        scopeValues(scope));
    },

    readAuthorization(operation) {
      return queryOne(`SELECT CAST(cloud_accounts.read_github_repository_installation_v1(${operationArgs}, ${boundedArgs}) AS text)`,
        operationValues(operation));
    },

    recordConsent,

    async recordAuthorization(operation, current) {
      if (!await current()) return false;
      return await recordConsent(operation) !== null;
    },
  };
}
