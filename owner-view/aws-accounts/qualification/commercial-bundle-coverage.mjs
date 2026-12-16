const categories = ["Launch", "Backend", "Developer", "Automation + Agents", "Protect"];
const bundleTerms = new Map([
  ["App", { categories: categories.slice(0, 2), betaMonthlyCents: 2400, standardMonthlyCents: 3000 }],
  ["Studio", { categories: categories.slice(0, 4), betaMonthlyCents: 3900, standardMonthlyCents: 5200, recommended: true }],
  ["Complete", { categories: categories.slice(), betaMonthlyCents: 5200, standardMonthlyCents: 6900 }]
]);

const freeHosting = Object.freeze({ sites: 1, buildMinutes: 50, productionReleases: 10, transferGb: 5,
  storageGb: 1, privatePreviews: 2, httpsRequests: null, extendedHistory: false });
const launchHosting = Object.freeze({ sites: 3, buildMinutes: 250, productionReleases: 50, transferGb: 25,
  storageGb: 8, privatePreviews: 6, httpsRequests: 400_000, extendedHistory: true });

// Inputs describe normalized category coverage from the original catalog.
// Individually purchased add-on units and effective subscription prices are
// owned by the existing entitlement and billing sources, outside this preview.
function coverage(selection) {
  const { bundle, individualCategories } = selection ?? {};
  if (bundle !== null && !bundleTerms.has(bundle)) return null;
  if (!Array.isArray(individualCategories) || individualCategories.some(category => !categories.includes(category))) return null;

  const selectedBundle = bundleTerms.get(bundle);
  const included = new Set(selectedBundle?.categories);
  const purchased = new Set(individualCategories);
  const active = categories.filter(category => included.has(category) || purchased.has(category));
  return {
    bundle,
    categoryCoverage: active,
    overlappingCategories: categories.filter(category => included.has(category) && purchased.has(category)),
    freeIncluded: true,
    includedHosting: active.includes("Launch") ? launchHosting : freeHosting,
    approvedOffer: selectedBundle ? {
      currency: "USD", betaMonthlyCents: selectedBundle.betaMonthlyCents,
      standardMonthlyCents: selectedBundle.standardMonthlyCents, recommended: selectedBundle.recommended === true
    } : null
  };
}

// A forward or reverse transition is an impact preview. The original billing
// workflow must verify current prices, retain consent and perform any change.
export function previewCommercialBundleTransition(current, proposed) {
  const before = coverage(current);
  const after = coverage(proposed);
  if (!before || !after) return { state: "unavailable" };

  const added = after.categoryCoverage.filter(category => !before.categoryCoverage.includes(category));
  const removed = before.categoryCoverage.filter(category => !after.categoryCoverage.includes(category));
  const hostingImpact = Object.entries(before.includedHosting).flatMap(([meter, previous]) => {
    const next = after.includedHosting[meter];
    return previous === next ? [] : [{ meter, previous, proposed: next }];
  });
  return { state: "review-required", current: before, proposed: after,
    addedCategories: added, removedCategories: removed, hostingImpact };
}
