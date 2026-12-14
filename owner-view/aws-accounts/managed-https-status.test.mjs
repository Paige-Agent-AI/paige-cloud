import assert from "node:assert/strict";
import { test } from "node:test";
import { createAccountHandler } from "./handler.mjs";
import { createManagedHttpsStatus } from "./managed-https-status.mjs";
import { createPublicDnsRoutingCheck } from "./domain-dns-provider.mjs";

const accountId = "111122223333";
const certificateId = "11111111-0000-4000-8000-000000000001";
const distributionId = "EXAMPLEEDGE";
const certificateArn = `arn:aws:acm:us-east-1:${accountId}:certificate/${certificateId}`;
const distributionArn = `arn:aws:cloudfront::${accountId}:distribution/${distributionId}`;
const hostname = "example.customer.com";
const scope = { organization: "11111111-1111-4111-8111-111111111111", project: "shop",
  application: "store", environment: "production" };
const sameScope = (left, right) => Object.keys(scope).every(field => left[field] === right[field]);

function fixture(options = {}) {
  const calls = [];
  const binding = { actor: "registered-owner", scope, hostname: hostname + ".",
    revision: "11111111-0000-4000-8000-000000000002", certificateId, distributionId };
  const state = { binding, certificate: {
    CertificateArn: certificateArn, Type: "AMAZON_ISSUED", DomainName: hostname, SubjectAlternativeNames: [hostname],
    Status: "PENDING_VALIDATION", DomainValidationOptions: [{
      ValidationMethod: "DNS", DomainName: hostname, ValidationStatus: "PENDING_VALIDATION",
      ResourceRecord: { Type: "CNAME", Name: `_token.${hostname}.`, Value: "_value.acm-validations.aws." }
    }]
  }, distribution: {
    Id: distributionId, ARN: distributionArn, DomainName: "valid.cloudfront.net", Status: "Deployed",
    DistributionConfig: { Aliases: { Quantity: 0 }, Enabled: false }
  } };
  const inspect = createManagedHttpsStatus({
    accountId, clock: () => Date.parse("2026-12-13T12:00:00Z"),
    readBinding: async (actor, proposed) => actor === state.binding.actor && sameScope(proposed, state.binding.scope)
      ? state.binding : null,
    readCertificate: async (arn) => {
      calls.push(arn);
      options.afterCertificate?.(state);
      return state.certificate;
    },
    readDistribution: async (id) => { calls.push(id); return state.distribution; },
    checkRouting: options.checkRouting && (name => options.checkRouting(name, state)),
  });
  return { calls, state, inspect, request: { actor: binding.actor, scope } };
}

test("only current production scope can read the exact DNS validation record", async () => {
  const f = fixture();
  assert.deepEqual(await f.inspect({ ...f.request, actor: "foreign-member" }), { status: 404 });
  assert.deepEqual(await f.inspect({ ...f.request, scope: { ...scope, environment: "development" } }), { status: 404 });
  assert.deepEqual(await f.inspect({ ...f.request, scope: { ...scope, application: "other-store" } }), { status: 404 });
  assert.deepEqual(f.calls, []);
  assert.deepEqual(await f.inspect(f.request), { status: 200, body: { scope, hostname,
    certificate: { state: "pending", validationRecord: { type: "CNAME", name: `_token.${hostname}`, value: "_value.acm-validations.aws" } },
    routing: { state: "disabled" } } });
  assert.deepEqual(f.calls, [certificateArn, distributionId]);
});

function setConfigured({ state }) {
  Object.assign(state.certificate, { Status: "ISSUED", NotBefore: "2026-12-13T00:00:00Z",
    NotAfter: "2027-03-13T00:00:00Z", InUseBy: [distributionArn] });
  state.certificate.DomainValidationOptions[0].ValidationStatus = "SUCCESS";
  Object.assign(state.distribution.DistributionConfig, { Enabled: true, Aliases: { Quantity: 1, Items: [hostname] },
    ViewerCertificate: { ACMCertificateArn: certificateArn } });
}

test("the scoped HTTPS response distinguishes edge configuration from public DNS", async () => {
  let observed;
  const names = [];
  const f = fixture({ checkRouting: async name => { names.push(name); return observed; } });
  assert.deepEqual((await f.inspect(f.request)).body.routing, { state: "disabled" });
  assert.deepEqual(names, []);
  setConfigured(f);
  for (const [result, publicDns] of [
    [{ state: "cname", target: "VALID.cloudfront.net." }, "matched"],
    [{ state: "cname", target: "different.cloudfront.net" }, "different_target"],
    [{ state: "address" }, "address"], [{ state: "missing" }, "missing"],
    [{ state: "cname", target: "not a hostname" }, "unknown"], [{ state: "unknown" }, "unknown"],
  ]) {
    observed = result;
    assert.deepEqual((await f.inspect(f.request)).body.routing, { state: "configured", target: "valid.cloudfront.net", publicDns });
  }
  assert.deepEqual(names, Array(6).fill(hostname));
});

