export const developerCapabilitiesPath = "/api/cloud/v1/developer/capabilities";

const projects = "/api/cloud/v1/organizations/{organization}/projects";
const applications = projects + "/{project}/applications";
const environment = applications + "/{application}/environments/{environment}";

export function developerCapabilities(observation, productionDeployments, detectDnsProvider, privatePreviewAvailable = false,
  engineeringAgentsAvailable = false, legacyIssuanceAvailable = engineeringAgentsAvailable, connectionManagementAvailable = false,
  renewableAgentsAvailable = false, sourcePreparationAvailable = false) {
  const operations = [
    { id: "registry.projects.list", name: "List projects", method: "GET", path: projects,
      access: "Active organization membership and project grants" },
    { id: "registry.applications.list", name: "List applications and environments", method: "GET", path: applications,
      access: "Active project grant" },
    { id: "repository.binding.read", name: "Read the repository binding", method: "GET", path: environment + "/repository-binding",
      access: "Active project grant for the registered environment" },
    { id: "services.catalog.read", name: "Read the scoped service catalog", method: "GET", path: environment + "/services",
      access: engineeringAgentsAvailable ? "Active project grant or current credential for this exact environment"
        : "Active project grant for the registered environment" },
    { id: "configuration.read", name: "Read saved configuration", method: "GET", path: environment + "/configuration",
      access: "Active project grant for the registered environment" }
  ];
  if (observation) {
    operations.push({ id: "workload.inspection.read", name: "Inspect the running workload", method: "POST", path: environment + "/inspection",
      access: "Bound workload, scoped decision and inspection quota" });
    if (observation.releasesAvailable) {
      operations.push({ id: "workload.releases.read", name: "Read published versions", method: "POST", path: environment + "/published-releases",
        access: "Bound workload, scoped decision and inspection quota" });
    }
  }
  if (privatePreviewAvailable) {
    operations.push({ id: "workload.preview.observation.read", name: "Verify the serving Private Preview", method: "GET",
      path: applications + "/{application}/environments/preview/private-preview/check",
      access: "Current account session, registered target, and scoped Private Preview content grant" });
  }
  if (engineeringAgentsAvailable) {
    const grants = environment + "/engineering-agents";
    const access = "Current account session and active project owner";
    operations.push(
      { id: "engineering-agents.list", name: "List Engineering Agent grants", method: "GET", path: grants, access },
      ...(legacyIssuanceAvailable ? [{
        id: "engineering-agents.issue", name: "Issue a one-hour evaluator credential", method: "POST", path: grants,
        access, detail: "Supply a new UUID in id. Keep the returned token privately. Use X-Paige-Engineering-Agent on the scoped catalog GET."
      }] : []),
      { id: "engineering-agents.revoke", name: "Revoke an Engineering Agent credential", method: "DELETE",
        path: grants + "/{grantId}", access }
    );
  }
  if (connectionManagementAvailable) {
    const connections = environment + "/engineering-agent-connections";
    const access = "Current account session and active project owner";
    operations.push(
      { id: "engineering-agent-connections.list", name: "List renewable Agent connections", method: "GET",
        path: connections, access, detail: "Pass the returned nextCursor as after to read the next page." },
      { id: "engineering-agent-connections.revoke", name: "Revoke Agent connection", method: "DELETE",
        path: connections + "/{connectionId}", access },
      ...(renewableAgentsAvailable ? [
        { id: "engineering-agent-connections.accept", name: "Approve Agent connection", method: "POST",
          path: connections, access, detail: "Provide the connection ID and Ed25519 public key from the Agent client." },
        { id: "engineering-agent-connections.renew", name: "Renew an admitted Agent credential", method: "POST",
          path: connections + "/{connectionId}/token", access: "Agent client key and current independent admission",
          detail: "Send a single-use signed assertion without an account session or Origin header." }
      ] : [])
    );
  }
  if (sourcePreparationAvailable) {
    operations.push({
      id: "source-admission.prepare", name: "Prepare an exact source revision for approval", method: "POST",
      path: environment + "/source-admission/prepare", access: "Current Cloud account session and active project owner",
      detail: "Supply an operation UUID and exact commit. The response is an intent digest for review. Admission and build remain separate."
    });
  }
if (typeof productionDeployments?.discover === "function") {
    const deployments = applications + "/{application}/environments/production/deployments";
    operations.push({ id: "deployment.production.reviews.list", name: "Find reviewed production revisions",
      method: "GET", path: deployments, access: "Current registered production target and scoped review" });
    operations.push({ id: "deployment.production.work.read", name: "Read the production deployment",
      method: "GET", path: deployments + "/{reviewId}", access: "Current access to the original scoped Work" });
    if (typeof productionDeployments.saved === "function") {
      operations.push({ id: "deployment.production.saved.list", name: "List saved production deliveries",
        method: "GET", path: deployments + "/saved", access: "Current access to the original scoped Work" });
    }
    if (typeof productionDeployments.lifecycle === "function") {
      operations.push({ id: "deployment.production.lifecycle.read", name: "Read the serving commit and rollback status",
        method: "GET", path: deployments + "/lifecycle", access: "Current access to the registered production target" });
    }
    if (typeof productionDeployments.rollback === "function") {
      operations.push({ id: "deployment.production.rollback", name: "Restore the previous production release",
        method: "POST", path: deployments + "/lifecycle", access: "Current project owner and an eligible retained release" });
    }
  }
  if (typeof detectDnsProvider === "function") {
    operations.push({ id: "domains.dns-provider.detect", name: "Detect authoritative DNS provider",
      method: "POST", path: environment + "/dns-provider", access: "Current project grant for the registered environment" });
  }
  const byId = new Map(operations.map(operation => [operation.id, operation]));
  const verification = ["workload.preview.observation.read", "workload.releases.read"].filter(id => byId.has(id));
  const verificationDetail = [
    byId.has("workload.preview.observation.read") && "Check the serving Private Preview for an eligible environment.",
    byId.has("workload.releases.read") && "Read published versions for a bound workload. A version listing does not establish what is serving."
  ].filter(Boolean).join(" ");
  const onboarding = {
    delivery: [
      { id: "scope", name: "Discover your scope", status: "readback",
        operationIds: ["registry.projects.list", "registry.applications.list", "services.catalog.read"],
        detail: "Find an authorized project and registered environment. Check its service availability before using it." },
      { id: "submit", name: "Submit application source", status: "unavailable", operationIds: ["repository.binding.read"],
        detail: "Read the existing repository binding. Self-service repository activation, source submission, and source admission are unavailable." },
      { id: "deploy", name: "Build and deploy", status: byId.has("deployment.production.reviews.list") ? "readback" : "unavailable",
        operationIds: ["deployment.production.reviews.list", "deployment.production.work.read"].filter(id => byId.has(id)),
        detail: byId.has("deployment.production.reviews.list")
          ? "GitHub starts production work from the protected release. Read reviewed revisions and their deployment here."
          : "The standard customer interface cannot start a build or promote a release." },
      { id: "verify", name: "Verify a release", status: verification.length ? "readback" : "unavailable", operationIds: verification,
        detail: verificationDetail || "Release evidence readback is unavailable on this installation." },
      { id: "operate", name: "Operate an environment", status: "readback",
        operationIds: ["configuration.read", ...(byId.has("workload.inspection.read") ? ["workload.inspection.read"] : [])],
        detail: "Read saved configuration and inspect a bound workload where supported." },
      { id: "recover", name: "Recover a deployment", status: "unavailable", operationIds: [],
        detail: "Customer rollback and recovery execution are unavailable." }
    ],
    steps: [
      { id: "account.read", name: "Find your organization", method: "GET", path: "/api/cloud/auth/account",
        detail: "Sign in with a verified Cloud account. Use the organization ID from your account." },
      { id: "organization.create", name: "Create an organization if needed", method: "POST", path: "/api/cloud/auth/organizations",
        detail: "Use this if your account has no organization.", example: { name: "Example company" } },
      { ...byId.get("registry.projects.list"), detail: "Use a project ID you can access, or create a project." },
      { id: "registry.projects.create", name: "Create a project if needed", method: "POST", path: projects,
        access: "Active organization owner", detail: "Choose a project ID within your organization.",
        example: { id: "workspace", name: "Workspace" } },
      { id: "registry.applications.register", name: "Register your application and environment", method: "POST", path: applications,
        access: "Active project owner", detail: "Register the environment you plan to use.",
        example: { id: "sample-app", name: "Sample app", kind: "application", environment: "development" } },
      { ...byId.get("registry.applications.list"), detail: "Confirm the application and environment IDs before checking services." },
      { ...byId.get("services.catalog.read"), detail: "Check service records, entitlements and availability for that environment." },
      { ...byId.get("repository.binding.read"), detail: "A null binding means no repository connection is recorded for that environment." },
      ...(byId.has("engineering-agents.issue") ? [byId.get("engineering-agents.issue")] : [])
    ],
    pending: [
      ...(!legacyIssuanceAvailable && !renewableAgentsAvailable ? [{ id: "engineering-identity", name: "Qualified Engineering Agent connections" }] : []),
      { id: "repository-activation", name: "Self-service repository activation and source admission" },
      ...(!byId.has("deployment.production.reviews.list") ? [{ id: "deployment-lifecycle", name: "Self-service builds, deployments and deployment recovery" }] : []),
      { id: "service-entitlements", name: "Entitlement decisions and service activation" }
    ]
  };
  return { schema: "paige.cloud.developer-capabilities.v1", authentication: "cloud-account-session", operations, onboarding };
}
