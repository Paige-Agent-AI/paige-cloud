import assert from "node:assert/strict";
import { test } from "node:test";
import { commercialCatalog, commercialCoverage, commercialOffer, enterpriseQuote } from "./commercial-catalog-v1.mjs";

const selection = (...ids) => ids.map((offerId, index) => ({ receiptId: `receipt-${index}`, offerId, units: 1 }));
const pricesInCents = {
  free: [0, 0], "extra-website": [300, 400], "build-pack": [300, 400], "transfer-pack": [300, 400], "release-history": [200, 300],
  launch: [900, 1200], postgresql: [900, 1200], "object-storage": [500, 700], functions: [600, 800], backend: [1700, 2200],
  "workspace-30": [500, 700], "workspace-100": [1200, 1600], "compute-50": [800, 1000], developer: [1100, 1500],
  automation: [600, 800], "agent-execution": [500, 700], "automation-agents": [900, 1200], "security-plus": [600, 800],
  "observability-plus": [700, 900], "recovery-plus": [500, 700], protect: [1500, 2000], app: [2400, 3000], studio: [3900, 5200], complete: [5200, 6900]
};

test("the catalog has eight machine-readable sections and exact monthly beta and standard rates", () => {
  assert.deepEqual(commercialCatalog.sections.map(section => section.id), ["free", "build-deploy", "backend", "compute", "intelligence", "protection", "bundles", "enterprise"]);
  assert.deepEqual(JSON.parse(JSON.stringify(commercialCatalog)), commercialCatalog);
  assert.deepEqual(commercialCatalog.sections.flatMap(section => section.offers.filter(offer => offer.price).map(offer => offer.id)).sort(), Object.keys(pricesInCents).sort());
  for (const [id, [beta, standard]] of Object.entries(pricesInCents)) {
    assert.deepEqual(commercialOffer(id).price, { interval: "month", betaUsdMicros: beta * 10_000, standardUsdMicros: standard * 10_000 }, id);
  }
  assert.equal(commercialCatalog.policy.betaProtectionMonths, 12);
  assert.equal(commercialCatalog.policy.changeRequiresAgreement, true);
  assert.equal(commercialCatalog.policy.automaticOverageBilling, false);
  assert.equal(commercialCatalog.policy.automaticPaidUpgrades, false);
});

test("Free is counted once, Launch is a total, and exact repeated paid packs are counted once per receipt", () => {
  assert.deepEqual(commercialCoverage([], true).limits, { "hosting.sites": 1, "hosting.buildSeconds": 3000, "hosting.releases": 10,
    "hosting.transferBytes": 5_000_000_000, "hosting.storageBytes": 1_000_000_000, "hosting.previews": 2 });
  const purchases = selection("launch", "extra-website", "build-pack", "transfer-pack", "release-history");
  assert.deepEqual(commercialCoverage([...purchases, purchases[2]], true).limits, {
    "hosting.sites": 4, "hosting.buildSeconds": 24000, "hosting.releases": 80, "hosting.transferBytes": 40_000_000_000,
    "hosting.storageBytes": 9_000_000_000, "hosting.previews": 8, "hosting.httpsRequests": 500_000, "hosting.historyBytes": 5_000_000_000
  });
  assert.equal(commercialCoverage([...purchases, { ...purchases[2], units: 2 }], true), null);
  assert.deepEqual(commercialOffer("release-history").retention, { maximumDays: 30, recentReleasesPerSite: 10, withinCapacity: true });
});

