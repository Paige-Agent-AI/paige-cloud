import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createPrivatePreviewHostPolicy } from "./private-preview-host-policy.mjs";

const signInPath = "/api/cloud/auth/sign-in";
const deploymentScope = Object.freeze({ organization: "e5e8967a-215f-4716-8daa-3b6346e08c0d", project: "ask-paige",
  application: "ask-paige", environment: "preview" });
const securityHeaders = {
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

const signInPage = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in to Ask PAIGE Preview</title>
<style>
  :root{color-scheme:dark;font:16px/1.5 system-ui;background:#0b1321;color:#e5eaf3}
  body{margin:0;padding:clamp(24px,7vw,96px) 20px}
  main{max-width:380px;margin:auto;padding:24px;border:1px solid #2c3a4c;border-radius:12px;background:#121e30}
  h1{font-size:1.45rem;margin:0 0 6px;letter-spacing:-.02em}p{margin:0 0 17px;color:#bac8dc}
  label{display:block;margin:15px 0 4px}input,button{box-sizing:border-box;width:100%;padding:10px 12px;border-radius:6px;font:inherit}
  input{border:1px solid #4f647f;background:#0a1321;color:inherit}button{margin-top:20px;background:#a4ceff;color:#071425;border:0;font-weight:650;cursor:pointer}
  :focus-visible{outline:2px solid #8fd0ff;outline-offset:3px}a{color:#a4ceff}#message:not(:empty){margin:12px 0;color:#ffd6ac}
</style></head><body><main>
<h1>Ask PAIGE Preview</h1><p>Sign in with your PAIGE account.</p>
<form id="sign-in" method="post">
<label for="email">Email</label><input id="email" type="email" name="email" autocomplete="username" maxlength="254" required>
<label for="password">Password</label><input id="password" type="password" name="password" autocomplete="current-password" maxlength="512" required>
<div id="mfa" hidden><label for="code">Authenticator code</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6"></div>
<button type="submit" disabled>Sign in</button><p id="message" role="status" aria-live="polite"></p>
</form><a href="https://paigecloud.tech/recover">Forgot your password?</a>
</main><script defer src="/preview-sign-in.js"></script></body></html>`;

const signInScript = `
const form = document.querySelector('#sign-in');
const button = form.querySelector('button');
const code = document.querySelector('#code');
const mfa = document.querySelector('#mfa');
const feedback = document.querySelector('#message');
button.disabled = false;
form.addEventListener('submit', async event => {
  event.preventDefault();
  const values = new FormData(form);
  const body = { email: values.get('email'), password: values.get('password') };
  if (!mfa.hidden) body.code = values.get('code');
  button.disabled = true;
  feedback.textContent = '';
  try {
    const response = await fetch('${signInPath}', { method: 'POST', credentials: 'same-origin',
      redirect: 'error', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (response.status === 204) {
      form.reset();
      window.location.replace('/');
      return;
    }
    const problem = await response.json();
    if (response.status === 409 && problem.error === 'authenticator_required') {
      mfa.hidden = false;
      code.required = true;
      code.focus();
      return;
    }
    feedback.textContent = ({ invalid_credentials: 'Check your email and password.', invalid_code: 'Check your authenticator code.',
      preview_access_denied: 'Your PAIGE account does not have access to this Preview.',
      try_again_later: 'Too many attempts. Please try again in a moment.' })[problem.error] || 'Sign-in was unavailable. Please try again.';
  } catch {
    feedback.textContent = 'Sign-in was unavailable. Please try again.';
  } finally {
    button.disabled = false;
  }
});`;

const mediaTypes = new Map([[".html", "text/html; charset=utf-8"], [".js", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"], [".svg", "image/svg+xml"], [".png", "image/png"]]);

export function createAskPreviewSite({ apiId, aliases, readAsset, manifest }) {
  if (!/^[a-z0-9]{10}$/.test(apiId) || typeof readAsset !== "function" || !Array.isArray(manifest) || manifest.length !== 8) {
    throw new Error("The exact private Preview configuration is required");
  }
  const hosts = createPrivatePreviewHostPolicy({ apiId, aliases });
  const assets = new Map();
  for (const { path, bytes, sha256 } of manifest) {
    const type = mediaTypes.get(path.slice(path.lastIndexOf(".")));
    if (!type || !/^(?:assets\/)?[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(path) || assets.has("/" + path)) {
      throw new Error("Unexpected private Preview file");
    }
    const data = readAsset(path);
    if (!Buffer.isBuffer(data) || bytes !== data.length || createHash("sha256").update(data).digest("hex") !== sha256) {
      throw new Error("Private Preview file differs from its build receipt");
    }
    assets.set("/" + path, { data, type });
  }
  if (!assets.has("/index.html")) throw new Error("Private Preview index is required");

  const reply = (statusCode, body = "", type, binary = false) => ({ statusCode,
    headers: { ...securityHeaders, ...(type && { "content-type": type }) }, body, ...(binary && { isBase64Encoded: true }) });

  return async function serve(event) {
    const ctx = event?.requestContext;
    const path = event?.rawPath;
    const method = ctx?.http?.method;
    if (!hosts.hostname(event) ||
        !["GET", "HEAD"].includes(method)) return reply(404);
    if (method === "GET" && path === "/sign-in") return reply(200, signInPage, "text/html; charset=utf-8");
    if (method === "GET" && path === "/preview-sign-in.js") return reply(200, signInScript, "text/javascript; charset=utf-8");
    if (!hosts.authorizes(event, deploymentScope)) return reply(404);
    const file = assets.get(path === "/" ? "/index.html" : path);
    if (!file) return reply(404);
    return method === "HEAD" ? reply(200, "", file.type) : reply(200, file.data.toString("base64"), file.type, true);
  };
}

let site;
export async function handler(event) {
  site ??= createAskPreviewSite({ apiId: process.env.PREVIEW_API_ID,
    aliases: process.env.PRIVATE_PREVIEW_HOST ? [process.env.PRIVATE_PREVIEW_HOST] : [],
    manifest: JSON.parse(readFileSync(new URL("./manifest.json", import.meta.url), "utf8")),
    readAsset: path => readFileSync(new URL(`./dist/${path}`, import.meta.url)) });
  return site(event);
}
