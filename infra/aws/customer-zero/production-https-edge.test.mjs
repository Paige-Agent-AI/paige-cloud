import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { readHostedAccountAssets } from "./production-hosted-account-assets.mjs";

const template = readFileSync(new URL("production-https-edge.yaml", import.meta.url), "utf8").replaceAll("\r\n", "\n");
const customer = "shop.customer.example";

function createViewer({ resource = "HostedAccess", mode = "live", viewerIp = "", expiresAt = "0", clock = Date.now,
  enrollmentRevision = "", linkEnrollment = false, browserDigest = "",
  selectRequestOriginById = () => assert.fail("unexpected origin override") } = {}) {
  const functionCode = template.split("\n  " + resource + ":\n")[1].split(/\n  [A-Za-z]+:\n/)[0]
    .split("FunctionCode: !Sub |\n")[1];
  const code = functionCode.replaceAll("${CustomerHostname}", customer).replaceAll("${TrafficMode}", mode)
    .replaceAll("${VerificationViewerIp}", viewerIp).replaceAll("${VerificationExpiresAt}", String(expiresAt))
    .replaceAll("${VerificationEnrollmentReleaseRevision}", enrollmentRevision)
    .replaceAll("${HostedLinkEnrollment}", String(linkEnrollment))
    .replaceAll("${VerificationBrowserDigest}", browserDigest)
    .replace("import cf from 'cloudfront';", "").replace("import crypto from 'crypto';", "");
  return runInNewContext(code + "\nhandler", { Date: { now: clock }, crypto, cf: { selectRequestOriginById } });
}

const handle = createViewer();

test("one private browser can verify email-link enrollment across both address families", () => {
  const value = "a3".repeat(32);
  const browserDigest = crypto.createHash("sha256").update(value).digest("hex");
  const expiresAt = 1_797_139_200_000;
  let now = expiresAt - 10_000;
  const selectors = [];
  const options = { mode: "verification", browserDigest, expiresAt, clock: () => now,
    enrollmentRevision: "b".repeat(64), linkEnrollment: true };
  const accountViewer = createViewer(options);
  const publicViewer = createViewer({ ...options, resource: "HostAccess", selectRequestOriginById: id => selectors.push(id) });
  function invoke(viewer, uri, { method = "GET", ip = "192.0.2.12", host = customer, cookie = { value } } = {}) {
    return viewer({ viewer: { ip }, request: { uri, method, headers: { host: { value: host } },
      cookies: { ...(cookie && { "__Host-paige_enrollment_window": cookie }), "__Host-paige_cloud_session": { value: "fixture" } } } });
  }
  for (const ip of ["192.0.2.12", "2001:db8::12"]) {
    assert.equal(invoke(accountViewer, "/signup", { ip }).uri, "/signup.html");
    assert.equal(invoke(accountViewer, "/verify-email", { ip }).uri, "/verify-email.html");
    for (const action of ["register", "register/complete", "sign-in", "sign-out"]) {
      const result = invoke(accountViewer, "/api/cloud/auth/" + action, { method: "POST", ip });
      assert.equal(result.headers["x-paige-viewer-ip"].value, ip);
      assert.equal(result.cookies["__Host-paige_enrollment_window"], undefined);
      assert.equal(result.cookies["__Host-paige_cloud_session"].value, "fixture");
    }
    assert.equal(invoke(publicViewer, "/", { ip }).uri, "/index.html");
    assert.equal(invoke(publicViewer, "/", { ip }).cookies["__Host-paige_enrollment_window"], undefined);
  }
  for (const cookie of [null, { value: "b2".repeat(32) }, { value, multiValue: [{ value }, { value: "different" }] }]) {
    assert.equal(invoke(accountViewer, "/signup", { cookie }).statusCode, 404);
    assert.equal(invoke(publicViewer, "/", { cookie }).uri, "/");
  }
  assert.deepEqual(selectors, Array(4).fill("verification-enrollment-release"));
  assert.equal(invoke(accountViewer, "/signup", { host: "elsewhere.example.com" }).statusCode, 404);
  for (const action of ["register/resend", "recover", "sign-up"]) {
    assert.equal(invoke(accountViewer, "/api/cloud/auth/" + action, { method: "POST" }).statusCode, 404);
  }
  assert.equal(invoke(accountViewer, "/api/ask/v1/events").statusCode, 404);
  now = expiresAt;
  assert.equal(invoke(accountViewer, "/signup").statusCode, 404);
  assert.equal(invoke(publicViewer, "/").uri, "/");
});

