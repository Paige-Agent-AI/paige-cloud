import { Resolver } from "node:dns/promises";
import { domainToASCII } from "node:url";
import { isIP } from "node:net";

const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const noRecord = new Set(["ENODATA", "ENOTFOUND"]);
const specialUse = new Set(["arpa", "example", "invalid", "local", "localhost", "onion", "test"]);
const namecheapProfiles = new Map([
  ["basic", ["dns1.registrar-servers.com", "dns2.registrar-servers.com"]],
  ["free", [1, 2, 3, 4, 5].map(n => `freedns${n}.registrar-servers.com`)],
  ["premium", ["pdns1.registrar-servers.com", "pdns2.registrar-servers.com"]],
  ["hosting", ["dns1.namecheaphosting.com", "dns2.namecheaphosting.com"]],
]);

export function normalizeDomainHostname(input) {
  if (typeof input !== "string" || input.length > 254 || /[\s\x00-\x1f\x7f%:/\\@#?*]/u.test(input)) return null;
  const hostname = domainToASCII(input).toLowerCase().replace(/\.$/, "");
  const labels = hostname.split(".");
  if (hostname.length > 253 || isIP(hostname) || labels.length < 2 || specialUse.has(labels.at(-1)) ||
      !labels.every(part => label.test(part))) return null;
  return hostname;
}

async function resolvePublicDelegation(hostname, resolver) {
  let nameservers;
  try {
    nameservers = await resolver.resolveNs(hostname);
  } catch (error) {
    if (noRecord.has(error?.code)) return [];
    throw error;
  }
  // Recursive NS queries can follow a CNAME. Its target does not own the
  // customer's DNS zone. Continue up the original name instead.
  try {
    if ((await resolver.resolveCname(hostname)).length > 0) return [];
  } catch (error) {
    if (!noRecord.has(error?.code)) throw error;
  }
  return nameservers;
}

async function readPublicRouting(hostname, resolver, signal) {
  async function records(method) {
    try {
      return await resolver[method](hostname);
    } catch (error) {
      if (noRecord.has(error?.code)) return [];
      throw error;
    }
  }

  try {
    const aliases = await records("resolveCname");
    if (signal.aborted) return { state: "unknown" };
    if (aliases.length) {
      const target = aliases.length === 1 && normalizeDomainHostname(aliases[0]);
      return target && target !== hostname ? { state: "cname", target } : { state: "unknown" };
    }
    const [ipv4, ipv6] = await Promise.all([records("resolve4"), records("resolve6")]);
    if (signal.aborted) return { state: "unknown" };
    return { state: ipv4.length || ipv6.length ? "address" : "missing" };
  } catch {
    return { state: "unknown" };
  }
}

function publicResolver() {
  const resolver = new Resolver({ timeout: 700, tries: 1 });
  resolver.setServers(["1.1.1.1", "8.8.8.8"]);
  return resolver;
}

export function createPublicDnsRoutingCheck({ createResolver = publicResolver } = {}) {
  return async function checkRouting(input, signal) {
    const hostname = normalizeDomainHostname(input);
    if (!hostname || signal.aborted) return { state: "unknown" };
    const resolver = createResolver();
    const cancel = () => resolver.cancel();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      return await readPublicRouting(hostname, resolver, signal);
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  };
}

export function createDomainDnsProviderDetection({ createResolver = publicResolver } = {}) {
  return async function detect(input) {
    const hostname = normalizeDomainHostname(input);
    if (!hostname) return { status: "invalid" };
    const resolver = createResolver();
    const timeout = AbortSignal.timeout(3_500);
    const cancel = () => resolver.cancel();
    timeout.addEventListener("abort", cancel, { once: true });
    try {
      const labels = hostname.split(".");
      for (let i = 0; i < labels.length - 1 && i < 8 && !timeout.aborted; i++) {
        const zone = labels.slice(i).join(".");
        const found = await resolvePublicDelegation(zone, resolver);
        if (timeout.aborted || !Array.isArray(found) || found.length > 16) return { status: "unavailable" };
        if (!found.length) continue;
        const normalized = found.map(normalizeDomainHostname);
        if (normalized.includes(null)) return { status: "unavailable" };
        const nameservers = [...new Set(normalized)].sort();
        const routing = await readPublicRouting(hostname, resolver, timeout);
        for (const [profile, examples] of namecheapProfiles) {
          if (nameservers.length >= 2 && nameservers.every(value => examples.includes(value))) {
            return { status: "detected", hostname, zone, nameservers, provider: "namecheap", profile, routing };
          }
        }
        return { status: "detected", hostname, zone, nameservers, provider: "other", routing };
      }
      return { status: "unavailable" };
    } catch {
      return { status: "unavailable" };
    } finally {
      timeout.removeEventListener("abort", cancel);
    }
  };
}
