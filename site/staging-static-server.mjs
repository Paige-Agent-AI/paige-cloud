// Minimal static server for the existing PAIGE Cloud site in isolated staging.
// It serves only known site files from its own package; no bucket, no secret.
import { readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";

const root = new URL("./", import.meta.url).pathname;
const types = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2",
  ".json": "application/json; charset=utf-8" };
const allowed = /^\/[A-Za-z0-9][A-Za-z0-9._/-]{0,200}$/;
// Staging equivalent of the production edge rewrite (CloudFront function
// paige-cloud-customer-zero-edge-access): every account route serves the same
// hosted account-entry page; the bundled account application routes on
// location.pathname exactly as it does behind the production edge.
const accountPages = new Set(["/sign-in", "/signup", "/verify-email", "/recover",
  "/reset-password", "/account"]);

export const handler = async event => {
  const raw = event?.rawPath ?? "/";
  const path = raw === "/" || raw === "" ? "/index.html" : raw;
  const clean = accountPages.has(path) ? "/account-entry.html" : normalize(path);
  if (!allowed.test(clean) || clean.includes("..")) {
    return { statusCode: 404, headers: { "cache-control": "no-store" }, body: "Not found" };
  }
  try {
    const body = readFileSync(join(root, clean));
    return { statusCode: 200, headers: {
      "content-type": types[extname(clean)] ?? "application/octet-stream",
      "cache-control": "no-store", "x-content-type-options": "nosniff" }, body: body.toString("base64"),
      isBase64Encoded: true };
  } catch {
    return { statusCode: 404, headers: { "cache-control": "no-store" }, body: "Not found" };
  }
};