test("public link enrollment uses the exact host and both viewer address families", () => {
  const link = createViewer({ linkEnrollment: true });
  const invoke = (viewer, action, { method = "POST", querystring = {}, host = customer, ip = "192.0.2.12" } = {}) =>
    viewer({ viewer: { ip }, request: { method, uri: "/api/cloud/auth/" + action, querystring,
      headers: { host: { value: host }, "x-paige-viewer-ip": { value: "forged" } } } });
  for (const action of ["register", "register/resend", "register/complete"]) {
    for (const ip of ["192.0.2.12", "2001:db8::12"]) {
      assert.equal(invoke(link, action, { ip }).headers["x-paige-viewer-ip"].value, ip);
    }
    assert.equal(invoke(handle, action).statusCode, 404);
    assert.equal(invoke(link, action, { method: "GET" }).statusCode, 404);
    assert.equal(invoke(link, action, { host: "other.customer.example" }).statusCode, 404);
    assert.equal(invoke(link, action, { querystring: { unexpected: { value: "value" } } }).statusCode, 404);
  }
  for (const action of ["sign-up", "verify-email", "resend-code"]) assert.equal(invoke(link, action).statusCode, 404);
  for (const action of ["sign-in", "sign-out", "recover", "reset-password"]) assert.equal(invoke(link, action).uri, "/api/cloud/auth/" + action);
  const page = (viewer, uri, method = "GET") => viewer({
    viewer: { ip: "2001:db8::12" }, request: { method, uri, headers: { host: { value: customer } } }
  });
  const site = createViewer({ resource: "HostAccess", linkEnrollment: true });
  for (const path of ["/signup", "/verify-email"]) {
    assert.equal(page(link, path).uri, path + ".html");
    assert.equal(page(link, path, "HEAD").uri, path + ".html");
    assert.equal(page(handle, path).uri, "/account-entry.html");
    assert.equal(page(site, path + ".html").statusCode, 404);
    assert.match(template.split("PathPattern: " + path + "\n")[1].split("- PathPattern:")[0],
      /TargetOriginId: !If \[HasLinkEnrollment, !If \[HasVerificationEnrollmentRelease, verification-enrollment-release, release\], hosted-account-assets\]/);
  }
  assert.equal(page(link, "/sign-in").uri, "/account-entry.html");
  assert.equal(page(link, "/account-enrollment.mjs").uri, "/account-enrollment.mjs");
  assert.equal(page(site, "/account-enrollment.mjs").statusCode, 404);
  assert.match(template, /PathPattern: \/account-enrollment\.mjs[\s\S]*?ResponseHeadersPolicyId: !Ref HostedEnrollmentHeaders/);
  assert.match(template, /ReferrerPolicy: no-referrer/);
});

test("a distribution only serves the hostname assigned to its application environment", () => {
  const publicViewer = createViewer({ resource: "HostAccess" });
  const valid = { headers: { host: { value: customer.toUpperCase() } } };
  assert.equal(publicViewer({ request: valid }), valid);

  for (const host of [null, {}, { value: "edge.cloudfront.net" }, { value: customer + ".outside.example" },
    { value: "other.customer.example" }]) {
    assert.equal(publicViewer({ request: { headers: { host } } }).statusCode, 404);
  }
});