test("an interrupted DNS check cannot expose a revoked binding or discard verified TLS", async () => {
  const f = fixture({ checkRouting: async (_, state) => {
    state.binding.actor = "former-member";
    return { state: "cname", target: "valid.cloudfront.net" };
  } });
  setConfigured(f);
  assert.deepEqual(await f.inspect(f.request), { status: 404 });

  const unavailable = fixture({ checkRouting: async () => { throw new Error("resolver unavailable"); } });
  setConfigured(unavailable);
  const { body } = await unavailable.inspect(unavailable.request);
  assert.equal(body.certificate.state, "issued");
  assert.equal(body.routing.publicDns, "unknown");
});

test("the public routing check cancels a timed-out DNS lookup and withholds its result", async () => {
  const controller = new AbortController();
  let canceled = 0;
  const check = createPublicDnsRoutingCheck({ createResolver: () => ({
    async resolveCname(name) {
      assert.equal(name, hostname);
      controller.abort();
      return ["valid.cloudfront.net."];
    },
    cancel() { canceled++; },
  }) });
  assert.deepEqual(await check(hostname, controller.signal), { state: "unknown" });
  assert.equal(canceled, 1);
});

test("provider IDs, extra aliases, and revision changes cannot return another binding", async () => {
  const f = fixture();
  f.state.certificate.SubjectAlternativeNames.push("other.customer.com");
  assert.deepEqual(await f.inspect(f.request), { status: 503 });
  f.state.certificate.SubjectAlternativeNames.pop();
  f.state.distribution.DistributionConfig.Aliases = { Quantity: 1, Items: ["other.customer.com"] };
  assert.deepEqual(await f.inspect(f.request), { status: 503 });
  const revoked = fixture({ afterCertificate: state => { state.binding.actor = "former-member"; } });
  assert.deepEqual(await revoked.inspect(revoked.request), { status: 404 });
  const changed = fixture({ afterCertificate: state => { state.binding.distributionId = "OTHERDIST"; } });
  assert.deepEqual(await changed.inspect(changed.request), { status: 404 });
});

test("issued TLS and deployed exact alias are needed before returning a routing target", async () => {
  const f = fixture();
  Object.assign(f.state.certificate, { Status: "ISSUED", NotBefore: "2026-12-13T00:00:00Z",
    NotAfter: "2027-03-13T00:00:00Z", InUseBy: [distributionArn] });
  f.state.certificate.DomainValidationOptions[0].ValidationStatus = "SUCCESS";
  assert.deepEqual((await f.inspect(f.request)).body.routing, { state: "disabled" });
  Object.assign(f.state.distribution.DistributionConfig, { Enabled: true, Aliases: { Quantity: 1, Items: [hostname] },
    ViewerCertificate: { ACMCertificateArn: "other-certificate" } });
  assert.deepEqual((await f.inspect(f.request)).body.routing, { state: "pending" });
  f.state.distribution.DistributionConfig.ViewerCertificate.ACMCertificateArn = certificateArn;
  assert.deepEqual((await f.inspect(f.request)).body.routing, { state: "configured", target: "valid.cloudfront.net" });
  f.state.certificate.NotAfter = "2026-12-01T00:00:00Z";
  assert.deepEqual((await f.inspect(f.request)).body.routing, { state: "pending" });
});

test("the Accounts route rejects unauthenticated and caller-selected certificate reads", async () => {
  const origin = "https://cloud.example.test";
  const edgeKey = "fixture-https-status-edge-key-not-managed";
  const f = fixture();
  const handle = createAccountHandler({ origin, evaluatorEmails: ["owner@example.test"], edgeKey,
    identity: { verify: async token => token === "test.owner.session" ? { email: "owner@example.test" } : null },
    records: { reserveAccountEmail: async () => true, findIdentity: async () => f.request.actor },
    readHttpsStatus: f.inspect });
  const event = {
    rawPath: `/api/cloud/v1/organizations/${scope.organization}/projects/shop/applications/store/environments/production/https-status`,
    rawQueryString: "", requestContext: { http: { method: "GET" } },
    headers: { "x-paige-cloud-edge": edgeKey }, cookies: ["__Host-paige_cloud_session=test.owner.session"],
  };
  assert.equal((await handle({ ...event, cookies: [] })).statusCode, 401);
  assert.equal((await handle({ ...event, rawQueryString: "certificateId=elsewhere" })).statusCode, 404);
  assert.equal((await handle({ ...event, rawPath: event.rawPath.replace("/store/", "/other/") })).statusCode, 404);
  assert.deepEqual(f.calls, []);
  const current = await handle(event);
  assert.equal(current.statusCode, 200);
  assert.equal(JSON.parse(current.body).hostname, hostname);
  assert.equal(current.body.includes(certificateArn), false);
  assert.deepEqual(f.calls, [certificateArn, distributionId]);
});
