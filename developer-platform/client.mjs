export const cloudOrigin = "https://paigecloud.tech";
const catalogSchema = "paige.cloud.environment-service-catalog.v1";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const credentialPattern = /^pcag_v1\.([a-f0-9-]{36})\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/;

const failureMessages = {
  credential_required: "A current Engineering Agent credential is required for this environment.",
  renewal_denied: "Cloud denied Agent renewal. Check the connection status, environment and workload clock.",
  invalid_renewal_response: "Cloud returned an invalid Agent credential.",
  renewal_unavailable: "Could not renew the Cloud Agent credential.",
  access_denied: "Cloud denied this operation in the selected environment.",
  not_found: "This operation is unavailable in the selected environment.",
  service_not_listed: "This service is not listed for the selected environment.",
  rate_limited: "Cloud request limit reached. Try again later.",
  service_unavailable: "Could not reach the Cloud service catalog.",
  invalid_response: "Cloud returned unverified service catalog evidence.",
  request_rejected: "Cloud rejected the service catalog request."
};
const statusErrors = new Map([[401, "credential_required"], [403, "access_denied"], [404, "not_found"],
  [429, "rate_limited"]]);

export class PaigeCloudError extends Error {
  constructor(code, status) {
    super(failureMessages[code]);
    this.name = "PaigeCloudError";
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

export function checkedEnvironment(scope) {
  const { organization, project, application, environment } = scope ?? {};
  if (typeof organization !== "string" || organization.length !== 36 || !uuid.test(organization) ||
      ![project, application, environment].every(value => typeof value === "string" &&
        value === value.trim() && slug.test(value))) {
    throw new TypeError("Specify the registered organization, project, application and environment IDs.");
  }
  return { organization, project, application, environment };
}

function validCatalogServices(services) {
  if (!Array.isArray(services)) return false;
  const hasText = value => typeof value === "string" && value.trim().length > 0;
  const validRows = services.every(service => hasText(service?.id) && hasText(service.family) &&
    hasText(service.name) && hasText(service.entitlement?.state) &&
    hasText(service.operationalAvailability?.state) && hasText(service.recordEvidence?.state) &&
    (service.recordEvidence.state !== "recorded" ||
      (hasText(service.recordEvidence.source) && typeof service.recordEvidence.recordedAt === "string" &&
        Number.isFinite(Date.parse(service.recordEvidence.recordedAt)))));
  return validRows && new Set(services.map(service => service.id)).size === services.length;
}

export function isEnvironmentCatalog(catalog, scope) {
  return catalog?.schema === catalogSchema && catalog.catalogVersion === 1 &&
    validCatalogServices(catalog.services) &&
    Object.entries(scope).every(([key, value]) => catalog.scope?.[key] === value);
}

export function checkedServiceId(id) {
  if (typeof id !== "string" || id !== id.trim() || !/^cloud\.[a-z][a-z0-9-]{0,63}$/.test(id)) {
    throw new TypeError("Specify a Cloud service ID from the environment catalog.");
  }
  return id;
}

export async function readCloudServiceStatus(readCatalog, serviceId, expectedScope) {
  const id = checkedServiceId(serviceId);
  const scope = checkedEnvironment(expectedScope);
  const catalog = await readCatalog();
  if (!isEnvironmentCatalog(catalog, scope)) throw new PaigeCloudError("invalid_response");
  const service = catalog.services.find(row => row.id === id);
  if (!service) throw new PaigeCloudError("service_not_listed");
  return {
    schema: "paige.cloud.environment-service-status.v1",
    catalogVersion: catalog.catalogVersion,
    scope,
    service
  };
}

export function engineeringAgentCredentialId(credential) {
  const format = typeof credential === "string" && credential.length === 132 && credentialPattern.exec(credential);
  return format && uuid.test(format[1]) ? format[1] : null;
}

export function createPaigeCloudClient({ engineeringAgentCredential, fetch: transport = globalThis.fetch } = {}) {
  if (!engineeringAgentCredentialId(engineeringAgentCredential)) {
    throw new PaigeCloudError("credential_required");
  }
  if (typeof transport !== "function") throw new TypeError("A Fetch-compatible transport is required.");

  return Object.freeze({
    async readServiceCatalog(environment) {
      const scope = checkedEnvironment(environment);
      const url = cloudOrigin + `/api/cloud/v1/organizations/${scope.organization}/projects/${scope.project}` +
        `/applications/${scope.application}/environments/${scope.environment}/services`;
      let response;
      try {
        response = await transport(url, {
          method: "GET",
          headers: { Accept: "application/json", "X-Paige-Engineering-Agent": engineeringAgentCredential },
          credentials: "omit",
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.timeout(10_000)
        });
      } catch {
        throw new PaigeCloudError("service_unavailable");
      }
      if (!response.ok) {
        const code = statusErrors.get(response.status) ?? (response.status >= 500 ? "service_unavailable" : "request_rejected");
        throw new PaigeCloudError(code, response.status);
      }
      const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
      const catalog = type === "application/json" ? await response.json().catch(() => null) : null;
      if (!isEnvironmentCatalog(catalog, scope)) {
        throw new PaigeCloudError("invalid_response");
      }
      return catalog;
    }
  });
}
