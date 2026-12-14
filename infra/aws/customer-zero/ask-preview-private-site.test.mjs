import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { createAskPreviewAccountsEntry } from "./ask-preview-accounts-entry.mjs";
import { createAskPreviewSite } from "./ask-preview-private-site.mjs";
import { createPrivatePreviewHostPolicy } from "./private-preview-host-policy.mjs";

const apiId = "abcd123456";
const domain = `${apiId}.execute-api.us-east-2.amazonaws.com`;
const origin = `https://${domain}`;
const accountContext = { functionVersion: "4", invokedFunctionArn:
  "arn:aws:lambda:us-east-2:915087794461:function:paige-cloud-customer-zero-accounts-api:4" };

function event(path, method = "GET", headers = {}) {
  return { version: "2.0", rawPath: path, routeKey: `${method} ${path}`, headers,
    requestContext: { apiId, domainName: domain, stage: "$default", http: { method } } };
}

test("ordinary login remains limited to the issued HTTPS origin and current Preview scope", async () => {
  let sessions = 0;
  const entry = createAskPreviewAccountsEntry({ apiId,
    records: { registryApplications: async actor => actor === "admitted" ? [{ id: "ask-paige", environments: ["preview"] }] : [] },
    requireAccount: async ({ cookies }) => cookies.includes("test-allowed") ? "admitted" : "foreign",
    startSession: async ({ body }, canView) => { sessions++; return { statusCode: await canView(body) ? 204 : 403 }; },
    clearSession: () => ({ statusCode: 204 }), reply: statusCode => ({ statusCode }) });
  const post = event("/api/cloud/auth/sign-in", "POST", { origin });
  assert.equal((await entry.handle({ ...post, body: "admitted" }, accountContext)).statusCode, 204);
  assert.equal((await entry.handle({ ...post, body: "foreign" }, accountContext)).statusCode, 403);
  assert.equal((await entry.handle({ ...post, headers: { origin: "https://paigecloud.tech" } }, accountContext)).statusCode, 403);
  assert.equal((await entry.handle(post, { ...accountContext, functionVersion: "$LATEST" })).statusCode, 404);
  assert.equal(sessions, 2);

  const request = { ...event("/"), type: "REQUEST", routeArn: `arn:aws:execute-api:us-east-2:915087794461:${apiId}/$default/GET/`,
    cookies: ["test-allowed"] };
  assert.deepEqual(await entry.handle(request, accountContext), { isAuthorized: true, context: { previewScope: "ask-paige/ask-paige/preview" } });
  assert.deepEqual(await entry.handle({ ...request, cookies: ["test-foreign"] }, accountContext), { isAuthorized: false });
  assert.deepEqual(await entry.handle({ ...request, routeArn: request.routeArn.replace(apiId, "foreign") }, accountContext), { isAuthorized: false });
});

test("only the public sign-in shell bypasses asset authorization and exact bytes are served", async () => {
  const manifest = Array.from({ length: 8 }, (_, i) => {
    const path = i ? `assets/${i}.js` : "index.html";
    return { path, sha256: createHash("sha256").update(path).digest("hex"), bytes: path.length };
  });
  const serve = createAskPreviewSite({ apiId, readAsset: path => Buffer.from(path), manifest });
  assert.equal((await serve(event("/sign-in"))).statusCode, 200);
  for (const path of ["/", ...manifest.map(item => "/" + item.path)]) {
    assert.equal((await serve(event(path))).statusCode, 404);
    const scoped = event(path);
    scoped.requestContext.authorizer = { lambda: { previewScope: "ask-paige/ask-paige/preview" } };
    const result = await serve(scoped);
    assert.equal(result.statusCode, 200);
    assert.equal(Buffer.from(result.body, "base64").toString(), path === "/" ? "index.html" : path.slice(1));
    scoped.requestContext.domainName = "foreign.example";
    assert.equal((await serve(scoped)).statusCode, 404);
  }
  assert.throws(() => createAskPreviewSite({ apiId, readAsset: () => Buffer.from("changed"), manifest }), /differs/);
});

