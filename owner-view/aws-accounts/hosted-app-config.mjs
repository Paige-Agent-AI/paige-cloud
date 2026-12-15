// Generic hosted-application deployment configuration.
//
// One runtime serves every customer application. The only differences
// between applications are values in this configuration object: the
// admitted scope, the application and Accounts origins, and whether the
// Ask command/event API is mounted. No tenant, scope, origin or secret
// value is a literal in platform source; deployments supply configuration
// through their environment (HOSTED_APP_CONFIG_JSON) or protected records.
//
//   {
//     "origin": "https://<application-origin>",
//     "accountsOrigin": "https://<accounts-origin>",
//     "scope": { "organization": "<uuid>", "project": "<slug>",
//                "application": "<slug>", "environment": "<slug>" },
//     "releaseClass": "private-preview",
//     "askApi": true
//   }

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const scopeFields = ["organization", "project", "application", "environment"];
const releaseClasses = ["private-preview"];
const configKeys = ["origin", "accountsOrigin", "scope", "releaseClass", "askApi"];

function fail(message) {
  throw new TypeError(message);
}

function exactHttpsOrigin(value, field) {
  if (typeof value !== "string" || !value) fail(`${field} must be an exact HTTPS origin`);
  let url;
  try {
    url = new URL(value);
  } catch {
    fail(`${field} must be an exact HTTPS origin`);
  }
  if (url.protocol !== "https:" || url.origin !== value) fail(`${field} must be an exact HTTPS origin`);
  return url;
}

export function parseHostedAppScope(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !scopeFields.includes(key)) ||
      !scopeFields.every(key => typeof value[key] === "string" && value[key])) {
    fail("Hosted application scope is required");
  }
  if (!uuid.test(value.organization) || !slug.test(value.project) ||
      !slug.test(value.application) || !slug.test(value.environment)) {
    fail("Hosted application scope is malformed");
  }
  return Object.freeze(Object.fromEntries(scopeFields.map(key => [key, value[key]])));
}

export function parseHostedAppConfig(value) {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
      Object.keys(parsed).some(key => !configKeys.includes(key))) {
    fail("Hosted application configuration is malformed");
  }
  const origin = exactHttpsOrigin(parsed.origin, "origin");
  const accountsOrigin = exactHttpsOrigin(parsed.accountsOrigin, "accountsOrigin");
  if (origin.hostname === accountsOrigin.hostname) {
    fail("Hosted application origin must be isolated from the Accounts origin");
  }
  if (!releaseClasses.includes(parsed.releaseClass)) {
    fail("Hosted application release class is not admitted");
  }
  if (parsed.askApi !== undefined && typeof parsed.askApi !== "boolean") {
    fail("Hosted application askApi must be boolean when present");
  }
  return Object.freeze({
    origin: origin.origin,
    accountsOrigin: accountsOrigin.origin,
    scope: parseHostedAppScope(parsed.scope),
    releaseClass: parsed.releaseClass,
    askApi: parsed.askApi === true,
  });
}

export function hostedAppConfigFromEnv(env = process.env) {
  const serialized = env?.HOSTED_APP_CONFIG_JSON;
  if (typeof serialized !== "string" || !serialized.trim()) {
    fail("HOSTED_APP_CONFIG_JSON is required");
  }
  return parseHostedAppConfig(serialized);
}

export function hostedAppScopeMatches(left, right) {
  return Boolean(left && right) && scopeFields.every(field => left[field] === right[field]);
}
