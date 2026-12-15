import { ExecuteStatementCommand, RDSDataClient } from "@aws-sdk/client-rds-data";

// Shared Accounts record access over the RDS Data API. Used by both the
// Lambda runtime and the hosted-application container binding so account
// and registry reads have exactly one implementation. Every call goes
// through the existing cloud_accounts SQL functions; this module adds no
// new authority and exposes no raw table access.

export function createAccountRecords({ resourceArn, secretArn, database }) {
  if (!resourceArn || !secretArn || !database) throw new Error("The Cloud accounts database is required");
  const client = new RDSDataClient({});

  async function query(sql, values) {
    const response = await client.send(new ExecuteStatementCommand({
      resourceArn, secretArn, database, sql,
      parameters: Object.entries(values).map(([name, value]) => ({ name, value: { stringValue: value } }))
    }));
    return response.records ?? [];
  }

  async function call(sql, values, decode = value => value) {
    const field = (await query(sql, values))[0]?.[0];
    if (field?.isNull) return null;
    if (typeof field?.stringValue !== "string") throw new Error("Invalid Cloud account response");
    return decode(field.stringValue);
  }

  return {
    reserveAccountEmail(lane, network, recipient) {
      return call("SELECT CAST(cloud_accounts.reserve_account_email(:lane, :network, :recipient) AS text)",
        { lane, network, recipient }, value => value === "true");
    },
    recordIdentity({ issuer, subject, email }) {
      return call("SELECT CAST(cloud_accounts.record_verified_identity(:issuer, :subject, :email) AS text)",
        { issuer, subject, email });
    },
    findIdentity({ issuer, subject }) {
      return call("SELECT CAST(cloud_accounts.find_verified_identity(:issuer, :subject) AS text)", { issuer, subject });
    },
    accountDetails(actor) {
      return call("SELECT CAST(cloud_accounts.account_details(CAST(:actor AS uuid)) AS text)", { actor }, JSON.parse);
    },
    updateDisplayName(actor, name) {
      return call("SELECT CAST(cloud_accounts.update_display_name(CAST(:actor AS uuid), :name) AS text)",
        { actor, name }, JSON.parse);
    },
    onboardOrganization(actor, name) {
      return call("SELECT CAST(cloud_accounts.onboard_organization(CAST(:actor AS uuid), :name) AS text)",
        { actor, name }, JSON.parse);
    },
    organizationDetails(actor, organization) {
      return call("SELECT CAST(cloud_accounts.organization_details(CAST(:actor AS uuid), CAST(:organization AS uuid)) AS text)",
        { actor, organization }, JSON.parse);
    },
    renameOrganization(actor, organization, expectedName, name) {
      return call(`SELECT CAST(cloud_accounts.rename_organization(
        CAST(:actor AS uuid), CAST(:organization AS uuid), :expectedName, :name) AS text)`,
        { actor, organization, expectedName, name }, JSON.parse);
    },
    registryProjects(actor, organization) {
      return call("SELECT CAST(cloud_accounts.registry_list_projects(CAST(:actor AS uuid), CAST(:organization AS uuid)) AS text)",
        { actor, organization }, JSON.parse);
    },
    registryCreateProject(actor, organization, project, name) {
      return call("SELECT CAST(cloud_accounts.registry_create_project(CAST(:actor AS uuid), CAST(:organization AS uuid), :project, :name) AS text)",
        { actor, organization, project, name }, JSON.parse);
    },
    async registryApplications(actor, organization, project) {
      const rows = await query("SELECT cloud_accounts.registry_applications_with_previews(CAST(:actor AS uuid), CAST(:organization AS uuid), :project)",
        { actor, organization, project });
      if (rows.length === 1 && rows[0][0]?.isNull) return null;
      if (rows.length === 1 && rows[0][0]?.stringValue === "") return [];
      if (!rows.length) throw new Error("Invalid registry response");
      return rows.map(([field]) => JSON.parse(field.stringValue));
    },
    registryRegisterPrivatePreview(actor, organization, project, { id, name }) {
      return call(`SELECT CAST(cloud_accounts.registry_register_private_preview(
        CAST(:actor AS uuid), CAST(:organization AS uuid), :project, :id, :name) AS text)`,
        { actor, organization, project, id, name }, JSON.parse);
    },
    reserveInspection(actor, { organization, project, application, environment }) {
      return call(`SELECT cloud_accounts.reserve_workload_observation(CAST(:actor AS uuid),
        CAST(:organization AS uuid), :project, :application, :environment)`,
        { actor, organization, project, application, environment });
    },
    readRepositoryBinding(actor, { organization, project, application, environment }) {
      return call(`SELECT CAST(cloud_accounts.read_repository_binding(CAST(:actor AS uuid),
        CAST(:organization AS uuid), :project, :application, :environment) AS text)`,
        { actor, organization, project, application, environment }, JSON.parse);
    },
    issueEngineeringAgent(actor, scope, id, digest) {
      return call(`SELECT CAST(cloud_accounts.issue_engineering_agent(CAST(:actor AS uuid),
        CAST(:organization AS uuid), :project, :application, :environment, CAST(:id AS uuid), :digest) AS text)`,
        { actor, ...scope, id, digest }, JSON.parse);
    },
    listEngineeringAgents(actor, scope) {
      return call(`SELECT CAST(cloud_accounts.list_engineering_agents(CAST(:actor AS uuid),
        CAST(:organization AS uuid), :project, :application, :environment) AS text)`,
        { actor, ...scope }, JSON.parse);
    },
    revokeEngineeringAgent(actor, scope, id) {
      return call(`SELECT CAST(cloud_accounts.revoke_engineering_agent(CAST(:actor AS uuid),
        CAST(:organization AS uuid), :project, :application, :environment, CAST(:id AS uuid)) AS text)`,
        { actor, ...scope, id }, value => value === "true");
    },
    readEngineeringAgentAuthority(scope, id, digest) {
      return call(`SELECT CAST(cloud_accounts.read_engineering_agent_authority(CAST(:organization AS uuid),
        :project, :application, :environment, CAST(:id AS uuid), :digest) AS text)`, { ...scope, id, digest }, JSON.parse);
    },
    listEngineeringAgentConnections(actor, scope, after) {
      return call(`SELECT CAST(cloud_accounts.list_engineering_agent_connections(CAST(:actor AS uuid),
        CAST(:organization AS uuid), :project, :application, :environment, CAST(NULLIF(:after, '') AS uuid)) AS text)`,
        { actor, ...scope, after: after ?? "" }, JSON.parse);
    },
    acceptEngineeringAgentConnection(actor, scope, id, publicKey) {
      return call(`SELECT CAST(cloud_accounts.accept_engineering_agent_connection(CAST(:actor AS uuid),
        CAST(:organization AS uuid), :project, :application, :environment, CAST(:id AS uuid), :publicKey) AS text)`,
        { actor, ...scope, id, publicKey }, value => value === "true");
    },
    revokeEngineeringAgentConnection(actor, scope, id) {
      return call(`SELECT CAST(cloud_accounts.revoke_engineering_agent_connection(CAST(:actor AS uuid),
        CAST(:organization AS uuid), :project, :application, :environment, CAST(:id AS uuid)) AS text)`,
        { actor, ...scope, id }, value => value === "true");
    },
    readEngineeringAgentConnectionKey(scope, id) {
      return call(`SELECT cloud_accounts.read_engineering_agent_connection_key(CAST(:organization AS uuid),
        :project, :application, :environment, CAST(:id AS uuid))`, { ...scope, id });
    },
    renewEngineeringAgent(scope, renewal) {
      return call(`SELECT CAST(cloud_accounts.renew_engineering_agent(CAST(:organization AS uuid), :project, :application,
        :environment, CAST(:connectionId AS uuid), :publicKey, CAST(:assertionId AS uuid),
        CAST(:assertionExpiresAt AS timestamptz), CAST(:grantId AS uuid), :digest) AS text)`, { ...scope, ...renewal }, JSON.parse);
    },
    readWorkloadConfiguration(actor, { organization, project, application, environment }, revision) {
      return call(`SELECT CAST(cloud_accounts.read_workload_configuration(CAST(:actor AS uuid),
        CAST(:organization AS uuid), :project, :application, :environment, CAST(NULLIF(:revision, '') AS integer)) AS text)`,
        { actor, organization, project, application, environment, revision: revision ?? "" }, JSON.parse);
    },
    saveWorkloadConfiguration(actor, { organization, project, application, environment }, configuration) {
      return call(`SELECT CAST(cloud_accounts.save_workload_configuration_v2(CAST(:actor AS uuid),
        CAST(:organization AS uuid), :project, :application, :environment,
        CAST(:revision AS integer), :level, CAST(:timeout AS integer)) AS text)`, {
        actor, organization, project, application, environment, revision: String(configuration.expectedRevision),
        level: configuration.logLevel, timeout: String(configuration.requestTimeoutMs)
      }, JSON.parse);
    },
    registryRegisterApplication(actor, organization, project, { id, name, kind, repository, environment }) {
      return call(`SELECT CAST(cloud_accounts.registry_register_application(CAST(:actor AS uuid), CAST(:organization AS uuid),
        :project, :id, :name, :kind, NULLIF(:repository, ''), :environment) AS text)`,
        { actor, organization, project, id, name, kind, repository, environment }, JSON.parse);
    }
  };
}
