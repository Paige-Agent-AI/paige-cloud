import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const template = readFileSync(new URL("site-edge.yaml", import.meta.url), "utf8").replaceAll("\r\n", "\n");
const code = template.split("FunctionCode: !Sub\n      - |\n")[1].split("\n      - HasPublicDomain:")[0];
const connectionCode = template.split("EngineeringAgentConnectionAccess:")[1]
  .split("FunctionCode: !Sub |\n")[1].split("\n\n  AccountsRequestPolicy:")[0];
const evaluatorIp = "192.0.2.1";
const externalIps = ["198.51.100.4", "203.0.113.59", "2001:db8::20"];
const signup = "/api/cloud/auth/sign-up";
const workspace = "/mission-control";
const registry = "/api/cloud/v1/organizations/00000000-0000-4000-8000-000000000001/projects";
const settings = `${registry}/platform/applications/independent/environments/development/configuration/revisions/33`;

test("repository delivery and exact GitHub returns require an ordinary account session", () => {
  const fn = handler("route-governed");
  const ip = externalIps[0];
  const delivery = `${registry}/platform/applications/independent/environments/preview/delivery/setup`;
  for (const path of [delivery, "/api/cloud/v1/delivery/github/setup", "/api/cloud/v1/delivery/github/callback"]) {
    assert.equal(request(fn, ip, path).statusCode, 401);
    assert.equal(request(fn, ip, path, "GET", "a.b.c").uri, path);
  }
  assert.equal(request(fn, ip, delivery, "POST", "a.b.c").uri, delivery);
  assert.equal(request(fn, ip, delivery.replace("/preview/", "/production/"), "GET", "a.b.c").statusCode, 404);
  assert.equal(request(fn, ip, "/api/cloud/v1/delivery/github/callback", "POST", "a.b.c").statusCode, 404);
  assert.equal(request(fn, ip, "/api/cloud/v1/delivery/github/other", "GET", "a.b.c").statusCode, 404);
  const webhook = "/api/cloud/v1/delivery/github/webhook";
  assert.equal(request(fn, ip, webhook, "POST").uri, webhook);
  assert.equal(request(fn, ip, webhook, "GET", "a.b.c").statusCode, 404);
  const policy = template.split("  RepositoryGitHubRequestPolicy:\n")[1].split("\n  PreviewReleaseRequestPolicy:")[0];
  assert.match(policy, /QueryStringBehavior: whitelist\s+QueryStrings: \[state, installation_id, setup_action, code, error\]/);
  assert.match(template, /PathPattern: \/api\/cloud\/v1\/delivery\/github\/\*[\s\S]*?OriginRequestPolicyId: !Ref RepositoryGitHubRequestPolicy/);
  assert.match(policy, /Headers: \[Content-Type, X-Hub-Signature-256, X-GitHub-Event, X-GitHub-Delivery\]/);
});

test("public interactive experience serves only static read-only assets", () => {
  const fn = handler("route-governed");
  for (const ip of externalIps) {
    assert.equal(request(fn, ip, "/experience").headers.location.value, "/experience/");
    for (const method of ["GET", "HEAD"]) {
      assert.equal(request(fn, ip, "/experience/", method).uri, "/experience/index.html");
      for (const path of ["index.html", "index.css", "workspace.html", "workspace.css", "workspace.js"]) {
        assert.equal(request(fn, ip, `/experience/${path}`, method).uri, `/experience/${path}`);
      }
      assert.equal(request(fn, ip, "/experience/private.html", method).statusCode, 404);
    }
    assert.equal(request(fn, ip, "/experience/workspace.html", "POST", "a.b.c").statusCode, 403);
    assert.equal(request(fn, ip, workspace).statusCode, 303);
    assert.equal(request(fn, ip, registry).statusCode, 401);
    for (const rollback of ["evaluator-only", "marketing-public"]) {
      assert.equal(request(handler(rollback), ip, "/experience/").statusCode, 403);
    }
  }
});

