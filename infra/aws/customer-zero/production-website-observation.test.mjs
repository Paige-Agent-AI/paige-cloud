import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { test } from "node:test";
import { createProductionWebsiteHttpsObserver } from "./production-website-observation.mjs";

const hostname = "site.example.com";
const distributionHostname = "d1edgefixture.cloudfront.net";
const page = Buffer.from("Published site");
const files = [{ path: "/", bytes: page.length }];
const signal = () => AbortSignal.timeout(3_000);
const validRoute = { state: "cname", target: distributionHostname };
function reply(body = page, statusCode = 200) {
  return Object.assign(Readable.from([body]), { statusCode, headers: {}, complete: true });
}

test("observer reads only the protected CloudFront distribution with the canonical TLS identity", async () => {
  let reads = 0;
  const observe = createProductionWebsiteHttpsObserver({
    async readRouting(name) { assert.equal(name, hostname); reads++; return validRoute; },
    async request(options) {
      assert.deepEqual(options, { hostname: distributionHostname, servername: hostname, path: "/", method: "GET",
        headers: { host: hostname, "accept-encoding": "identity" }, agent: false, rejectUnauthorized: true });
      return reply();
    },
  });
  assert.deepEqual(await observe({ hostname, distributionHostname, files }, signal()), { hostname, files: [{
    url: `https://${hostname}/`, status: 200, bytes: page.length, sha256: createHash("sha256").update(page).digest("hex"),
  }] });
  assert.equal(reads, 2);
});

test("changed routing, off-target destinations, redirects and extra bytes withhold serving confirmation", async () => {
  const input = { hostname, distributionHostname, files };
  let before = validRoute;
  let after = validRoute;
  let pathRequests = 0;
  let response = () => reply();
  const observe = createProductionWebsiteHttpsObserver({
    async readRouting() { return pathRequests === 0 ? before : after; },
    async request() { pathRequests++; return response(); },
  });
  assert.equal(await observe({ ...input, distributionHostname: "web.corporate.example.com" }, signal()), null);
  assert.equal(await observe({ ...input, files: [{ path: "/../settings", bytes: 0 }] }, signal()), null);
  before = { state: "cname", target: "d2unrelated.cloudfront.net" };
  assert.equal(await observe(input, signal()), null);
  assert.equal(pathRequests, 0);
  before = validRoute;
  after = { state: "missing" };
  assert.equal(await observe(input, signal()), null);
  after = validRoute;
  response = () => reply(page, 302);
  assert.equal(await observe(input, signal()), null);
  response = () => reply(Buffer.concat([page, page]));
  assert.equal(await observe(input, signal()), null);
});

test("an apex or flattened alias is observed only when its public addresses agree with the registered edge", async () => {
  const ipv4 = ["198.51.100.10", "198.51.100.12"];
  let site = [[ipv4[0]], []];
  let calls = 0;
  const observe = createProductionWebsiteHttpsObserver({
    async readRouting() { return { state: "address" }; },
    async resolveAddresses(name) { return name === hostname ? site : [ipv4, []]; },
    async request() { calls++; return reply(); },
  });
  assert.equal((await observe({ hostname, distributionHostname, files }, signal())).hostname, hostname);
  site = [["198.51.100.17"], []];
  assert.equal(await observe({ hostname, distributionHostname, files }, signal()), null);
  assert.equal(calls, 1);
});
