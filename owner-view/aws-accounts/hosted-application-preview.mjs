import { createHash } from "node:crypto";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const sha256 = /^[a-f0-9]{64}$/;
const gitSha = /^[a-f0-9]{40}$/;
const stableId = /^[1-9][0-9]{0,19}$/;
const opaqueVersion = /^[A-Za-z0-9][A-Za-z0-9_./+=:@-]{0,1023}$/;
const publicFile = /^\/[a-zA-Z0-9_-]+\.(?:png|webp|avif|svg|woff2)$/;
const assetPath = /^\/assets\/[a-zA-Z0-9_-]+\.(?:js|css|png|webp|avif|svg|woff2)$/;
const media = {
  html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8", png: "image/png", webp: "image/webp",
  avif: "image/avif", svg: "image/svg+xml", woff2: "font/woff2",
};
const maxObjectBytes = 4 * 1024 * 1024;
const maxManifestBytes = 64 * 1024;
const scopeFields = ["organization", "project", "application", "environment"];
const validDigest = value => typeof value === "string" && sha256.test(value);

export function isHostedAppRoute(path) {
  if (path === "/") return true;
  if (typeof path !== "string" || path.length > 512 || !path.startsWith("/")) return false;
  const value = path.endsWith("/") ? path.slice(1, -1) : path.slice(1);
  const parts = value.split("/");
  return parts.length <= 16 && parts.every(part => /^[A-Za-z0-9_-]{1,128}$/.test(part));
}

function matchScope(a, b) {
  return a && b && scopeFields.every(field => a[field] === b[field]);
}

function checkedManifest(bytes, release, scope) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > maxManifestBytes || hash(bytes) !== release.manifestDigest) return null;
  try {
    const { revision, repositoryId, scope: declared, routes, files } = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (revision !== release.revision || repositoryId !== release.repositoryId || !matchScope(declared, scope) ||
        !Array.isArray(routes) || routes.length > 40 || !routes.every(path => isHostedAppRoute(path)) ||
        !Array.isArray(files) || files.length > 160) return null;
    const entries = new Map();
    for (const file of files) {
      const { path, sha256: expected, version, bytes: length } = file ?? {};
      if (typeof path !== "string" || (path !== "/index.html" && !assetPath.test(path) && !publicFile.test(path)) ||
          entries.has(path) || !validDigest(expected) || typeof version !== "string" || !opaqueVersion.test(version) ||
          !Number.isSafeInteger(length) || length < 1 || length > maxObjectBytes) return null;
      entries.set(path, Object.freeze({ path, expected, version, length }));
    }
    return entries.has("/index.html") ? { entries, routes: new Set(["/", ...routes]) } : null;
  } catch {
    return null;
  }
}

function unavailable(status) {
  return new Response(null, { status, headers: { "cache-control": "private, no-store" } });
}

// Mount only at a separately approved application origin. The deployed
// Accounts/Trust host verifies the cookie, current scope and exact release.
// Versioned artifact reads are server-owned and confined to that release.
export function createHostedApplicationPreview({ origin, accountsOrigin, scope, resolveServing, readManifest, readObject }) {
  const target = new URL(origin);
  const accounts = new URL(accountsOrigin);
  if (target.protocol !== "https:" || target.origin !== origin || accounts.protocol !== "https:" ||
      accounts.origin !== accountsOrigin || accounts.hostname === target.hostname ||
      !scopeFields.every(field => typeof scope?.[field] === "string" && scope[field]) ||
      typeof resolveServing !== "function" || typeof readManifest !== "function" || typeof readObject !== "function") {
    throw new TypeError("Expected a qualified isolated application origin and protected release ports");
  }
  const approved = Object.freeze(Object.fromEntries(scopeFields.map(field => [field, scope[field]])));
  return async function serve(request) {
    const url = new URL(request.url);
    if (url.origin !== target.origin || !["GET", "HEAD"].includes(request.method)) return unavailable(404);
    if (url.pathname !== "/index.html" && !assetPath.test(url.pathname) && !publicFile.test(url.pathname) && !isHostedAppRoute(url.pathname)) return unavailable(404);

    const current = await resolveServing(request, approved);
    if (!matchScope(current?.scope, approved) || typeof current.sessionId !== "string" || !current.sessionId ||
        typeof current.operationId !== "string" || !current.operationId ||
        typeof current.repositoryId !== "string" || !stableId.test(current.repositoryId) ||
        typeof current.revision !== "string" || !gitSha.test(current.revision) || !validDigest(current.manifestDigest)) return unavailable(404);
    const release = Object.freeze({ scope: approved, sessionId: current.sessionId, operationId: current.operationId,
      repositoryId: current.repositoryId, revision: current.revision, manifestDigest: current.manifestDigest });
    const manifest = checkedManifest(await readManifest(release), release, approved);
    if (!manifest) return unavailable(503);

    const path = manifest.routes.has(url.pathname) ? "/index.html" : url.pathname;
    const entry = manifest.entries.get(path);
    if (!entry) return unavailable(404);
    const bytes = await readObject(release, entry);
    if (!(bytes instanceof Uint8Array) || bytes.byteLength !== entry.length || hash(bytes) !== entry.expected) return unavailable(503);
    const verified = Uint8Array.from(bytes);
    const latest = await resolveServing(request, approved);
    if (!matchScope(latest?.scope, approved) || latest.sessionId !== release.sessionId ||
        latest.operationId !== release.operationId || latest.manifestDigest !== release.manifestDigest ||
        latest.repositoryId !== release.repositoryId || latest.revision !== release.revision) return unavailable(404);
    return new Response(request.method === "HEAD" ? null : verified, {
      headers: {
        "content-type": media[entry.path.split(".").at(-1)],
        "content-length": String(entry.length),
        "cache-control": "private, no-store",
        "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
        "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff",
      },
    });
  };
}