test("sample responses have their own policy and cannot send form or network requests", () => {
  const policy = template.split("  ExperienceSecurity:\n")[1].split("  WebsitePolicy:")[0];
  assert.match(policy, /script-src 'self'; style-src 'self' 'unsafe-inline'/);
  assert.match(policy, /connect-src 'none'; form-action 'none'/);
  assert.match(policy, /X-Robots-Tag/);
  assert.match(template, /PathPattern: \/experience\/\*[\s\S]*?ResponseHeadersPolicyId: !Ref ExperienceSecurity/);
  assert.doesNotMatch(template.split("  BrowserSecurity:\n")[1].split("  ExperienceSecurity:")[0], /'unsafe-inline'/);
});

function handler(mode, certificate = "", privatePreview = "false", folioRelease = "") {
  const functionCode = code.replaceAll("${EvaluatorIp}", evaluatorIp)
    .replaceAll("${SiteAccessMode}", mode)
    .replaceAll("${HasPublicDomain}", String(Boolean(certificate)))
    .replaceAll("${PrivatePreviewDelivery}", privatePreview)
    .replaceAll("${FolioWebsiteRevision}", folioRelease);
  return runInNewContext(functionCode + "\nhandler");
}

test("production delivery admits signed-in inspection and rollback without a direct publish route", () => {
  const production = template.split("  ProductionDeliveryAccess:\n")[1]
    .split("FunctionCode: !Sub\n      - |\n")[1].split("\n      - HasPublicDomain:")[0];
  assert.ok(Buffer.byteLength(production) < 10_000);
  const fn = runInNewContext(production.replaceAll("${HasPublicDomain}", "true") + "\nhandler");
  const path = `${registry}/platform/applications/store/environments/production/deployments`;
  for (const ip of externalIps) {
    assert.equal(request(fn, ip, path + "/lifecycle").statusCode, 401);
    assert.equal(request(fn, ip, path + "/lifecycle", "POST").statusCode, 401);
    assert.equal(request(fn, ip, path + "/lifecycle", "GET", "a.b.c").uri, path + "/lifecycle");
    assert.equal(request(fn, ip, path + "/lifecycle", "POST", "a.b.c").uri, path + "/lifecycle");
    assert.equal(request(fn, ip, path + "/00000000-0000-4000-8000-000000000001", "POST", "a.b.c").statusCode, 404);
  }
  assert.equal(request(fn, externalIps[0], path, "GET", "a.b.c", "www.paigecloud.tech").statusCode, 403);
  assert.match(template, /ProductionDeliveryEnabled\s+- PathPattern: \/api\/cloud\/v1\/organizations\/\*\/projects\/\*\/applications\/\*\/environments\/production\/deployments\*/);
});

