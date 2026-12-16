import assert from "node:assert/strict";
import { test } from "node:test";
import { previewCommercialBundleTransition } from "./commercial-bundle-coverage.mjs";

const selection = (bundle, ...individualCategories) => ({ bundle, individualCategories });
const free = selection(null);

test("approved bundles nest the five original categories and keep Free once", () => {
  const expected = [
    ["App", ["Launch", "Backend"], 2400, 3000, false],
    ["Studio", ["Launch", "Backend", "Developer", "Automation + Agents"], 3900, 5200, true],
    ["Complete", ["Launch", "Backend", "Developer", "Automation + Agents", "Protect"], 5200, 6900, false]
  ];
  for (const [name, categories, betaMonthlyCents, standardMonthlyCents, recommended] of expected) {
    const { proposed } = previewCommercialBundleTransition(free, selection(name));
    assert.deepEqual(proposed.categoryCoverage, categories);
    assert.deepEqual(proposed.approvedOffer, { currency: "USD", betaMonthlyCents, standardMonthlyCents, recommended });
    assert.equal(proposed.freeIncluded, true);
  }
});

test("duplicate Launch or Backend coverage is presented once for explicit replacement review", () => {
  const result = previewCommercialBundleTransition(selection(null, "Launch", "Backend"),
    selection("App", "Launch", "Launch", "Backend"));
  assert.equal(result.state, "review-required");
  assert.deepEqual(result.proposed.categoryCoverage, ["Launch", "Backend"]);
  assert.deepEqual(result.proposed.overlappingCategories, ["Launch", "Backend"]);
  assert.deepEqual(result.hostingImpact, []);
  assert.deepEqual(result.proposed.includedHosting, { sites: 3, buildMinutes: 250, productionReleases: 50,
    transferGb: 25, storageGb: 8, privatePreviews: 6, httpsRequests: 400_000, extendedHistory: true });
});

test("downgrading retains separate category purchases and shows every changed hosting limit", () => {
  const result = previewCommercialBundleTransition(selection("Complete", "Protect"), selection(null, "Protect"));
  assert.deepEqual(result.proposed.categoryCoverage, ["Protect"]);
  assert.deepEqual(result.removedCategories, ["Launch", "Backend", "Developer", "Automation + Agents"]);
  assert.deepEqual(result.proposed.includedHosting, { sites: 1, buildMinutes: 50, productionReleases: 10,
    transferGb: 5, storageGb: 1, privatePreviews: 2, httpsRequests: null, extendedHistory: false });
  assert.equal(result.hostingImpact.length, 8);
  assert.equal(result.state, "review-required");
});

test("category coverage from a retained individual Launch purchase survives bundle cancellation", () => {
  const result = previewCommercialBundleTransition(selection("Studio", "Launch"), selection(null, "Launch"));
  assert.ok(result.proposed.categoryCoverage.includes("Launch"));
  assert.deepEqual(result.hostingImpact, []);
});

test("unknown subscription input does not project eligibility", () => {
  assert.deepEqual(previewCommercialBundleTransition(selection("Solo"), free), { state: "unavailable" });
  assert.deepEqual(previewCommercialBundleTransition(free, selection("App", "unspecified allowance")), { state: "unavailable" });
  assert.deepEqual(previewCommercialBundleTransition(free, {}), { state: "unavailable" });
});
