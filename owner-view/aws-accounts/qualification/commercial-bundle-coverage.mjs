import { commercialCatalog, commercialCoverage, commercialOffer } from "../commercial-catalog-v1.mjs";

const section = commercialCatalog.sections.find(entry => entry.id === "bundles");
const categories = section.policy.separateCategoryOffers.map(commercialOffer);
const bundleTerms = new Map(section.offers.filter(offer => offer.status === "approved_terms").map(offer => [offer.name, offer]));

// Inputs describe normalized category coverage from the original catalog.
// Individually purchased add-on units and effective subscription prices are
// owned by the existing entitlement and billing sources, outside this preview.
function coverage(selection) {
  const { bundle, individualCategories } = selection ?? {};
  if (bundle !== null && !bundleTerms.has(bundle)) return null;
  if (!Array.isArray(individualCategories) || individualCategories.some(name => !categories.some(category => category.name === name))) return null;

  const selectedBundle = bundleTerms.get(bundle);
  const purchases = categories.filter(category => individualCategories.includes(category.name))
    .map(category => ({ receiptId: category.id, offerId: category.id, units: 1 }));
  if (selectedBundle) purchases.push({ receiptId: selectedBundle.id, offerId: selectedBundle.id, units: 1 });
  const { includedOfferIds, overlappingOfferIds, limits } = commercialCoverage(purchases, true);
  return {
    bundle,
    categoryCoverage: categories.filter(category => includedOfferIds.includes(category.id)).map(category => category.name),
    overlappingCategories: categories.filter(category => overlappingOfferIds.includes(category.id)).map(category => category.name),
    freeIncluded: true,
    includedHosting: {
      sites: limits["hosting.sites"], buildMinutes: limits["hosting.buildSeconds"] / 60, productionReleases: limits["hosting.releases"],
      transferGb: limits["hosting.transferBytes"] / commercialCatalog.units.gb, storageGb: limits["hosting.storageBytes"] / commercialCatalog.units.gb,
      privatePreviews: limits["hosting.previews"], httpsRequests: limits["hosting.httpsRequests"] ?? null, extendedHistory: includedOfferIds.includes("launch")
    },
    approvedOffer: selectedBundle ? {
      currency: commercialCatalog.currency, betaMonthlyCents: selectedBundle.price.betaUsdMicros / 10_000,
      standardMonthlyCents: selectedBundle.price.standardUsdMicros / 10_000, recommended: selectedBundle.recommended === true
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
