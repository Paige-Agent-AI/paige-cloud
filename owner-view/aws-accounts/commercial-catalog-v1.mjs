const USD = cents => cents * 10_000;
const month = (beta, standard) => ({ interval: "month", betaUsdMicros: USD(beta), standardUsdMicros: USD(standard) });
const monthly = (id, name, beta, standard, details = {}) => ({ id, name, status: "approved_terms", price: month(beta, standard), ...details });
const inactive = (id, name, status, unavailableReason, details = {}) => ({ id, name, status, unavailableReason, ...details });

const freeWebsite = { "hosting.sites": 1, "hosting.buildSeconds": 3000, "hosting.releases": 10,
  "hosting.transferBytes": 5_000_000_000, "hosting.storageBytes": 1_000_000_000, "hosting.previews": 2 };
const workspaceRuntime = { concurrent: 1, burstableVcpus: 2, memoryGiB: 2, temporaryDiskGiB: 10 };
const section = (id, title, offers, policy = {}) => ({ id, title, offers, policy });

function freeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

// Internal owner-approved terms. An approved price or allowance is neither an
// active checkout offer nor evidence that an account can use a service.
export const commercialCatalog = freeze({
  schema: "paige.cloud.commercial-catalog.v1", revision: "2026-12-16.2", version: "1.0", ownerApprovedOn: "2026-12-16",
  currency: "USD", units: { money: "usd-micros", gb: 1_000_000_000, mb: 1_000_000 },
  policy: { monthlyPricing: true, betaProtectionMonths: 12, betaAnchor: "first-paid-activation", betaAppliesTo: "price",
    changeRequiresAgreement: true, advanceNoticeRequired: true, automaticPaidUpgrades: false, automaticOverageBilling: false,
    freePerBillingAccount: 1, selfServiceCancellationRequired: true, privateTerms: true },
  sections: [
    section("free", "Free account", [monthly("free", "Free", 0, 0, {
      coverage: "baseline", limits: freeWebsite, commercialStaticSite: true, permanent: true
    })], { validationActiveSites: 100, typicalSubsidyBelowUsdMicros: 250_000, fullSubsidyBelowUsdMicros: 1_000_000,
      actualCost: "unverified", cohortFunding: "unverified" }),
    section("build-deploy", "Build & Deploy", [
      monthly("extra-website", "Extra website", 300, 400, { coverage: "increment", limits: freeWebsite }),
      monthly("build-pack", "Build pack", 300, 400, { coverage: "increment", limits: { "hosting.buildSeconds": 6000, "hosting.releases": 20 } }),
      monthly("transfer-pack", "Transfer pack", 300, 400, { coverage: "increment", limits: { "hosting.transferBytes": 10_000_000_000, "hosting.httpsRequests": 100_000 } }),
      monthly("release-history", "Release history", 200, 300, { coverage: "increment", limits: { "hosting.historyBytes": 5_000_000_000 },
        retention: { maximumDays: 30, recentReleasesPerSite: 10, withinCapacity: true } }),
      monthly("launch", "Launch", 900, 1200, { coverage: "baseline", includesFree: true, extendedHistory: true, limits: {
        "hosting.sites": 3, "hosting.buildSeconds": 15000, "hosting.releases": 50, "hosting.transferBytes": 25_000_000_000,
        "hosting.httpsRequests": 400_000, "hosting.storageBytes": 8_000_000_000, "hosting.previews": 6
      } })
    ], { existingDomainConnectionsPerSite: 1, managedTls: true, automaticGitHubDeployment: true, basicRollback: true,
      domainRegistrationAndRenewalSeparate: true, verifyCountingBeforeActivation: ["failed-build", "retry", "preview", "rollback"],
      requiresRemainingCoverageBeforePublish: true }),
    section("backend", "Database, Storage & Backend", [
      monthly("postgresql", "PostgreSQL", 900, 1200, { coverage: "baseline", shared: true, limits: { "postgresql.databases": 1,
        "postgresql.storageBytes": 5_000_000_000, "postgresql.outboundBytes": 2_000_000_000,
        "postgresql.ioOperations": 2_000_000, "postgresql.dataApiUnits": 500_000 } }),
      monthly("object-storage", "Object storage", 500, 700, { coverage: "baseline", versionsIncluded: true, limits: {
        "objects.storageBytes": 25_000_000_000, "objects.outboundBytes": 10_000_000_000, "objects.writesOrLists": 50_000, "objects.reads": 500_000 } }),
      monthly("functions", "Functions", 600, 800, { coverage: "baseline", limits: { "functions.calls": 1_000_000,
        "functions.gbMilliseconds": 50_000_000, "functions.outboundBytes": 5_000_000_000, "functions.logBytes": 1_000_000_000 } }),
      monthly("backend", "Backend", 1700, 2200, { includes: ["postgresql", "object-storage", "functions"] }),
      inactive("free-database", "Free database allowance", "deferred", "offer-deferred"),
      inactive("free-functions", "Free function allowance", "deferred", "offer-deferred")
    ], { dedicatedDatabase: "enterprise-quote", activationRequires: ["tenant-isolation", "shared-costs", "storage-delivery-costs", "function-recovery-costs"] }),
    section("compute", "Compute & Workspaces", [
      monthly("workspace-30", "Workspace 30", 500, 700, { coverage: "baseline", runtime: workspaceRuntime, limits: {
        "workspace.activeHours": 30, "workspace.starts": 60, "workspace.savedStateBytes": 1_000_000_000, "workspace.outboundBytes": 2_000_000_000, "workspace.concurrent": 1 } }),
      monthly("workspace-100", "Workspace 100", 1200, 1600, { coverage: "baseline", runtime: workspaceRuntime, limits: {
        "workspace.activeHours": 100, "workspace.starts": 200, "workspace.savedStateBytes": 5_000_000_000, "workspace.outboundBytes": 5_000_000_000, "workspace.concurrent": 1 } }),
      monthly("compute-50", "Compute 50", 800, 1000, { coverage: "baseline", runtime: { concurrent: 1, vcpus: 1, memoryGb: 2 }, limits: {
        "compute.taskHours": 50, "compute.starts": 100, "compute.concurrent": 1, "compute.outboundBytes": 5_000_000_000, "compute.logBytes": 500_000_000 } }),
      monthly("developer", "Developer", 1100, 1500, { includes: ["workspace-30", "compute-50"] }),
      inactive("workspace-intro-hour", "Introductory hour", "concept", "activation-unapproved", { proposedActiveHours: 1 }),
      inactive("always-on", "Always-on", "deferred", "offer-deferred")
    ], { activationRequires: ["automatic-shutdown", "independent-termination", "measured-costs"] }),
    section("intelligence", "Intelligence & Automation", [
      monthly("automation", "Automation", 600, 800, { coverage: "baseline", limits: { "automation.completedJobs": 5000,
        "automation.workflowActions": 50_000, "automation.gbSeconds": 5000, "automation.logBytes": 500_000_000, "automation.resultBytes": 1_000_000_000 } }),
      monthly("agent-execution", "Agent Execution", 500, 700, { coverage: "baseline", runtime: { concurrent: 1, vcpus: 1, memoryGb: 2 }, limits: {
        "agents.completedWork": 500, "agents.aggregateHours": 10, "agents.concurrent": 1, "agents.logBytes": 500_000_000, "agents.resultBytes": 1_000_000_000 } }),
      monthly("automation-agents", "Automation + Agents", 900, 1200, { includes: ["automation", "agent-execution"] }),
      inactive("model-text-input", "Text input", "conditional", "model-and-cost-qualification-required", { targetRate: { perTokens: 1_000_000, betaUsdMicros: 150_000, standardUsdMicros: 200_000 } }),
      inactive("model-text-output", "Text output", "conditional", "model-and-cost-qualification-required", { targetRate: { perTokens: 1_000_000, betaUsdMicros: 400_000, standardUsdMicros: 600_000 } }),
      inactive("model-embeddings", "Embeddings", "conditional", "model-and-cost-qualification-required", { targetRate: { perTokens: 1_000_000, betaUsdMicros: 15_000, standardUsdMicros: 20_000 } }),
      inactive("advanced-reasoning", "Advanced reasoning", "deferred", "offer-deferred"),
      inactive("prepaid", "Prepaid balances", "concept", "legal-and-financial-review-required", { proposedMinimumUsdMicros: 5_000_000, automaticReplenishmentDefault: false })
    ], { inferenceIsSeparate: true, noSecondExecutionFor: ["reopen", "same-intent", "platform-recovery"], reconcileBeforeSettlement: true }),
    section("protection", "Security, Observability & Recovery", [
      monthly("security-plus", "Security Plus", 600, 800, { coverage: "baseline", limits: { "security.additionalSecrets": 5,
        "security.credentialOperations": 20_000, "security.auditIngestBytes": 500_000_000 }, auditHistoryDays: 90 }),
      monthly("observability-plus", "Observability Plus", 700, 900, { coverage: "baseline", limits: { "observability.additionalLogBytes": 3_000_000_000,
        "observability.scanBytes": 50_000_000_000, "observability.customMetricSeries": 3, "observability.standardAlarms": 5,
        "observability.emailAlerts": 500 }, retentionDays: 30, incidentHistory: true }),
      monthly("recovery-plus", "Recovery Plus", 500, 700, { coverage: "baseline", requires: ["eligible-managed-database"], limits: {
        "recovery.eligibleDatabases": 1, "recovery.maxDatabaseBytes": 5_000_000_000, "recovery.additionalWeeklyBackups": 4,
        "recovery.backupBytes": 20_000_000_000, "recovery.isolatedRestoreValidations": 1 } }),
      monthly("protect", "Protect", 1500, 2000, { includes: ["security-plus", "observability-plus", "recovery-plus"] }),
      inactive("point-in-time-recovery", "Point-in-time recovery", "deferred", "offer-deferred")
    ], { included: ["account-protection", "mfa", "revocation", "usage-and-cost-visibility", "spending-warnings", "basic-logs", "rollback", "basic-database-recovery"],
      duplicateMetering: false }),
    section("bundles", "Bundled Subscriptions", [
      monthly("app", "App", 2400, 3000, { includes: ["launch", "backend"] }),
      monthly("studio", "Studio", 3900, 5200, { includes: ["app", "developer", "automation-agents"], recommended: true }),
      monthly("complete", "Complete", 5200, 6900, { includes: ["studio", "protect"] }),
      inactive("annual", "Annual subscriptions", "deferred", "measured-costs-required")
    ], { equivalentCoverageSavings: true, replaceOverlappingChargesWithConsent: true, discloseDowngradeImpact: true,
      separateCategoryOffers: ["launch", "backend", "developer", "automation-agents", "protect"] }),
    section("enterprise", "Enterprise", [{ id: "enterprise", name: "Enterprise", status: "quote_only", includes: ["complete"],
      minimum: month(49900, 79900), directCostAtMinimum: month(19960, 31960), targetMarginBps: 6000,
      quoteScope: "organization", includedServices: ["named-business-hours-support-contact", "governance-reviews", "negotiated-capacity-planning"],
      separatelyQualified: ["dedicated-resources", "migration", "staffed-incident-response", "contractual-service-levels"],
      costs: ["infrastructure", "supportLabor", "monitoring", "backups", "commercialFees", "contractOperations"],
      unlimitedCapacity: false, deliverablesAndLimitsInOrder: true, writtenAgreementBeforeIncreases: true,
      ordinarySelfServiceDeployment: true }])
  ]
});

