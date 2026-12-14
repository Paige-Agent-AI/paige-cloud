const apiIdentifier = /^[a-z0-9]{10}$/;
const previewLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.preview\.paigecloud\.tech$/;

// Hostnames in this policy are provisioned configuration. A browser header,
// DNS wildcard or hostname label never supplies an Accounts binding.
export function createPrivatePreviewHostPolicy({ apiId, aliases = [] }) {
  if (!apiIdentifier.test(apiId ?? "") || !Array.isArray(aliases) || aliases.length > 8 ||
      new Set(aliases).size !== aliases.length || aliases.some(host => typeof host !== "string" || !previewLabel.test(host))) {
    throw new TypeError("Expected exact PAIGE Cloud private preview hosts");
  }
  const fallback = `${apiId}.execute-api.us-east-2.amazonaws.com`;
  const admitted = new Set([fallback, ...aliases]);

  function hostname(event) {
    const request = event?.requestContext;
    if (event?.version !== "2.0" || request?.apiId !== apiId || request.stage !== "$default" ||
        !admitted.has(request.domainName)) return null;
    return request.domainName;
  }

  function authorizes(event, scope) {
    const host = hostname(event);
    const proof = event?.requestContext?.authorizer?.lambda;
    if (!host || !scope || proof?.previewScope !== `${scope.project}/${scope.application}/${scope.environment}`) return false;
    // Existing numeric versions can still protect the original rollback URL.
    if (host === fallback && proof.previewHost === undefined && proof.previewOrganization === undefined) return true;
    return proof.previewHost === host && proof.previewOrganization === scope.organization;
  }

  function claims(host, scope) {
    if (!admitted.has(host)) return null;
    const previewScope = `${scope.project}/${scope.application}/${scope.environment}`;
    return host === fallback ? { previewScope } : { previewScope, previewHost: host, previewOrganization: scope.organization };
  }

  return Object.freeze({ hostname, authorizes, claims });
}
