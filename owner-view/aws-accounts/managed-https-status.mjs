import { normalizeDomainHostname } from "./domain-dns-provider.mjs";

const scopeFields = ["organization", "project", "application", "environment"];
const revPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const edgePattern = /^[A-Z0-9]{5,32}$/;
const cloudFrontName = /^[a-z0-9]+\.cloudfront\.net$/;
const proofTarget = /^_[a-z0-9]+(?:\.[a-z0-9]+)*\.acm-validations\.aws$/;
const unavailable = { status: 503 };
const notFound = { status: 404 };

function challenge(option, hostname) {
  const record = option.ResourceRecord;
  if (record?.Type !== "CNAME" || typeof record.Name !== "string" || typeof record.Value !== "string") return null;
  const name = record.Name.toLowerCase().replace(/\.$/, "");
  const value = record.Value.toLowerCase().replace(/\.$/, "");
  const prefix = name.slice(0, -(hostname.length + 1));
  return name.endsWith("." + hostname) && /^_[a-z0-9]+$/.test(prefix) && proofTarget.test(value)
    ? { type: "CNAME", name, value } : null;
}

export function createManagedHttpsStatus({ accountId, readBinding, readCertificate, readDistribution, checkRouting, clock = Date.now }) {
  if (!/^[0-9]{12}$/.test(accountId) ||
      ![readBinding, readCertificate, readDistribution].every(port => typeof port === "function")) {
    throw new TypeError("Expected a scoped HTTPS binding and read-only provider ports");
  }

  async function select(actor, scope) {
    const record = await readBinding(actor, scope);
    const hostname = normalizeDomainHostname(record?.hostname);
    if (!hostname || record.actor !== actor || !scopeFields.every(key => record.scope?.[key] === scope[key]) ||
        !revPattern.test(record.revision) || !revPattern.test(record.certificateId) ||
        !edgePattern.test(record.distributionId) || hostname === "paigecloud.tech" || hostname.endsWith(".paigecloud.tech")) {
      return null;
    }
    return { hostname, revision: record.revision, certificateId: record.certificateId, distributionId: record.distributionId };
  }

  return async function readHttps({ actor, scope }) {
    if (scope.environment !== "production") return notFound;
    const selected = await select(actor, scope);
    if (!selected) return notFound;
    const { hostname, revision, certificateId, distributionId } = selected;
    const certificateArn = `arn:aws:acm:us-east-1:${accountId}:certificate/${certificateId}`;
    const distributionArn = `arn:aws:cloudfront::${accountId}:distribution/${distributionId}`;
    const signal = AbortSignal.timeout(4_000);
    let certificate, distribution;
    try {
      [certificate, distribution] = await Promise.all([
        readCertificate(certificateArn, signal), readDistribution(distributionId, signal)
      ]);
    } catch {
      return unavailable;
    }
    async function bindingIsCurrent() {
      const fresh = await select(actor, scope);
      return fresh?.hostname === hostname && fresh.revision === revision &&
        fresh.certificateId === certificateId && fresh.distributionId === distributionId;
    }
    if (!await bindingIsCurrent()) return notFound;
    if (signal.aborted || certificate?.CertificateArn !== certificateArn ||
        certificate.Type !== "AMAZON_ISSUED" || normalizeDomainHostname(certificate.DomainName) !== hostname ||
        certificate.SubjectAlternativeNames?.length !== 1 || normalizeDomainHostname(certificate.SubjectAlternativeNames[0]) !== hostname ||
        certificate.DomainValidationOptions?.length !== 1 || distribution?.ARN !== distributionArn ||
        distribution.Id !== distributionId || !cloudFrontName.test(distribution.DomainName)) return unavailable;

    const option = certificate.DomainValidationOptions[0];
    if (option.ValidationMethod !== "DNS" || normalizeDomainHostname(option.DomainName) !== hostname) return unavailable;
    const validAt = new Date(certificate.NotBefore).getTime();
    const expiresAt = new Date(certificate.NotAfter).getTime();
    const now = clock();
    const issued = certificate.Status === "ISSUED" && option.ValidationStatus === "SUCCESS" &&
      Number.isFinite(validAt) && Number.isFinite(expiresAt) && validAt <= now && expiresAt > now;
    const pending = certificate.Status === "PENDING_VALIDATION" && option.ValidationStatus === "PENDING_VALIDATION";
    const validationRecord = pending || issued ? challenge(option, hostname) : null;

    const config = distribution.DistributionConfig;
    const aliases = config?.Aliases?.Items ?? [];
    if (typeof config?.Enabled !== "boolean" || !Array.isArray(aliases) || config.Aliases?.Quantity !== aliases.length ||
        aliases.some(alias => normalizeDomainHostname(alias) !== hostname) || aliases.length > 1) return unavailable;
    const configured = issued && config.Enabled && distribution.Status === "Deployed" && aliases.length === 1 &&
      config.ViewerCertificate?.ACMCertificateArn === certificateArn && Array.isArray(certificate.InUseBy) &&
      certificate.InUseBy.includes(distributionArn);
    const routing = configured ? { state: "configured", target: distribution.DomainName }
      : { state: config.Enabled ? "pending" : "disabled" };
    if (configured && checkRouting) {
      let observed;
      try {
        if (!signal.aborted) observed = await checkRouting(hostname, signal);
      } catch {
        // Keep the verified certificate and target when public DNS is unavailable.
      }
      if (!await bindingIsCurrent()) return notFound;
      routing.publicDns = "unknown";
      if (!signal.aborted) {
        const target = observed?.state === "cname" ? normalizeDomainHostname(observed.target) : null;
        if (target) {
          routing.publicDns = target === routing.target ? "matched" : "different_target";
        } else if (observed?.state === "missing" || observed?.state === "address") {
          routing.publicDns = observed.state;
        }
      }
    }
    return { status: 200, body: { scope, hostname,
      certificate: { state: issued ? "issued" : pending ? "pending" : "unavailable",
        ...(issued && { expiresAt: new Date(expiresAt).toISOString() }), ...(validationRecord && { validationRecord }) },
      routing } };
  };
}
