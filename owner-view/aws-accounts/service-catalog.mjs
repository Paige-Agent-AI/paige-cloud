const services = [
  ["cloud.workspace", "build-deploy", "Engineering workspaces"],
  ["cloud.repository-binding", "build-deploy", "Repository binding"],
  ["cloud.deployment", "build-deploy", "Deployments"],
  ["cloud.database", "backend-services", "Databases"],
  ["cloud.object-storage", "backend-services", "Object storage"],
  ["cloud.function", "backend-services", "APIs & functions"],
  ["cloud.domain-edge", "edge-network", "Domains & Edge"],
  ["cloud.compute", "infrastructure", "Infrastructure / compute"],
  ["cloud.configuration", "infrastructure", "Saved configuration"],
  ["cloud.event-job", "intelligence-automation", "Events, queues & jobs"],
  ["cloud.agent-execution", "intelligence-automation", "Agent execution"],
  ["cloud.credentials", "security-governance", "Secrets & credentials"],
  ["cloud.access-governance", "security-governance", "Security & access"],
  ["cloud.observability", "operations", "Observability"],
  ["cloud.incident-recovery", "operations", "Incidents & recovery"],
  ["cloud.backup", "operations", "Backups & restore"],
  ["cloud.usage-cost", "operations", "Usage & costs"]
];

const version = 1;

function stateFromRecord(source, record, recordedAt) {
  if (record === null) return { state: "not_recorded", source };
  if (typeof record !== "object" || !record || Array.isArray(record) ||
      typeof recordedAt !== "string" || !Number.isFinite(Date.parse(recordedAt))) {
    throw new Error("Invalid scoped service evidence");
  }
  return { state: "recorded", source, recordedAt };
}

export function environmentServiceCatalog(scope, configuration, repository) {
  if (!Number.isSafeInteger(configuration.revision) || configuration.revision < 0 ||
      (configuration.revision === 0) !== (configuration.configuration === null)) {
    throw new Error("Invalid configuration revision");
  }

  const evidence = new Map([
    ["cloud.repository-binding", stateFromRecord("repository.binding.read",
      repository.binding, repository.binding?.recordedAt)],
    ["cloud.configuration", stateFromRecord("configuration.read",
      configuration.configuration, configuration.savedAt)]
  ]);

  return {
    schema: "paige.cloud.environment-service-catalog.v1",
    catalogVersion: version,
    scope,
    services: services.map(([id, family, name]) => ({
      id, family, name,
      entitlement: { state: "unknown" },
      operationalAvailability: { state: "unverified" },
      recordEvidence: evidence.get(id) ?? { state: "unknown" }
    }))
  };
}
