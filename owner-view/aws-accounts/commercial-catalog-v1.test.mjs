import assert from "node:assert/strict";
import { test } from "node:test";
import { commercialCatalog, commercialCoverage, commercialOffer, enterpriseQuote } from "./commercial-catalog-v1.mjs";

const selection = (...ids) => ids.map((offerId, index) => ({ receiptId: `receipt-${index}`, offerId, units: 1 }));
const monthlyOffers = ["free", "extra-website", "build-pack", "transfer-pack", "release-history", "launch", "postgresql",
  "object-storage", "functions", "backend", "workspace-30", "workspace-100", "compute-50", "developer", "automation",
  "agent-execution", "automation-agents", "security-plus", "observability-plus", "recovery-plus", "protect", "app", "studio", "complete"];

test("the catalog has eight machine-readable sections and withholds all protected monthly terms", () => {
  assert.deepEqual(commercialCatalog.sections.map(section => section.id), ["free", "build-deploy", "backend", "compute", "intelligence", "protection", "bundles", "enterprise"]);
  assert.deepEqual(JSON.parse(JSON.stringify(commercialCatalog)), commercialCatalog);
  assert.deepEqual(commercialCatalog.sections.flatMap(section => section.offers.filter(offer => offer.price).map(offer => offer.id)).sort(), [...monthlyOffers].sort());
  for (const id of monthlyOffers) {
    assert.deepEqual(commercialOffer(id).price, { interval: "month", state: "protected" }, id);
  }
  assert.equal(commercialCatalog.sections[0].policy.subsidyTargets, "protected");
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

test("conditional identifiers keep the denominator and never disclose a rate or grant coverage", () => {
  for (const id of ["model-text-input", "model-text-output", "model-embeddings"]) {
    assert.deepEqual(commercialOffer(id).targetRate, { perTokens: 1_000_000, state: "protected" });
  }
  const inactive = commercialCatalog.sections.flatMap(section => section.offers.filter(offer => offer.unavailableReason));
  assert.equal(inactive.length, 11);
  for (const offer of inactive) assert.equal(commercialCoverage(selection(offer.id), true), null, offer.id);
  assert.equal(commercialOffer("prepaid").minimumState, "protected");
  assert.equal(commercialOffer("prepaid").automaticReplenishmentDefault, false);
});

test("Enterprise requires a current protected minimum and margin for either tier and rounds up to a cent", () => {
  const terms = commercialOffer("enterprise");
  const costs = supportLabor => ({ infrastructure: 0, supportLabor, monitoring: 0, backups: 0, commercialFees: 0, contractOperations: 0 });
  const synthetic = { state: "approved", catalogRevision: commercialCatalog.revision,
    monthlyMinimumUsdMicros: { beta: 720_000_000, standard: 820_000_000 }, targetMarginBps: 5000 };
  assert.deepEqual(terms.minimum, { interval: "month", state: "protected" });
  assert.equal(terms.directCostAtMinimum, "protected");
  assert.equal(terms.targetMargin, "protected");
  assert.equal(enterpriseQuote("beta", costs(350_000_000)), null);
  assert.equal(enterpriseQuote("beta", costs(350_000_000), { ...synthetic, catalogRevision: "expired" }), null);
  assert.equal(enterpriseQuote("beta", costs(350_000_000), synthetic).monthlyQuoteUsdMicros, 720_000_000);
  assert.equal(enterpriseQuote("standard", costs(350_000_000), synthetic).monthlyQuoteUsdMicros, 820_000_000);
  const rounded = enterpriseQuote("beta", costs(361_000_001), synthetic);
  assert.equal(rounded.monthlyQuoteUsdMicros, 722_010_000);
  assert.equal(rounded.contributionMarginBps, synthetic.targetMarginBps);
  assert.equal(enterpriseQuote("beta", { infrastructure: 1 }, synthetic), null);
});