test("the public Folio release serves a bounded static workspace without Cloud account authority", () => {
  const revision = "a".repeat(64);
  const certificate = "arn:aws:acm:us-east-1:000000000000:certificate/00000000-0000-0000-0000-000000000001";
  const fn = handler("route-governed", certificate, "true", revision);
  const ip = externalIps[0];
  for (const path of ["/folio", "/folio/"]) {
    assert.equal(request(fn, ip, path).headers.location.value, "/folio/files/");
  }
  for (const app of ["files", "present"]) {
    const path = `/folio/${app}`;
    assert.equal(request(fn, ip, path).headers.location.value, `${path}/`);
    for (const method of ["GET", "HEAD"]) {
      assert.equal(request(fn, ip, `${path}/`, method).uri, `${path}/index.html`);
    }
  }
  for (const relative of [
    "files/workspace.html", "present/studio.html", "present/room.html",
    "assets/cover.webp", "assets/folio.css", "assets/folio.js",
    "files/visuals.html", "present/visuals.html", "experience/index.html", "assets/visuals.css", "assets/experience.js"
  ]) {
    for (const method of ["GET", "HEAD"]) {
      const path = `/folio/${relative}`;
      assert.equal(request(fn, ip, path, method).uri, path);
    }
  }
  for (const path of ["/folio/private.html", "/folio/files/.env", "/folio/assets/../index.html", "/folio/assets/key.json", "/folio/files/other.html"]) {
    assert.equal(request(fn, ip, path).statusCode, 404);
  }
  assert.equal(request(fn, ip, "/folio/files/", "POST", "a.b.c").statusCode, 403);
  assert.equal(request(fn, ip, "/folio/experience/index.html", "POST", "a.b.c").statusCode, 403);
  const onAlias = (path, query) => request(fn, ip, path, "GET", undefined, "www.paigecloud.tech", query)
    .headers.location.value;
  for (const app of ["files", "present"]) {
    assert.equal(onAlias("/folio/experience/index.html", { app: { value: app }, private: { value: "ignored" } }),
      `https://paigecloud.tech/folio/experience/index.html?app=${app}`);
  }
  assert.equal(onAlias("/folio/experience/index.html", { app: { value: "other" } }),
    "https://paigecloud.tech/folio/experience/index.html");
  assert.equal(onAlias("/folio/files/visuals.html", { app: { value: "present" } }),
    "https://paigecloud.tech/folio/files/visuals.html");
  assert.equal(request(fn, ip, "/folio/present/room.html", "GET", undefined, "www.paigecloud.tech", {
    edition: { value: "pinned" }, version: { value: "v13" }, title: { value: "Quarter+4%26Costs" }, extra: { value: "ignored" }
  }).headers.location.value, "https://paigecloud.tech/folio/present/room.html?version=v13&edition=pinned&title=Quarter+4%26Costs");
  assert.equal(request(fn, ip, "/folio/present", "GET", undefined, "paigecloud.tech", {
    edition: { value: "sample" }, title: { value: "invalid#fragment" }
  }).headers.location.value, "/folio/present/?edition=sample");
  assert.equal(request(fn, ip, workspace).statusCode, 303);
  assert.equal(request(fn, ip, registry).statusCode, 401);
  assert.equal(request(handler("route-governed", certificate), ip, "/folio/").statusCode, 404);
  assert.equal(request(handler("route-governed", "", "true", revision), ip, "/folio/").statusCode, 404);
  assert.equal(request(handler("marketing-public", certificate, "true", revision), ip, "/folio/").statusCode, 404);
  const policy = template.split("  FolioWebsiteSecurity:\n")[1].split("\n  WebsitePolicy:")[0];
  assert.match(policy, /sandbox allow-scripts allow-forms; default-src 'none'/);
  assert.doesNotMatch(policy, /allow-same-origin/);
  assert.match(policy, /connect-src 'none'; form-action 'none'/);
  assert.match(template, /PathPattern: \/folio\/\*\n\s+TargetOriginId: folio-website[\s\S]*?ResponseHeadersPolicyId: !Ref FolioWebsiteSecurity/);
});