test("the enrollment verification browser can use the signed website and exact auth routes for one window", () => {
  const expiry = 1_797_139_200_000;
  const viewerIp = "192.0.2.70";
  let now = expiry - 8_000;
  const options = { mode: "verification", viewerIp, expiresAt: expiry, clock: () => now, enrollmentRevision: "b".repeat(64) };
  const origins = [];
  const publicViewer = createViewer({ ...options, resource: "HostAccess", selectRequestOriginById: id => origins.push(id) });
  const authViewer = createViewer(options);
  const request = (uri, method = "GET", ip = viewerIp) => ({ viewer: { ip },
    request: { uri, method, headers: { host: { value: customer }, "x-paige-viewer-ip": { value: viewerIp } } } });
  assert.equal(publicViewer(request("/")).uri, "/index.html");
  assert.equal(publicViewer(request("/account.html")).uri, "/account.html");
  assert.equal(publicViewer(request("/account-session.mjs")).uri, "/account-session.mjs");
  assert.equal(publicViewer(request("/landing.css")).uri, "/landing.css");
  assert.equal(publicViewer(request("/help.html")).uri, "/help.html");
  assert.equal(publicViewer(request("/", "GET", "192.0.2.71")).uri, "/");
  assert.deepEqual(origins, Array(4).fill("verification-enrollment-release"));
  assert.match(template, /Id: verification-enrollment-release\s+DomainName: !GetAtt Website\.RegionalDomainName\s+OriginPath: !Sub '\/releases\/\$\{VerificationEnrollmentReleaseRevision\}'/);
  for (const action of ["sign-up", "verify-email", "resend-code", "sign-in", "sign-out"]) {
    const path = `/api/cloud/auth/${action}`;
    assert.equal(authViewer(request(path, "POST")).uri, path);
    assert.equal(authViewer(request(path, "POST", "192.0.2.71")).statusCode, 404);
  }
  assert.equal(authViewer(request("/api/cloud/auth/session")).uri, "/api/cloud/auth/session");
  assert.equal(authViewer(request("/api/cloud/auth/recover", "POST")).statusCode, 404);
  assert.equal(authViewer(request("/app/new")).statusCode, 404);
  assert.equal(authViewer(request("/api/ask/v1/events")).statusCode, 404);
  now = expiry;
  assert.equal(publicViewer(request("/")).uri, "/");
  assert.equal(authViewer(request("/signup")).statusCode, 404);
  assert.equal(origins.length, 4);
  assert.match(template, /EnrollmentVerificationIsAccountsOnly:[\s\S]*?Equals \[!Ref TrafficMode, verification\][\s\S]*?Equals \[!Ref ConversationApiHostname, ''\]/);
});

test("pre-release verification only opens for the authorized browser inside the fixed time window", () => {
  const expiresAt = 1_797_139_200_000;
  const viewerIp = "2001:DB8::42";
  let now = expiresAt - 15 * 60 * 1000 - 1;
  const verification = createViewer({ mode: "verification", viewerIp, expiresAt, clock: () => now });
  const publicViewer = createViewer({ resource: "HostAccess", mode: "verification", viewerIp,
    expiresAt, clock: () => now });
  const request = { uri: "/sign-in", method: "GET", headers: { host: { value: customer },
    "x-forwarded-for": { value: viewerIp } } };
  const attempt = (ip, source = request) => verification({ viewer: { ip }, request: structuredClone(source) });
  assert.equal(attempt(viewerIp).statusCode, 404);
  now += 1;
  assert.equal(attempt(viewerIp.toLowerCase()).uri, "/account-entry.html");
  assert.equal(attempt(viewerIp, { ...request, method: "POST", uri: "/api/cloud/auth/sign-in" }).uri, "/api/cloud/auth/sign-in");
  assert.equal(attempt(viewerIp, { ...request, method: "POST", uri: "/api/cloud/auth/sign-up" }).statusCode, 404);
  assert.equal(attempt(viewerIp, { ...request, uri: "/app/verify-connection" }).uri, "/app/new");
  assert.equal(handle({ request: { ...request, uri: "/app/verify-connection" } }).uri, "/app/verify-connection");
  assert.equal(attempt("2001:db8::43").statusCode, 404);
  for (const path of ["/account-assets/account.js", "/app/new", "/api/cloud/auth/session", "/api/ask/v1/events"]) {
    assert.equal(attempt("2001:db8::43", { ...request, uri: path }).statusCode, 404);
  }
  assert.equal(verification({ request }).statusCode, 404);
  assert.equal(attempt(viewerIp, { ...request, headers: { host: { value: "other.customer.example" } } }).statusCode, 404);
  now = expiresAt;
  assert.equal(attempt(viewerIp).statusCode, 404);
  for (const path of ["/", "/access.html", "/account.html", "/landing.css"]) {
    const marketing = { ...request, uri: path };
    assert.equal(publicViewer({ request: marketing }), marketing);
  }
});

