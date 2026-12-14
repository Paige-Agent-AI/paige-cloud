import assert from "node:assert/strict";
import { createDomainDnsProviderDetection } from "./domain-dns-provider.mjs";
import test from "node:test";
import { createScopedDnsRecords } from "./dns-records.mjs";
import { createRoute53DnsRecords } from "./route53-dns-records.mjs";
import { createAccountHandler } from "./handler.mjs";

const one = { organization: "11111111-1111-4111-8111-111111111111", project: "same-project", application: "same-app", environment: "preview" };
const two = { ...one, organization: "22222222-2222-4222-8222-222222222222" };
const binding = (actor, scope, providerZone, domain, canWrite = true) => ({
  actor, scope, providerZone, domain, canWrite, revision: "active", verified: true, mode: "managed",
});
const row = (name, type, ttl, ...values) => ({ Name: name, Type: type, TTL: ttl, ResourceRecords: values.map(Value => ({ Value })) });
const a = row("www.first.test.", "A", 300, "192.0.2.1");
const b = row("www.second.test.", "A", 300, "192.0.2.2");
const input = { action: "add", name: "docs", type: "CNAME", ttl: 300, values: ["target.example.net"] };
const firstNameservers = ["ns-4.example.net", "ns-2.example.net.", "NS-3.EXAMPLE.NET", "ns-1.example.net"];
const secondNameservers = ["ns-14.example.net", "ns-12.example.net.", "NS-13.EXAMPLE.NET", "ns-11.example.net"];

function fixture({ readOverride, responseLost = false, effectsVisible = true, nameservers = firstNameservers } = {}) {
  const calls = [];
  const reservations = new Map();
  let count = 0;
  const zones = new Map([["ZFIRST1", [a]], ["ZSECOND2", [b]]]);
  const byActor = new Map([["alice", binding("alice", one, "ZFIRST1", "first.test.")],
    ["bob", binding("bob", two, "ZSECOND2", "second.test.")],
    ["viewer", binding("viewer", one, "ZFIRST1", "first.test.", false)]]);
  const readBinding = (actor, selected) => {
    const result = byActor.get(actor);
    if (!result || !Object.entries(selected).every(([key, value]) => result.scope[key] === value)) return null;
    return result;
  };
  const provider = createRoute53DnsRecords(async (action, params) => {
    calls.push([action, params]);
    if (action === "zone") {
      const name = new Map([["ZFIRST1", "first.test."], ["ZSECOND2", "second.test."]]).get(params.Id);
      return { HostedZone: { Id: "/hostedzone/" + params.Id, Name: name, Config: { PrivateZone: false } },
        DelegationSet: { NameServers: params.Id === "ZFIRST1" ? nameservers : secondNameservers } };
    }
    const zone = zones.get(params.HostedZoneId);
    if (action === "list") {
      if (!params.StartRecordName) return { ResourceRecordSets: structuredClone(zone) };
      return { ResourceRecordSets: structuredClone(zone.filter(x => x.Name === params.StartRecordName && x.Type === params.StartRecordType)) };
    }
    for (const effect of effectsVisible ? params.ChangeBatch.Changes : []) {
      const record = effect.ResourceRecordSet;
      if (effect.Action === "CREATE") zone.push(record);
      else zone.splice(zone.findIndex(item => JSON.stringify(item) === JSON.stringify(record)), 1);
    }
    if (responseLost) throw new Error("provider response lost");
    return { ChangeInfo: { Id: "/change/C12345678" } };
  });
  function open() {
    return createScopedDnsRecords({
      readBinding: readOverride ?? readBinding, provider,
      async reserveChange({ actor, scope, name, type, beforeVersion, nextVersion }) {
        const binding = readBinding(actor, scope);
        if (binding?.canWrite !== true) return null;
        const key = [binding.providerZone, name, type].join("/");
        const previous = reservations.get(key);
        if (previous && (!previous.receipt || previous.nextVersion !== beforeVersion)) return null;
        const id = String(++count);
        reservations.set(key, { id, nextVersion, receipt: null });
        return id;
      },
      async recordProviderResult(id, receipt) {
        const entry = [...reservations].find(([, item]) => item.id === id);
        if (!entry || entry[1].receipt !== null) return false;
        if (receipt === null) reservations.delete(entry[0]);
        else entry[1].receipt = receipt;
        return true;
      },
    });
  }
  return { record: open(), open, calls, zones, byActor };
}