test("the interpolated viewer request function stays within the CloudFront size limit", () => {
  for (const source of [code, connectionCode]) {
    const candidate = source.replace(/^ {8}/gm, "")
      .replaceAll("${EvaluatorIp}", "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff")
      .replaceAll("${SiteAccessMode}", "route-governed")
      .replaceAll("${HasPublicDomain}", "false")
      .replaceAll("${PublicCertificateArn}", "arn:aws:acm:us-east-1:000000000000:certificate/00000000-0000-0000-0000-000000000001")
      .replaceAll("${PrivatePreviewDelivery}", "false")
      .replaceAll("${FolioWebsiteRevision}", "a".repeat(64))
      .replaceAll("${EngineeringAgentRenewalEnabled}", "false")
      .replaceAll("${EngineeringAgentConnectionsEnabled}", "false");
    assert.doesNotMatch(candidate, /\$\{[A-Za-z0-9]+\}/);
    const bytes = Buffer.byteLength(candidate);
    assert.ok(bytes < 10_000, `Interpolated code size is ${bytes} bytes`);
  }
});
test("private Preview is opt-in and routes only the exact authenticated surface", () => {
  const path = `${registry}/platform/applications/design/environments/preview/private-preview`;
  const ip = externalIps[0];
  assert.equal(request(handler("route-governed"), ip, path, "GET", "a.b.c").statusCode, 404);
  const enabled = handler("route-governed", "", "true");
  const review = path + "/review/00000000-0000-4000-8000-000000000001";
  assert.equal(request(enabled, ip, path + "/content").statusCode, 401);
  assert.equal(request(enabled, ip, review).statusCode, 401);
  assert.equal(request(enabled, ip, review, "GET", "a.b.c").uri, review);
  assert.equal(request(enabled, ip, review, "POST", "a.b.c").statusCode, 404);
  assert.equal(request(enabled, ip, path, "POST", "a.b.c").uri, path);
  assert.equal(request(enabled, ip, path + "/content", "GET", "a.b.c").uri, path + "/content");
  assert.equal(request(enabled, ip, path + "/content", "POST", "a.b.c").statusCode, 404);
  const check = path + "/check";
  assert.equal(request(handler("route-governed"), ip, check, "GET", "a.b.c").statusCode, 404);
  assert.equal(request(enabled, ip, check).statusCode, 401);
  assert.equal(request(enabled, ip, check, "GET", "a.b.c").uri, check);
  assert.equal(request(enabled, ip, check, "POST", "a.b.c").statusCode, 404);
  assert.equal(request(enabled, ip, check, "HEAD", "a.b.c").statusCode, 404);
  assert.equal(request(enabled, ip, check, "GET", undefined, "paigecloud.tech", {}, {"x-paige-preview-assertion": {value: "assertion"}}).statusCode, 401);
  assert.equal(request(enabled, ip, path.replace("/environments/preview/", "/environments/production/"), "GET", "a.b.c").statusCode, 404);
  const contentPolicy = template.split("  PrivatePreviewSecurity:\n")[1].split("\n  Edge:")[0];
  assert.match(contentPolicy, /sandbox allow-scripts; default-src 'none'/);
  assert.doesNotMatch(contentPolicy, /allow-same-origin|allow-forms/);
  assert.match(template, /PathPattern: .*private-preview\/content\n\s+TargetOriginId: accounts/);
  assert.match(template, /PathPattern: .*private-preview\/review\/\*\n\s+TargetOriginId: accounts[\s\S]*?ResponseHeadersPolicyId: !Ref PrivatePreviewSecurity/);
});

function request(fn, ip, uri, method = "GET", token, host = "paigecloud.tech", querystring = {}, extraHeaders = {}) {
  return fn({ viewer: { ip }, request: { uri, method,
    querystring,
    headers: { host: { value: host }, "x-paige-viewer-ip": { value: "192.0.2.99" }, ...extraHeaders },
    cookies: token ? { "__Host-paige_cloud_session": { value: token } } : {}
  } });
}

test("edge forwards the Preview agent assertion only on the release surface", () => {
  const path = `${registry}/platform/applications/design/environments/preview/private-preview`;
  const fn = handler("route-governed", "", "true");
  const ip = externalIps[0];
  const headers = { "x-paige-preview-assertion": { value: "signed-at-origin" } };
  for (const method of ["GET", "POST"]) assert.equal(request(fn, ip, path, method, null, "paigecloud.tech", {}, headers).uri, path);
  assert.equal(request(fn, ip, path + "/content", "GET", null, "paigecloud.tech", {}, headers).statusCode, 401);
  assert.equal(request(fn, ip, `${registry}/platform/applications`, "GET", null, "paigecloud.tech", {}, headers).statusCode, 401);
  const requestPolicy = template.split("  PreviewReleaseRequestPolicy:\n")[1].split("\n  BrowserSecurity:")[0];
  assert.match(requestPolicy, /Headers: \[Origin, Content-Type, X-Paige-Preview-Assertion\]/);
  assert.match(template, /PathPattern: .*private-preview\n(?:.|\n){0,430}OriginRequestPolicyId: !Ref PreviewReleaseRequestPolicy/);
});