test("registered preview alias requires same-host sign-in and tenant-bound asset proof", async () => {
  const alias = "ask.preview.paigecloud.tech";
  const manifest = Array.from({ length: 8 }, (_, i) => {
    const path = i ? `assets/${i}.js` : "index.html";
    return { path, sha256: createHash("sha256").update(path).digest("hex"), bytes: path.length };
  });
  const serve = createAskPreviewSite({ apiId, aliases: [alias], readAsset: path => Buffer.from(path), manifest });
  const entry = createAskPreviewAccountsEntry({ apiId, aliases: [alias],
    records: { registryApplications: async actor => actor === "allowed" ? [{ id: "ask-paige", environments: ["preview"] }] : [] },
    requireAccount: async ({ cookies }) => cookies.includes("test-allowed") ? "allowed" : "another-tenant",
    startSession: async (_, canView) => ({ statusCode: await canView("allowed") ? 204 : 403 }),
    clearSession: () => ({ statusCode: 204 }), reply: statusCode => ({ statusCode }) });
  const brandedEvent = (path, method, headers) => {
    const next = event(path, method, headers);
    next.requestContext.domainName = alias;
    return next;
  };
  assert.equal((await serve(brandedEvent("/sign-in"))).statusCode, 200);
  assert.equal((await serve(brandedEvent("/"))).statusCode, 404);
  assert.equal((await entry.handle(brandedEvent("/api/cloud/auth/sign-in", "POST", { origin }), accountContext)).statusCode, 403);
  assert.equal((await entry.handle(brandedEvent("/api/cloud/auth/sign-in", "POST", { origin: `https://${alias}` }), accountContext)).statusCode, 204);
  const request = { ...brandedEvent("/"), type: "REQUEST", routeArn: `arn:aws:execute-api:us-east-2:915087794461:${apiId}/$default/GET/`,
    cookies: ["test-allowed"] };
  const valid = await entry.handle(request, accountContext);
  assert.equal(valid.context.previewHost, alias);
  assert.equal((await entry.handle({ ...request, cookies: ["test-denied"] }, accountContext)).isAuthorized, false);
  request.requestContext.authorizer = { lambda: valid.context };
  assert.equal((await serve(request)).statusCode, 200);
  for (const proof of [{ ...valid.context, previewOrganization: "another-organization" },
    { ...valid.context, previewHost: "another.preview.paigecloud.tech" }, { previewScope: valid.context.previewScope }]) {
    request.requestContext.authorizer = { lambda: proof };
    assert.equal((await serve(request)).statusCode, 404);
  }
  request.requestContext.domainName = "another.preview.paigecloud.tech";
  assert.equal((await serve(request)).statusCode, 404);
});

test("an identical application slug in a second organization stays bound to its own host", () => {
  const one = { organization: "org-one", project: "dev", application: "site", environment: "preview" };
  const two = { ...one, organization: "org-two" };
  const alias = "ask.preview.paigecloud.tech";
  const other = "second.preview.paigecloud.tech";
  const first = createPrivatePreviewHostPolicy({ apiId, aliases: [alias] });
  const second = createPrivatePreviewHostPolicy({ apiId, aliases: [other] });
  const base = event("/");
  const policyEvent = (host, claims) => ({ ...base, requestContext: {
    ...base.requestContext, domainName: host, authorizer: { lambda: claims },
  } });
  const firstClaim = first.claims(alias, one);
  const secondClaim = second.claims(other, two);
  assert.equal(first.authorizes(policyEvent(alias, firstClaim), one), true);
  assert.equal(second.authorizes(policyEvent(other, secondClaim), two), true);
  assert.equal(first.authorizes(policyEvent(alias, secondClaim), one), false);
  assert.equal(second.authorizes(policyEvent(other, { ...firstClaim, previewHost: other }), two), false);
  assert.throws(() => createPrivatePreviewHostPolicy({ apiId, aliases: ["*.preview.paigecloud.tech"] }), TypeError);
});
