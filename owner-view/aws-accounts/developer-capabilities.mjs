export const developerCapabilitiesPath = "/api/cloud/v1/developer/capabilities";

const projects = "/api/cloud/v1/organizations/{organization}/projects";
const applications = projects + "/{project}/applications";
const environment = applications + "/{application}/environments/{environment}";

export function developerCapabilities(observation, productionDeployments, detectDnsProvider) {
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
  return { schema: "paige.cloud.developer-capabilities.v1", authentication: "cloud-account-session", operations };
}