test("custom domain sign-in is canonical and alternate hosts cannot submit account requests", () => {
  const fn = handler("route-governed", "arn:aws:acm:us-east-1:000000000000:certificate/00000000-0000-0000-0000-000000000001");
  const ip = externalIps[0];
  for (const host of ["www.paigecloud.tech", "example.cloudfront.net"]) {
    const redirect = request(fn, ip, "/sign-in", "GET", undefined, host);
    assert.equal(redirect.statusCode, 307);
    assert.equal(redirect.headers.location.value, "https://paigecloud.tech/sign-in");
    assert.equal(request(fn, ip, signup, "POST", undefined, host).statusCode, 403);
    assert.equal(request(fn, ip, "/api/cloud/auth/account", "GET", "a.b.c", host).statusCode, 403);
  }
  assert.equal(request(fn, ip, "/sign-in", "GET", undefined, "www.paigecloud.tech",
    { from: { value: "footer-sign-in" } }).headers.location.value, "https://paigecloud.tech/sign-in?from=footer-sign-in");
  assert.equal(request(fn, ip, "/sign-in", "GET", undefined, "www.paigecloud.tech",
    { from: { value: "external" } }).headers.location.value, "https://paigecloud.tech/sign-in");
  assert.equal(request(fn, ip, "/sign-in").uri, "/account-entry.html");
  assert.equal(request(fn, ip, workspace).headers.location.value, "/sign-in");
  assert.equal(request(handler("evaluator-only"), evaluatorIp, "/sign-in", "GET", undefined,
    "example.cloudfront.net").uri, "/account-entry.html");
});

test("the rollback configuration preserves the evaluator and blocks external access", () => {
  const fn = handler("evaluator-only");
  assert.equal(request(fn, evaluatorIp, "/sign-in").uri, "/account-entry.html");
  assert.equal(request(fn, evaluatorIp, workspace, "GET", "a.b.c").uri, workspace);
  for (const path of ["/", "/sign-in", "/signup", workspace, signup, registry]) {
    assert.equal(request(fn, externalIps[0], path).statusCode, 403);
  }
});

test("marketing assets and the complete account entry flow accept any viewer network", () => {
  const fn = handler("route-governed");
  for (const ip of externalIps) {
    for (const path of ["/", "/index.html", "/site.css", "/site.js", "/favicon.ico", "/favicon.svg",
      "/account.css", "/account.js", "/instrument-sans.woff2", "/cloud-bracket.svg"]) {
      assert.equal(request(fn, ip, path).uri, path);
    }
    for (const path of ["/sign-in", "/signup", "/verify-email", "/recover", "/reset-password"]) {
      assert.equal(request(fn, ip, path).uri, "/account-entry.html");
    }
    for (const path of [signup, "/api/cloud/auth/verify-email", "/api/cloud/auth/resend-code",
      "/api/cloud/auth/sign-in", "/api/cloud/auth/recover", "/api/cloud/auth/reset-password"]) {
      const admitted = request(fn, ip, path, "POST");
      assert.equal(admitted.uri, path);
      assert.equal(admitted.headers["x-paige-viewer-ip"].value, ip);
    }
  }
});

test("public marketing works without opening the private account pilot", () => {
  const fn = handler("marketing-public");
  for (const ip of externalIps) {
    for (const path of ["/", "/index.html", "/site.css", "/site.js", "/favicon.ico", "/favicon.svg",
      "/cloud-bracket.svg", "/instrument-sans.woff2"]) {
      for (const method of ["GET", "HEAD"]) assert.equal(request(fn, ip, path, method).uri, path);
    }
    for (const path of ["/account", "/sign-in", "/signup", "/verify-email", "/recover", "/reset-password",
      "/account-entry.html", workspace, "/platform-operator", "/api/cloud/auth/account", registry, settings]) {
      const denied = request(fn, ip, path, "GET", "a.b.c");
      assert.equal(denied.statusCode, 403);
      assert.equal(denied.headers["cache-control"].value, "no-store");
    }
    for (const path of ["/", signup, "/api/cloud/auth/sign-in", "/api/cloud/auth/recover", registry]) {
      assert.equal(request(fn, ip, path, "POST").statusCode, 403);
    }
    assert.equal(request(fn, ip, "/sign-in", "HEAD").body, undefined);
  }
  assert.equal(request(fn, evaluatorIp, "/sign-in").uri, "/account-entry.html");
  assert.equal(request(fn, evaluatorIp, workspace, "GET", "a.b.c").uri, workspace);
  assert.equal(request(fn, evaluatorIp, signup, "POST").uri, signup);
});

