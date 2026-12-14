import { createHash } from "node:crypto";

const maxManifestBytes = 128 * 1024;
const maxAssetBytes = 4 * 1024 * 1024;
const sha256 = /^[a-f0-9]{64}$/;
const type = new Map([
  ["html", "text/html; charset=utf-8"], ["js", "text/javascript; charset=utf-8"], ["css", "text/css; charset=utf-8"],
  ["svg", "image/svg+xml"], ["png", "image/png"], ["jpg", "image/jpeg"], ["webp", "image/webp"],
  ["woff2", "font/woff2"], ["wasm", "application/wasm"],
]);
const matchesDigest = (bytes, expected) => Buffer.isBuffer(bytes) && createHash("sha256").update(bytes).digest("hex") === expected;
const realVersion = value => typeof value === "string" && value.length > 0 && value.length <= 1024 &&
  value !== "null" && !/[\x00-\x20\x7f]/.test(value);

// Release placement supplies approved immutable manifests, using a private
// object reader. Requesters can neither select a bucket nor name a version.
export function createHostedApplicationReader({ releases, readObject }) {
  if (!releases || Object.getPrototypeOf(releases) !== Object.prototype || typeof readObject !== "function") {
    throw new TypeError("An approved hosted release configuration is required");
  }
  const approved = new Map(Object.entries(releases).map(([origin, release]) => {
    if (!release || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(release.bucket) ||
        !sha256.test(release.revision) || !sha256.test(release.manifestSha256) || !realVersion(release.manifestVersion)) {
      throw new TypeError("An exact versioned hosted release is required");
    }
    return [origin, Object.freeze({ ...release })];
  }));
  return async function readHostedApplication({ origin, path, method }) {
    const release = approved.get(origin);
    if (!release || !["GET", "HEAD"].includes(method)) return null;
    if (!/^\/app\/(?:index\.html|assets\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,179})$/.test(path)) return null;
    const contentType = type.get(path.split(".").at(-1));
    if (!contentType || (contentType.startsWith("text/html") && path !== "/app/index.html")) return null;
    const { bucket, revision } = release;
    const key = "protected/releases/" + revision + "/";
    const signal = AbortSignal.timeout(4_000);
    const index = await readObject({ bucket, key: key + "manifest.json", version: release.manifestVersion,
      maximum: maxManifestBytes, signal });
    if (!matchesDigest(index, release.manifestSha256)) throw new Error("Hosted release manifest differs");
    const manifest = JSON.parse(index.toString("utf8"));
    if (manifest.revision !== revision || !manifest.files || Object.getPrototypeOf(manifest.files) !== Object.prototype) {
      throw new Error("Hosted release manifest is invalid");
    }
    const name = path.slice("/app/".length);
    const file = Object.hasOwn(manifest.files, name) ? manifest.files[name] : null;
    if (!file) return null;
    if (!Number.isSafeInteger(file.bytes) || file.bytes < 1 || file.bytes > maxAssetBytes ||
        !sha256.test(file.sha256) || !realVersion(file.version) || signal.aborted) {
      throw new Error("Hosted release file is invalid");
    }
    const bytes = await readObject({ bucket, key: key + name, version: file.version, maximum: file.bytes, signal });
    if (signal.aborted || bytes?.length !== file.bytes || !matchesDigest(bytes, file.sha256)) {
      throw new Error("Hosted release file differs");
    }
    return {
      statusCode: 200,
      headers: {
        "content-type": contentType, "cache-control": "private, no-store", "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
      },
      ...(method === "GET" && { isBase64Encoded: true }),
      body: method === "GET" ? bytes.toString("base64") : "",
    };
  };
}
