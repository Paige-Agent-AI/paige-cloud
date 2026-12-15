import { checkedEnvironment, cloudOrigin, isEnvironmentCatalog } from "./client.mjs";

const prefix = "/api/cloud/v1";
const organizationId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const resourceId = /^[a-z0-9][a-z0-9-]{0,47}$/;
const validResourceId = value => typeof value === "string" && value === value.trim() && resourceId.test(value);
const statuses = new Map([[401, "sign_in_required"], [403, "access_denied"], [404, "not_found"], [429, "rate_limited"]]);

export class PaigeCloudAccountError extends Error {
  constructor(code, status) {
    super({
      sign_in_required: "Sign in to PAIGE Cloud and try again.",
      access_denied: "PAIGE Cloud denied this read.",
      not_found: "This resource is unavailable in your current scope.",
      rate_limited: "PAIGE Cloud request limit reached. Try again later.",
      service_unavailable: "Could not reach the PAIGE Cloud Accounts service.",
      request_rejected: "PAIGE Cloud rejected this request.",
      invalid_response: "PAIGE Cloud returned an unexpected response."
    }[code]);
    this.name = "PaigeCloudAccountError";
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

function pathForOrganization(organization) {
  if (typeof organization !== "string" || organization.length !== 36 || !organizationId.test(organization)) {
    throw new TypeError("Specify the registered organization ID.");
  }
  return `${prefix}/organizations/${organization}/projects`;
}

function pathForEnvironment(scope) {
  return `${pathForOrganization(scope.organization)}/${scope.project}/applications/${scope.application}/environments/${scope.environment}`;
}

function checkedRows(body) {
  if (!Array.isArray(body) || !body.every(row => validResourceId(row?.id)) ||
      new Set(body.map(row => row.id)).size !== body.length) throw new PaigeCloudAccountError("invalid_response");
  return body;
}

function checkedBinding(body) {
  const binding = body?.binding;
  if (binding === null) return { binding: null };
  if (typeof binding?.repository !== "string" || !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/.test(binding.repository) ||
      typeof binding.repositoryId !== "string" || !/^[1-9][0-9]{0,19}$/.test(binding.repositoryId) ||
      typeof binding.ref !== "string" || !/^refs\/heads\/[A-Za-z0-9][A-Za-z0-9_/-]{0,119}$/.test(binding.ref) ||
      /\/\/|\/$|\/-/.test(binding.ref) ||
      typeof binding.recordedAt !== "string" || !Number.isFinite(Date.parse(binding.recordedAt))) {
    throw new PaigeCloudAccountError("invalid_response");
  }
  const { repository, repositoryId, ref, recordedAt, deliveryMethod, workflowPath } = binding;
  const recorded = { repository, repositoryId, ref, recordedAt };
  if (deliveryMethod === undefined && workflowPath === undefined) return { binding: recorded };
  if (deliveryMethod !== "github-actions-oidc.v1" ||
      typeof workflowPath !== "string" ||
      /^\.github\/workflows\/[A-Za-z0-9][A-Za-z0-9_.-]{0,119}\.ya?ml$/.exec(workflowPath)?.[0] !== workflowPath) {
    throw new PaigeCloudAccountError("invalid_response");
  }
  return { binding: { ...recorded, deliveryMethod, workflowPath } };
}

export function createPaigeCloudAccountClient({
  location = globalThis.location, fetch: transport = globalThis.fetch
} = {}) {
  if (location?.origin !== cloudOrigin || typeof transport !== "function") {
    throw new TypeError("Use the Accounts client on the PAIGE Cloud origin with a browser session.");
  }

  async function read(path) {
    let response;
    try {
      response = await transport(cloudOrigin + path, {
        method: "GET",
        headers: { Accept: "application/json" },
        credentials: "same-origin",
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(10_000)
      });
    } catch {
      throw new PaigeCloudAccountError("service_unavailable");
    }
    if (!response.ok) {
      throw new PaigeCloudAccountError(statuses.get(response.status) ??
        (response.status >= 500 ? "service_unavailable" : "request_rejected"), response.status);
    }
    if (response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      throw new PaigeCloudAccountError("invalid_response");
    }
    return response.json().catch(() => { throw new PaigeCloudAccountError("invalid_response"); });
  }

  return Object.freeze({
    async readCapabilities() {
      const body = await read(prefix + "/developer/capabilities");
      if (body?.schema !== "paige.cloud.developer-capabilities.v1" || body.authentication !== "cloud-account-session" ||
          !Array.isArray(body.operations)) throw new PaigeCloudAccountError("invalid_response");
      return body;
    },
    async listProjects(organization) {
      return checkedRows(await read(pathForOrganization(organization)));
    },
    async listApplications({ organization, project } = {}) {
      if (!validResourceId(project)) throw new TypeError("Specify the registered project ID.");
      return checkedRows(await read(`${pathForOrganization(organization)}/${project}/applications`));
    },
    async readRepositoryBinding(environment) {
      return checkedBinding(await read(pathForEnvironment(checkedEnvironment(environment)) + "/repository-binding"));
    },
    async readServiceCatalog(environment) {
      const scope = checkedEnvironment(environment);
      const body = await read(pathForEnvironment(scope) + "/services");
      if (!isEnvironmentCatalog(body, scope)) throw new PaigeCloudAccountError("invalid_response");
      return body;
    }
  });
}