test("exact tenant and environment scope, including shared application slugs", async () => {
  const f = fixture();
  const first = await f.record({ actor: "alice", scope: one, reading: true });
  const other = await f.record({ actor: "bob", scope: two, reading: true });
  assert.deepEqual(first.body.records[0].values, ["192.0.2.1"]);
  assert.deepEqual(other.body.records[0].values, ["192.0.2.2"]);
  assert.deepEqual(first.body.nameservers, ["ns-1.example.net", "ns-2.example.net", "ns-3.example.net", "ns-4.example.net"]);
  assert.deepEqual(other.body.nameservers, ["ns-11.example.net", "ns-12.example.net", "ns-13.example.net", "ns-14.example.net"]);
  for (const scope of [two, { ...one, environment: "production" }, { ...one, application: "other" }]) {
    assert.equal((await f.record({ actor: "alice", scope, reading: true })).status, 404);
    assert.equal((await f.record({ actor: "alice", scope, change: input })).status, 404);
  }
  assert.equal((await f.record({ actor: "viewer", scope: one, change: input })).status, 403);
  assert.deepEqual(f.calls.map(([kind, data]) => [kind, data.Id ?? data.HostedZoneId]),
    [["zone", "ZFIRST1"], ["list", "ZFIRST1"], ["zone", "ZSECOND2"], ["list", "ZSECOND2"]]);
});

test("only a verified zone's complete assigned nameservers are presented", async () => {
  const production = { ...one, environment: "production" };
  for (const nameservers of [firstNameservers, ["ns-1.example.net", "ns-1.example.net.", "ns-3.example.net", "ns-4.example.net"],
    [...firstNameservers.slice(0, 3), "https://foreign.example.net"], firstNameservers.slice(0, 3)]) {
    const f = fixture({ nameservers });
    f.byActor.set("alice", binding("alice", production, "ZFIRST1", "first.test."));
    const { status, body } = await f.record({ actor: "alice", scope: production, reading: true });
    assert.equal(status, 200);
    assert.equal(body.records.length, 1);
    assert.equal(Object.hasOwn(body, "nameservers"), nameservers === firstNameservers);
    assert.equal(JSON.stringify(body).includes("ZFIRST1"), false);
    assert.equal(f.calls.filter(([action]) => action === "zone").length, 1);
  }
});

test("adds with CREATE and edits/deletes with an exact atomic preimage", async () => {
  const f = fixture();
  const get = () => f.record({ actor: "alice", scope: one, reading: true });
  const change = item => f.record({ actor: "alice", scope: one, change: item });
  assert.deepEqual(await change(input), { status: 202, body: { state: "pending", changeId: "/change/C12345678" } });
  assert.equal((await change(input)).status, 409);
  const before = (await get()).body.records.find(set => set.type === "CNAME");
  const edited = { ...input, action: "edit", name: before.name, ttl: 600, expectedVersion: before.version };
  assert.equal((await change(edited)).status, 202);
  assert.equal((await change(edited)).status, 409);
  const after = (await get()).body.records.find(set => set.type === "CNAME");
  assert.notEqual(after.version, before.version);
  assert.equal((await change({ action: "remove", name: after.name, type: "CNAME", expectedVersion: after.version })).status, 202);
  assert.equal((await get()).body.records.length, 1);
  const effects = f.calls.filter(([kind]) => kind === "change").map(([, data]) => data.ChangeBatch.Changes);
  assert.deepEqual(effects.map(changes => changes.map(x => x.Action)), [["CREATE"], ["DELETE", "CREATE"], ["DELETE"]]);
  assert.equal(effects[1][0].ResourceRecordSet.TTL, 300);
  assert.equal(effects[1][1].ResourceRecordSet.TTL, 600);
  assert.deepEqual(f.zones.get("ZSECOND2"), [b]);
});

test("bad records, untrusted zone selectors and reserved platform hostnames are confined", async () => {
  const f = fixture();
  for (const change of [{ ...input, providerZone: "ZSECOND2" }, { ...input, name: "www.second.test." },
    { ...input, name: "*" }, { ...input, name: "@" }, { ...input, type: "NS" },
    { ...input, type: "AAAA", values: ["192.0.2.1"] }, { ...input, ttl: 0 }, { ...input, values: ["foo..bar"] }]) {
    assert.equal((await f.record({ actor: "alice", scope: one, change })).status, 400);
  }
  for (const domain of ["paigecloud.tech.", "preview.paigecloud.tech.", "auth.paigecloud.tech."]) {
    f.byActor.set("alice", binding("alice", one, "ZFIRST1", domain));
    assert.equal((await f.record({ actor: "alice", scope: one, reading: true })).status, 404);
  }
  f.byActor.set("alice", { ...binding("alice", one, null, "first.test."), mode: "external" });
  assert.equal((await f.record({ actor: "alice", scope: one, reading: true })).body.canWrite, false);
  assert.equal((await f.record({ actor: "alice", scope: one, change: input })).status, 403);
  assert.deepEqual(f.calls, []);
});