test("workspace and data API still depend on the origin session and authority", () => {
  const fn = handler("route-governed");
  const ip = externalIps[0];
  assert.equal(request(fn, ip, workspace).headers.location.value, "/sign-in");
  assert.equal(request(fn, ip, "/account", "GET", "bad-cookie").statusCode, 303);
  assert.equal(request(fn, ip, workspace, "GET", "a.b.c").uri, workspace);
  for (const path of ["/api/cloud/auth/account", registry, settings]) {
    assert.equal(request(fn, ip, path).statusCode, 401);
    assert.equal(request(fn, ip, path, "GET", "a.b.c").uri, path);
  }
  for (const path of ["/platform-operator", "/api/cloud/v1/platform-operator", "/account-entry.html",
    "/DESIGN.md", "/%73ign-in", "/api/cloud/auth/../v1", "/api/cloud/auth/unknown"]) {
    const denied = request(fn, ip, path, "GET", "a.b.c");
    assert.equal(denied.statusCode, 404);
    assert.equal(denied.headers["cache-control"].value, "no-store");
    assert.equal(denied.headers["x-content-type-options"].value, "nosniff");
    assert.match(denied.headers["content-type"].value, path.startsWith("/api/") ? /^application\/json/ : /^text\/html/);
  }
  assert.equal(request(fn, ip, "/missing", "HEAD").body, undefined);
});

test("published versions use the protected uncached workload route", () => {
  const route = registry + "/platform/applications/independent/environments/development/published-releases";
  const governed = handler("route-governed");
  assert.equal(request(governed, externalIps[0], route, "POST").statusCode, 401);
  assert.equal(request(governed, externalIps[0], route, "POST", "a.b.c").uri, route);
  assert.equal(request(governed, externalIps[0], route + "/revisions/4", "POST", "a.b.c").statusCode, 404);
  assert.equal(request(handler("marketing-public"), externalIps[0], route, "POST", "a.b.c").statusCode, 403);
});

test("repository binding is protected by the workspace account route", () => {
  const route = registry + "/platform/applications/independent/environments/development/repository-binding";
  const governed = handler("route-governed");
  assert.equal(request(governed, externalIps[0], route).statusCode, 401);
  assert.equal(request(governed, externalIps[0], route, "GET", "a.b.c").uri, route);
  assert.equal(request(governed, externalIps[0], route + "/revisions/1", "GET", "a.b.c").statusCode, 404);
  assert.equal(request(handler("marketing-public"), externalIps[0], route, "GET", "a.b.c").statusCode, 403);
});

test("HTTPS status is a signed-in production read", () => {
  const route = `${registry}/platform/applications/independent/environments/production/https-status`;
  const governed = handler("route-governed");
  const ip = externalIps[0];
  assert.equal(request(governed, ip, route).statusCode, 401);
  assert.equal(request(governed, ip, route, "GET", "a.b.c").uri, route);
  assert.equal(request(governed, ip, route, "POST", "a.b.c").statusCode, 404);
  assert.equal(request(governed, ip, route.replace("/production/", "/development/"), "GET", "a.b.c").statusCode, 404);
  assert.equal(request(governed, ip, `${route}/revisions/1`, "GET", "a.b.c").statusCode, 404);
});

test("developer discovery uses the protected account origin in route-governed mode", () => {
  const path = "/api/cloud/v1/developer/capabilities";
  const governed = handler("route-governed");
  assert.equal(request(governed, externalIps[0], path).statusCode, 401);
  assert.equal(request(governed, externalIps[0], path, "GET", "a.b.c").uri, path);
  assert.equal(request(governed, externalIps[0], path, "POST", "a.b.c").statusCode, 404);
  assert.equal(request(handler("marketing-public"), externalIps[0], path, "GET", "a.b.c").statusCode, 403);
});