const offers = new Map(commercialCatalog.sections.flatMap(({ offers }) => offers.map(offer => [offer.id, offer])));
export const commercialOffer = id => offers.get(id) ?? null;

export function commercialCoverage(purchases, eligibleFree) {
  if (typeof eligibleFree !== "boolean" || !Array.isArray(purchases)) return null;
  const receipts = new Map();
  const included = new Set();
  const entitlement = new Set();
  const increments = new Map();
  const overlap = new Set();
  if (eligibleFree) entitlement.add("free");

  for (const purchase of purchases) {
    const { receiptId, offerId, units } = purchase ?? {};
    const offer = commercialOffer(offerId);
    if (typeof receiptId !== "string" || !receiptId || !offer || offerId === "free" ||
        !["approved_terms", "quote_only"].includes(offer.status) || !Number.isSafeInteger(units) || units < 1 ||
        (offer.status === "quote_only" && purchase.agreementVerified !== true) ||
        (offer.coverage !== "increment" && units !== 1)) return null;
    const prior = receipts.get(receiptId);
    if (prior) {
      if (prior.offerId !== offerId || prior.units !== units) return null;
      continue;
    }
    receipts.set(receiptId, { offerId, units });
    if (offer.coverage === "increment") {
      const total = (increments.get(offerId) ?? 0) + units;
      if (!Number.isSafeInteger(total)) return null;
      increments.set(offerId, total);
    } else {
      if (entitlement.has(offerId)) overlap.add(offerId);
      entitlement.add(offerId);
    }
  }

  function expand(id) {
    if (included.has(id)) {
      overlap.add(id);
      return;
    }
    included.add(id);
    const offer = offers.get(id);
    offer.includes?.forEach(expand);
  }
  entitlement.forEach(expand);

  const limits = {};
  for (const id of included) {
    const offer = offers.get(id);
    for (const [meter, quantity] of Object.entries(offer.limits ?? {})) {
      limits[meter] = Math.max(limits[meter] ?? 0, quantity);
    }
  }
  for (const [id, units] of increments) {
    for (const [meter, quantity] of Object.entries(offers.get(id).limits)) {
      const total = (limits[meter] ?? 0) + quantity * units;
      if (!Number.isSafeInteger(total)) return null;
      limits[meter] = total;
    }
  }
  return { includedOfferIds: [...included, ...increments.keys()].sort(), overlappingOfferIds: [...overlap].sort(), limits };
}

export function enterpriseQuote(tier, costsUsdMicros) {
  const terms = commercialOffer("enterprise");
  if (!["beta", "standard"].includes(tier) || !costsUsdMicros ||
      Object.keys(costsUsdMicros).length !== terms.costs.length ||
      !terms.costs.every(name => Number.isSafeInteger(costsUsdMicros[name]) && costsUsdMicros[name] >= 0)) return null;
  const cost = terms.costs.reduce((sum, name) => sum + BigInt(costsUsdMicros[name]), 0n);
  const minimum = BigInt(terms.minimum[`${tier}UsdMicros`]);
  // 60% margin means cost is at most 40% of price. Round quotes up to a cent.
  const atTarget = ((cost * 5n + 19_999n) / 20_000n) * 10_000n;
  const quote = atTarget > minimum ? atTarget : minimum;
  if (quote > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return { state: "quote-calculation", tier, currency: "USD", directCostUsdMicros: Number(cost),
    monthlyMinimumUsdMicros: Number(minimum), monthlyQuoteUsdMicros: Number(quote),
    contributionMarginBps: Number(((quote - cost) * 10000n) / quote), targetMarginBps: terms.targetMarginBps };
}