test("hosted identity pages keep the original browser URL and forward only the fixed account API", () => {
  const request = (uri, method = "GET") => handle({
    viewer: { ip: "192.0.2.70" },
    request: { uri, method, headers: { host: { value: customer }, "x-paige-viewer-ip": { value: "spoofed" } },
      querystring: { entry: { value: "website" } } },
  });
  for (const path of ["/sign-in", "/signup", "/verify-email", "/recover", "/reset-password"]) {
    assert.equal(request(path).uri, "/account-entry.html");
    assert.equal(request(path, "HEAD").uri, "/account-entry.html");
    const route = template.split("PathPattern: " + path + "\n")[1].split("- PathPattern:")[0];
    assert.match(route, /TargetOriginId: .*hosted-account-assets/);
    assert.match(route, /FunctionARN: !GetAtt HostedAccess.FunctionARN/);
  }
  assert.match(template, /OriginPath: !Sub '\/releases\/\$\{HostedAccountAssetsRevision\}'/);
  assert.match(template, /PathPattern: \/account-assets\/\*\s+TargetOriginId: hosted-account-assets/);
  for (const path of ["/sign-in", "/sign-up", "/verify-email", "/resend-code", "/sign-out"]) {
    const reply = request("/api/cloud/auth" + path, "POST");
    assert.equal(reply.headers["x-paige-viewer-ip"].value, "192.0.2.70");
    assert.equal(request("/api/cloud/auth" + path, "GET").statusCode, 404);
  }
  assert.equal(request("/api/cloud/auth/session").uri, "/api/cloud/auth/session");
  assert.equal(request("/api/cloud/auth/session", "POST").statusCode, 404);
  assert.equal(request("/api/cloud/auth/account").statusCode, 404);
  assert.equal(request("/api/cloud/auth/organizations", "POST").statusCode, 404);
  assert.equal(request("/app").headers.location.value, "/app/");
  assert.equal(request("/app/").uri, "/app");
  assert.equal(request("/app/new").uri, "/app/new");
  assert.match(template, /PathPattern: \/api\/cloud\/auth\/\*[\s\S]*?CachePolicyId: 4135ea2d-6df8-44a3-9df3-4b5a84be39ad/);
  assert.match(template, /Cookies: \[__Host-paige_cloud_session\]/);
  assert.match(template, /HeaderName: X-Paige-Cloud-Hosted-Origin\s+HeaderValue: !Sub/);
});