test("source admission preparation admits only the exact signed-in preparation route", () => {
  const route = registry + "/platform/applications/independent/environments/development/source-admission/prepare";
  const governed = handler("route-governed");
  const ip = externalIps[0];
  assert.equal(request(governed, ip, route, "POST").statusCode, 401);
  assert.equal(request(governed, ip, route, "POST", "a.b.c").uri, route);
  assert.equal(request(governed, ip, route, "GET", "a.b.c").statusCode, 404);
  assert.equal(request(governed, ip, route + "/revisions/1", "POST", "a.b.c").statusCode, 404);
  const headers = { "x-paige-engineering-agent": { value: "read-only-fixture" } };
  assert.equal(request(governed, ip, route, "POST", null, "paigecloud.tech", {}, headers).statusCode, 401);
  assert.equal(request(handler("marketing-public"), ip, route, "POST", "a.b.c").statusCode, 403);
});

test("environment service catalog stays behind account ingress", () => {
  const route = registry + "/platform/applications/independent/environments/development/services";
  const governed = handler("route-governed");
  const ip = externalIps[0];
  assert.equal(request(governed, ip, route).statusCode, 401);
  assert.equal(request(governed, ip, route, "GET", "a.b.c").uri, route);
  assert.equal(request(governed, ip, route + "/revisions/1", "GET", "a.b.c").statusCode, 404);
  assert.equal(request(governed, ip, registry + "/platform/services", "GET", "a.b.c").statusCode, 404);
  assert.equal(request(governed, ip, route, "POST", "a.b.c").statusCode, 404);
  assert.equal(request(handler("marketing-public"), ip, route, "GET", "a.b.c").statusCode, 403);
});

test("Engineering Agent ingress admits credentials only for a scoped catalog read", () => {
  const base = registry + "/platform/applications/independent/environments/development";
  const site = handler("route-governed");
  const ip = externalIps[0];
  const headers = { "x-paige-engineering-agent": { value: "credential-only-for-origin" } };
  const agent = (path, method = "GET") => request(site, ip, base + path, method, null, "paigecloud.tech", {}, headers);
  assert.equal(agent("/services").uri, base + "/services");
  assert.equal(agent("/services", "POST").statusCode, 404);
  assert.equal(agent("/repository-binding").statusCode, 401);
  assert.equal(agent("/engineering-agents", "POST").statusCode, 401);
  assert.equal(request(site, ip, base + "/engineering-agents", "POST", "a.b.c").uri, base + "/engineering-agents");
  const grant = base + "/engineering-agents/00000000-0000-4000-8000-000000000002";
  assert.equal(request(site, ip, grant, "DELETE", "a.b.c").uri, grant);
});