test("a misbound provider zone cannot read or change another tenant's records", async () => {
  const f = fixture();
  f.byActor.set("alice", binding("alice", one, "ZSECOND2", "first.test."));
  assert.equal((await f.record({ actor: "alice", scope: one, reading: true })).status, 404);
  assert.equal((await f.record({ actor: "alice", scope: one, change: input })).status, 404);
  assert.deepEqual(f.calls.map(([action]) => action), ["zone", "zone"]);
  assert.deepEqual(f.zones.get("ZSECOND2"), [b]);
});

test("binding withdrawal stops mutations and no lost response resubmits", async () => {
  let reads = 0;
  const revoked = fixture({ readOverride: () => ++reads === 1 ? binding("alice", one, "ZFIRST1", "first.test.") : null });
  assert.equal((await revoked.record({ actor: "alice", scope: one, change: input })).status, 403);
  assert.equal(revoked.calls.filter(([action]) => action === "change").length, 0);
  const lost = fixture({ responseLost: true });
  await assert.rejects(lost.record({ actor: "alice", scope: one, change: input }), /response lost/);
  assert.equal((await lost.record({ actor: "alice", scope: one, change: input })).status, 409);
  assert.equal(lost.calls.filter(([action]) => action === "change").length, 1);
});

test("a refresh or a new carrier cannot repeat a write with an unknown provider result", async () => {
  const f = fixture({ responseLost: true, effectsVisible: false });
  const read = async record => (await record({ actor: "alice", scope: one, reading: true })).body.records[0];
  const before = await read(f.record);
  const edit = { action: "edit", name: before.name, type: before.type, expectedVersion: before.version, ttl: 600, values: before.values };
  await assert.rejects(f.record({ actor: "alice", scope: one, change: edit }), /response lost/);
  const fresh = f.open();
  assert.deepEqual(await read(fresh), before);
  assert.deepEqual(await fresh({ actor: "alice", scope: one, change: edit }),
    { status: 409, body: { error: "dns_change_pending" } });
  assert.equal(f.calls.filter(([action]) => action === "change").length, 1);
});

test("a delayed known provider change also cannot be repeated before readback", async () => {
  const f = fixture({ effectsVisible: false });
  const start = { actor: "alice", scope: one, change: input };
  assert.equal((await f.record(start)).status, 202);
  assert.deepEqual(await f.open()(start), { status: 409, body: { error: "dns_change_pending" } });
  assert.equal(f.calls.filter(([action]) => action === "change").length, 1);
});

test("Accounts edge admits only authenticated same-origin DNS writes", async () => {
  const f = fixture();
  const origin = "https://cloud.example.test";
  const edgeKey = "fixture-accounts-edge-key-not-managed";
  const handle = createAccountHandler({ origin, evaluatorEmails: ["alice@example.test"], edgeKey, dnsRecords: f.record,
    identity: { verify: async token => token === "test.alice.session" ? { email: "alice@example.test" } : null },
    records: { reserveAccountEmail: async () => true, findIdentity: async () => "alice" } });
  const path = scope => `/api/cloud/v1/organizations/${scope.organization}/projects/${scope.project}/applications/${scope.application}/environments/${scope.environment}/dns-records`;
  const event = { rawPath: path(one), rawQueryString: "", requestContext: { http: { method: "POST" } },
    headers: { origin, "content-type": "application/json", "x-paige-cloud-edge": edgeKey },
    cookies: ["__Host-paige_cloud_session=test.alice.session"], body: JSON.stringify(input) };

  assert.equal((await handle({ ...event, cookies: [] })).statusCode, 401);
  assert.equal((await handle({ ...event, headers: { ...event.headers, origin: "https://foreign.test" } })).statusCode, 403);
  assert.equal((await handle({ ...event, rawPath: path(two) })).statusCode, 404);
  assert.equal((await handle({ ...event, rawQueryString: "zone=ZSECOND2" })).statusCode, 404);
  assert.deepEqual(f.calls, []);
  assert.equal((await handle(event)).statusCode, 202);
  assert.equal(f.calls.filter(([action]) => action === "change").length, 1);
  assert.deepEqual(f.zones.get("ZSECOND2"), [b]);
});

