import { createHash, randomBytes } from "node:crypto";
import { environmentServiceCatalog } from "./service-catalog.mjs";

export const engineeringAgentHeader = "x-paige-engineering-agent";
export const engineeringAgentOperation = "services.catalog.read";
const credentialPrefix = "pcag_v1.";
const uuidSource = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
export const engineeringAgentId = new RegExp("^" + uuidSource + "$");
const tokenFormat = new RegExp("^pcag_v1\\.(" + uuidSource + ")\\.[a-zA-Z0-9_-]{43}$");
const fingerprint = secret => createHash("sha256").update(secret).digest("hex");

export function newEngineeringAgentCredential(id) {
  const token = credentialPrefix + id + "." + randomBytes(32).toString("base64url");
  return { token, digest: fingerprint(token) };
}

export function createEngineeringAgentAccess({ records, decide, clock = Date.now }) {
  return async function readCatalog(value, scope) {
    const token = typeof value === "string" && value.length === 88 && tokenFormat.exec(value);
    if (!token) return { status: 401 };

    const id = token[1];
    const digest = fingerprint(value);
    const readAuthority = () => records.readEngineeringAgentAuthority(scope, id, digest);
    const current = grant => grant?.id === id && typeof grant.sponsor === "string" &&
      engineeringAgentId.test(grant.sponsor) && grant.sponsor !== id && Date.parse(grant.expiresAt) > clock();

    const first = await readAuthority();
    if (!current(first)) return { status: 401 };
    const decision = decide({
      caller: { authenticated: true, userId: null, principal: "service", tenantId: scope.organization,
        tenantSource: "server", door: "agent", access: { allowed: true } },
      capability: { id: engineeringAgentOperation, effect: "read", availability: "live" },
      approval: { autonomyLane: "off" },
      requestArgs: scope
    });
    if (decision.kind !== "execute" || decision.args !== scope) return { status: 403 };

    const configuration = await records.readWorkloadConfiguration(first.sponsor, scope);
    const repository = await records.readRepositoryBinding(first.sponsor, scope);
    if (configuration === null || repository === null) return { status: 401 };
    const catalog = environmentServiceCatalog(scope, configuration, repository);

    const final = await readAuthority();
    if (!current(final) || first.sponsor !== final.sponsor || first.expiresAt !== final.expiresAt) return { status: 401 };
    return { status: 200, catalog };
  };
}
