import { createHash } from "node:crypto";
import { Resolver } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { createPublicDnsRoutingCheck, normalizeDomainHostname } from "../../../owner-view/aws-accounts/domain-dns-provider.mjs";

const edgeHostname = /^[a-z0-9]{10,32}\.cloudfront\.net$/;
const publicPath = /^\/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*)?$/;

function requestObject(options, signal) {
  return new Promise((resolve, reject) => {
    const request = httpsRequest({ ...options, signal }, resolve);
    request.once("error", reject);
    request.end();
  });
}

async function readAddresses(hostname, signal) {
  const resolver = new Resolver({ timeout: 800, tries: 1 });
  resolver.setServers(["1.1.1.1", "8.8.8.8"]);
  const cancel = () => resolver.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    return await Promise.all([resolver.resolve4(hostname), resolver.resolve6(hostname)].map(async query => {
      try { return await query; } catch (error) {
        if (["ENODATA", "ENOTFOUND"].includes(error?.code)) return [];
        throw error;
      }
    }));
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

// Connect only to the distribution reported by the protected AWS read. Host
// routing and normal certificate verification still use the public name.
export function createProductionWebsiteHttpsObserver({ readRouting = createPublicDnsRoutingCheck(),
  resolveAddresses = readAddresses, request = requestObject } = {}) {
  if ([readRouting, resolveAddresses, request].some(port => typeof port !== "function")) {
    throw new TypeError("Website observation requires DNS and HTTPS reads");
  }
  return async function observePublicFiles({ hostname, distributionHostname, files }, signal) {
    if (!signal || signal.aborted || typeof hostname !== "string" || normalizeDomainHostname(hostname) !== hostname ||
        typeof distributionHostname !== "string" || edgeHostname.exec(distributionHostname)?.[0] !== distributionHostname ||
        !Array.isArray(files) || files.length === 0 || files.some(file => typeof file?.path !== "string" ||
          publicPath.exec(file.path)?.[0] !== file.path || file.path.length > 513 ||
          !Number.isSafeInteger(file.bytes) || file.bytes < 0)) return null;

    async function matchesRouting() {
      const route = await readRouting(hostname, signal);
      if (signal.aborted) return false;
      if (route?.state === "cname") return route.target === distributionHostname;
      if (route?.state !== "address") return false;
      // Apex ALIAS and flattened records return addresses instead of a CNAME.
      const [canonical, edge] = await Promise.all([resolveAddresses(hostname, signal), resolveAddresses(distributionHostname, signal)]);
      return !signal.aborted && canonical.some(family => family.length > 0) &&
        canonical.every((family, index) => family.every(address => edge[index]?.includes(address)));
    }

    try {
      if (!await matchesRouting()) return null;
      const observed = [];
      for (const file of files) {
        if (signal.aborted) return null;
        const response = await request({ hostname: distributionHostname, servername: hostname, path: file.path,
          method: "GET", headers: { host: hostname, "accept-encoding": "identity" }, agent: false, rejectUnauthorized: true }, signal);
        if (response.statusCode !== 200 || ![undefined, "identity"].includes(response.headers["content-encoding"])) {
          response.destroy();
          return null;
        }
        let bytes = 0;
        const hash = createHash("sha256");
        for await (const chunk of response) {
          bytes += chunk.byteLength;
          if (signal.aborted || bytes > file.bytes) {
            response.destroy();
            return null;
          }
          hash.update(chunk);
        }
        if (response.complete !== true || bytes !== file.bytes) return null;
        observed.push({ url: `https://${hostname}${file.path}`, status: 200, bytes, sha256: hash.digest("hex") });
      }
      return await matchesRouting() ? { hostname, files: observed } : null;
    } catch {
      return null;
    }
  };
}