test("provider detection follows the nearest delegation and does not treat an alias target as the DNS owner", async () => {
  const calls = [];
  const noData = () => { throw Object.assign(new Error("No answer"), { code: "ENODATA" }); };
  const detect = createDomainDnsProviderDetection({ createResolver: () => ({
    cancel() {},
    async resolveNs(name) {
      calls.push(name);
      if (name === "alias.customer.com") return ["dns1.registrar-servers.com", "dns2.registrar-servers.com"];
      if (name === "customer.com") return ["ns1.other.com", "ns2.other.com"];
      if (name === "delegated.shop.com") return ["ns1.other.com", "ns2.other.com"];
      if (name === "shop.com") return ["DNS2.REGISTRAR-SERVERS.COM.", "dns1.registrar-servers.com."];
      return noData();
    },
    async resolveCname(name) { return name === "alias.customer.com" ? ["alias.destination.com"] : noData(); },
    async resolve4(name) { return name === "delegated.shop.com" ? ["192.0.2.1"] : noData(); },
    async resolve6() { return noData(); },
  }) });
  assert.deepEqual(await detect("Launch.Shop.com."), { status: "detected", hostname: "launch.shop.com", zone: "shop.com",
    nameservers: ["dns1.registrar-servers.com", "dns2.registrar-servers.com"], provider: "namecheap", profile: "basic",
    routing: { state: "missing" } });
  assert.deepEqual(calls, ["launch.shop.com", "shop.com"]);
  const alias = await detect("alias.customer.com");
  assert.equal(alias.provider, "other");
  assert.deepEqual(alias.routing, { state: "cname", target: "alias.destination.com" });
  const delegated = await detect("delegated.shop.com");
  assert.equal(delegated.zone, "delegated.shop.com");
  assert.deepEqual(delegated.routing, { state: "address" });
  const requested = calls.length;
  for (const input of ["https://shop.com", "shop.com:443", "*.shop.com", "169.254.169.254", "x.local",
    "shop.com/path", "shop%2ecom", "shop.com\n", "singlelabel", "a..shop.com"]) {
    assert.deepEqual(await detect(input), { status: "invalid" });
  }
  assert.equal(calls.length, requested);
});

test("ordinary Accounts DNS detection never runs for an unauthenticated or foreign environment", async () => {
  const origin = "https://cloud.example.test";
  const edgeKey = "fixture-detection-edge-key-not-managed";
  let active = true;
  let revokeOnLookup = false;
  const calls = [];
  const handle = createAccountHandler({ origin, evaluatorEmails: ["alice@example.test"], edgeKey,
    identity: { verify: async token => token === "test.alice.session" ? { email: "alice@example.test" } : null },
    records: { reserveAccountEmail: async () => true, findIdentity: async () => "alice",
      registryApplications: async (actor, org, project) => active && actor === "alice" && org === one.organization &&
        project === one.project ? [{ id: one.application, environments: [one.environment] }] : [] },
    async detectDnsProvider(hostname) {
      calls.push(hostname);
      if (revokeOnLookup) active = false;
      return { status: "detected", hostname, zone: "shop.com", provider: "namecheap", profile: "basic",
        routing: { state: "cname", target: "Edge.example.com.", providerId: "never exposed" },
        nameservers: ["dns1.registrar-servers.com", "dns2.registrar-servers.com"], privateData: "never exposed" };
    } });
  const path = scope => `/api/cloud/v1/organizations/${scope.organization}/projects/${scope.project}/applications/${scope.application}/environments/${scope.environment}/dns-provider`;
  const event = { rawPath: path(one), rawQueryString: "", requestContext: { http: { method: "POST" } },
    headers: { origin, "content-type": "application/json", "x-paige-cloud-edge": edgeKey },
    cookies: ["__Host-paige_cloud_session=test.alice.session"], body: JSON.stringify({ hostname: "Ask.Shop.com" }) };
  assert.equal((await handle({ ...event, cookies: [] })).statusCode, 401);
  assert.equal((await handle({ ...event, rawPath: path(two) })).statusCode, 404);
  assert.equal((await handle({ ...event, headers: { ...event.headers, origin: "https://foreign.test" } })).statusCode, 403);
  assert.equal((await handle({ ...event, body: '{"hostname":"https://shop.com"}' })).statusCode, 400);
  assert.deepEqual(calls, []);
  const accepted = await handle(event);
  assert.equal(accepted.statusCode, 200);
  assert.deepEqual(JSON.parse(accepted.body), { scope: one, hostname: "ask.shop.com", zone: "shop.com", provider: "namecheap",
    profile: "basic", nameservers: ["dns1.registrar-servers.com", "dns2.registrar-servers.com"],
    routing: { state: "cname", target: "edge.example.com" } });
  revokeOnLookup = true;
  assert.equal((await handle(event)).statusCode, 404);
  assert.deepEqual(calls, ["ask.shop.com", "ask.shop.com"]);
});