test("Conversation transport requires its own origin and preserves the durable event selector", () => {
  const request = (uri, method, querystring = {}) => handle({
    request: { uri, method, headers: { host: { value: customer } }, querystring },
  });
  const command = "/api/ask/v1/commands";
  const events = "/api/ask/v1/events";
  assert.equal(request(command, "POST").uri, command);
  assert.equal(request(command, "GET").statusCode, 404);
  assert.equal(request(command, "POST", { mode: { value: "unexpected" } }).statusCode, 404);
  const selector = { chat_id: { value: "exact-chat" }, intent_id: { value: "exact-intent" } };
  assert.deepEqual(request(events, "GET", selector).querystring, selector);
  assert.equal(request(events, "POST").statusCode, 404);
  assert.equal(request("/api/ask/v1/other", "GET").statusCode, 404);
  assert.match(template, /Headers: \[Origin, Content-Type, Idempotency-Key, Last-Event-ID, Accept, X-Paige-Conversation-Scope\]/);
  assert.match(template, /QueryStrings: \[chat_id, intent_id\]/);
  // Commands stay on the buffered Conversation origin but must forward the Ask owner cookie.
  const commandsBehavior = template.split("PathPattern: " + command)[1].split("- !Ref AWS::NoValue")[0];
  assert.match(commandsBehavior, /TargetOriginId: hosted-conversation/);
  assert.match(commandsBehavior, /OriginRequestPolicyId: !Ref HostedConversationRequestPolicy/);
  assert.match(commandsBehavior, /FunctionARN: !GetAtt HostedAccess.FunctionARN/);
  assert.match(template, /Cookies: \[__Host-paige_cloud_session, __Host-ask-owner-session\]/);
  // Events route to the RESPONSE_STREAM function URL origin when one is supplied.
  const eventsBehavior = template.split("PathPattern: " + events)[1].split("- !Ref AWS::NoValue")[0];
  assert.match(eventsBehavior, /TargetOriginId: !If \[HasEventsStream, ask-events-stream, hosted-conversation\]/);
  assert.match(eventsBehavior, /OriginRequestPolicyId: !If \[HasEventsStream, !Ref HostedConversationEventsPolicy, !Ref HostedConversationRequestPolicy\]/);
  assert.match(eventsBehavior, /CachePolicyId: 4135ea2d-6df8-44a3-9df3-4b5a84be39ad/);
  const origin = template.split("Id: ask-events-stream")[1].split("CacheBehaviors:")[0];
  assert.match(origin, /OriginAccessControlId: !Ref ConversationEventsOacId/);
  assert.match(origin, /DomainName: !Ref ConversationEventsUrlDomain/);
  assert.match(template, /Name: !Sub 'paige-https-\$\{SiteKey\}-conversation-events'/);
  assert.match(template, /HasEventsStream: !And[\s\S]*?HasConversationOrigin[\s\S]*?ConversationEventsUrlDomain, ''\][\s\S]*?ConversationEventsOacId, ''\]/);
});

test("staging serves no traffic and rollback only switches the immutable origin prefix", () => {
  assert.match(template, /Enabled: !If \[HasCustomerHostname, true, false\]/);
  assert.match(template, /SslSupportMethod: sni-only\s+MinimumProtocolVersion: TLSv1\.2_2021/);
  assert.match(template, /ViewerProtocolPolicy: redirect-to-https\s+AllowedMethods: \[GET, HEAD\]/);
  assert.match(template, /OriginPath: !Sub '\/releases\/\$\{WebsiteReleaseRevision\}'/);
  assert.match(template, /DefaultCacheBehavior:\s+TargetOriginId: release[\s\S]*?FunctionARN: !GetAtt HostAccess.FunctionARN/);
  assert.match(template, /SigningBehavior: always/);
  assert.match(template, /BlockPublicPolicy: true/);
  assert.match(template, /AWS:SourceArn: !Sub 'arn:\$\{AWS::Partition\}:cloudfront::\$\{AWS::AccountId\}:distribution\/\$\{Edge\}'/);
});

test("account assets can be overlaid without replacing existing app assets", async () => {
  const assets = await readHostedAccountAssets("/app/new?entry=website");
  assert.ok(assets.has("account-assets/site.css"));
  assert.ok(assets.has("account-assets/instrument-sans.woff2"));
  assert.equal(assets.has("site.css"), false);
  const page = assets.get("account-entry.html").toString();
  assert.match(page, /data-hosted-account-return="\/app\/new\?entry=website"/);
  assert.match(page, /src="\/account-assets\/account.js"/);
  assert.match(page, /href="\/account-assets\/account.css"/);
  const accountOnly = await readHostedAccountAssets("/account.html");
  assert.match(accountOnly.get("account-entry.html").toString(), /data-hosted-account-return="\/account.html"/);
  for (const unsafe of ["//another.example/app/", "/app/../account", "/app/new?returnTo=https://another.example",
    "https://another.example/app/new", "/app/new%2f..", "/app/new?entry=\u0022",
    "/account.html?returnTo=https://another.example", "//another.example/account.html", "/account.html#next"]) {
    await assert.rejects(readHostedAccountAssets(unsafe), /same-origin/);
  }
});