test("each category and nested bundle resolves exact components with nonduplicated counters", () => {
  const components = {
    backend: ["postgresql", "object-storage", "functions"], developer: ["workspace-30", "compute-50"],
    "automation-agents": ["automation", "agent-execution"], protect: ["security-plus", "observability-plus", "recovery-plus"],
    app: ["launch", "backend"], studio: ["app", "developer", "automation-agents"], complete: ["studio", "protect"], enterprise: ["complete"]
  };
  for (const [id, expected] of Object.entries(components)) assert.deepEqual(commercialOffer(id).includes, expected);
  const included = commercialCoverage(selection("complete", "app", "backend", "automation", "workspace-30"), true);
  assert.equal(included.limits["hosting.sites"], 3);
  assert.equal(included.limits["postgresql.dataApiUnits"], 500_000);
  assert.equal(included.limits["objects.reads"], 500_000);
  assert.equal(included.limits["objects.writesOrLists"], 50_000);
  assert.equal(included.limits["functions.gbMilliseconds"], 50_000_000);
  assert.equal(included.limits["automation.completedJobs"], 5000);
  assert.equal(included.limits["agents.completedWork"], 500);
  assert.equal(included.limits["workspace.concurrent"], 1);
  assert.equal(included.limits["compute.concurrent"], 1);
  assert.equal(included.limits["security.credentialOperations"], 20_000);
  assert.equal(included.limits["observability.emailAlerts"], 500);
  assert.equal(included.limits["recovery.isolatedRestoreValidations"], 1);
  assert.ok(included.overlappingOfferIds.includes("workspace-30"));
  const higherWorkspace = commercialCoverage(selection("developer", "workspace-100"), true);
  assert.equal(higherWorkspace.limits["workspace.activeHours"], 100);
  assert.equal(higherWorkspace.limits["workspace.concurrent"], 1);
  assert.equal(commercialCoverage(selection("enterprise"), true), null);
  const agreed = commercialCoverage([{ ...selection("enterprise")[0], agreementVerified: true }], true);
  assert.equal(agreed.includedOfferIds.filter(id => id === "complete").length, 1);
});

test("conditional rates preserve precise fractional cents and conditional or deferred offers never grant coverage", () => {
  for (const [id, beta, standard] of [["model-text-input", 150_000, 200_000], ["model-text-output", 400_000, 600_000],
    ["model-embeddings", 15_000, 20_000]]) {
    assert.deepEqual(commercialOffer(id).targetRate, { perTokens: 1_000_000, betaUsdMicros: beta, standardUsdMicros: standard });
  }
  const inactive = commercialCatalog.sections.flatMap(section => section.offers.filter(offer => offer.unavailableReason));
  assert.equal(inactive.length, 11);
  for (const offer of inactive) assert.equal(commercialCoverage(selection(offer.id), true), null, offer.id);
  assert.equal(commercialOffer("prepaid").proposedMinimumUsdMicros, 5_000_000);
  assert.equal(commercialOffer("prepaid").automaticReplenishmentDefault, false);
});

test("Enterprise uses both minimums, disclosed direct-cost targets and a 60% quote rounded up to a cent", () => {
  const terms = commercialOffer("enterprise");
  const costs = supportLabor => ({ infrastructure: 65_000_000, supportLabor, monitoring: 0, backups: 0, commercialFees: 0, contractOperations: 0 });
  assert.deepEqual(terms.directCostAtMinimum, { interval: "month", betaUsdMicros: 199_600_000, standardUsdMicros: 319_600_000 });
  const twoHours = costs(120_000_000);
  const fourHours = costs(240_000_000);
  assert.deepEqual(enterpriseQuote("beta", twoHours), { state: "quote-calculation", tier: "beta", currency: "USD", directCostUsdMicros: 185_000_000,
    monthlyMinimumUsdMicros: 499_000_000, monthlyQuoteUsdMicros: 499_000_000, contributionMarginBps: 6292, targetMarginBps: 6000 });
  assert.equal(enterpriseQuote("standard", twoHours).contributionMarginBps, 7684);
  assert.equal(enterpriseQuote("standard", twoHours).monthlyQuoteUsdMicros, 799_000_000);
  assert.equal(enterpriseQuote("beta", fourHours).monthlyQuoteUsdMicros, 762_500_000);
  assert.equal(enterpriseQuote("standard", fourHours).monthlyQuoteUsdMicros, 799_000_000);
  assert.equal(enterpriseQuote("beta", costs(240_000_001)).monthlyQuoteUsdMicros, 762_510_000);
  assert.equal(enterpriseQuote("beta", { infrastructure: 65_000_000 }), null);
});