test("renewal ingress opens only the exact owner and Agent operations when enabled", () => {
  const url = registry + "/platform/applications/independent/environments/development/engineering-agent-connections";
  const connection = url + "/00000000-0000-4000-8000-000000000002";
  const token = connection + "/token";
  const denied = connectionHandler("route-governed");
  const open = connectionHandler("route-governed", "true", "test-certificate");
  const viewer = externalIps[0];
  assert.equal(request(denied, viewer, url, "POST", "a.b.c").statusCode, 404);
  assert.equal(request(denied, viewer, token, "POST").statusCode, 404);
  assert.equal(request(open, viewer, url, "POST").statusCode, 401);
  assert.equal(request(open, viewer, url, "POST", "a.b.c").uri, url);
  assert.equal(request(open, viewer, url, "GET").statusCode, 401);
  assert.equal(request(open, viewer, url, "GET", "a.b.c").uri, url);
  assert.equal(request(open, viewer, connection, "DELETE").statusCode, 401);
  assert.equal(request(open, viewer, connection, "DELETE", "a.b.c").uri, connection);
  assert.equal(request(open, viewer, token, "POST").uri, token);
  const paused = connectionHandler("route-governed", "false", "", "true");
  assert.equal(request(paused, viewer, url, "GET", "a.b.c").uri, url);
  assert.equal(request(paused, viewer, connection, "DELETE", "a.b.c").uri, connection);
  assert.equal(request(paused, viewer, url, "POST", "a.b.c").statusCode, 404);
  assert.equal(request(paused, viewer, token, "POST").statusCode, 404);
  assert.equal(request(open, viewer, token, "POST", "a.b.c").statusCode, 401);
  for (const name of ["origin", "x-paige-engineering-agent", "x-paige-preview-assertion"]) {
    assert.equal(request(open, viewer, token, "POST", undefined, "paigecloud.tech", {},
      { [name]: { value: "synthetic-mixed-credential" } }).statusCode, 401);
  }
  for (const [path, method] of [[url, "PUT"], [connection, "GET"], [connection, "POST"], [token, "DELETE"], [token + "/nested", "POST"],
    [url + "/" + "-".repeat(36) + "/token", "POST"]]) {
    assert.equal(request(open, viewer, path, method).statusCode, 404);
  }
  assert.equal(request(connectionHandler("marketing-public", "true"), viewer, token, "POST").statusCode, 403);
  assert.equal(request(open, viewer, token, "POST", undefined, "alternate.example").statusCode, 403);
  const rejected = request(denied, viewer, token, "POST");
  assert.equal(rejected.headers["cache-control"].value, "no-store");
  assert.equal(request(open, viewer, token, "POST").headers["x-paige-viewer-ip"].value, viewer);
  assert.equal(request(handler("route-governed"), viewer, token, "POST").statusCode, 404);
});

function connectionHandler(mode, enabled = "false", certificate = "", management = enabled) {
  const functionCode = connectionCode.replaceAll("${EvaluatorIp}", evaluatorIp)
    .replaceAll("${SiteAccessMode}", mode)
    .replaceAll("${PublicCertificateArn}", certificate)
    .replaceAll("${EngineeringAgentRenewalEnabled}", enabled)
    .replaceAll("${EngineeringAgentConnectionsEnabled}", management);
  return runInNewContext(functionCode + "\nhandler");
}

test("connection ingress uses the uncached protected Accounts origin and is off by default", () => {
  const accounts = readFileSync(new URL("accounts.yaml", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  for (const source of [template, accounts]) {
    assert.match(source, /EngineeringAgentRenewalEnabled:\n    Type: String\n    Default: 'false'/);
  }
  assert.match(accounts, /CLOUD_ENGINEERING_AGENT_RENEWAL_ENABLED: !Ref EngineeringAgentRenewalEnabled/);
  assert.match(accounts, /ConnectionsRequireEngineeringAgents:[\s\S]*?Assert: !Equals \[!Ref EngineeringAgentsEnabled, 'true'\]/);
  assert.match(accounts, /RenewalRequiresEngineeringAgents:[\s\S]*?Assert: !Equals \[!Ref EngineeringAgentConnectionsEnabled, 'true'\]/);
  const path = "PathPattern: /api/cloud/v1/organizations/*/projects/*/applications/*/environments/*/engineering-agent-connections*";
  const specific = template.indexOf(path);
  const fallback = template.indexOf("PathPattern: /api/cloud/v1/*");
  assert.ok(specific >= 0 && specific < fallback);
  const behavior = template.slice(specific, fallback);
  assert.match(behavior, /TargetOriginId: accounts/);
  assert.match(behavior, /ViewerProtocolPolicy: https-only/);
  assert.match(behavior, /CachePolicyId: 4135ea2d-6df8-44a3-9df3-4b5a84be39ad/);
  assert.match(behavior, /OriginRequestPolicyId: !Ref EngineeringAgentConnectionRequestPolicy/);
  const policy = template.split("  EngineeringAgentConnectionRequestPolicy:\n")[1].split("  PreviewReleaseRequestPolicy:")[0];
  assert.match(policy, /QueryStringBehavior: whitelist\n\s+QueryStrings: \[after\]/);
  assert.match(behavior, /FunctionARN: !GetAtt EngineeringAgentConnectionAccess.FunctionARN/);
});
