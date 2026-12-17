import { createCatalogProposalPreparation } from "./catalog-proposal-preparation.mjs";
import { createCatalogSponsorEntry, createCatalogSponsorNativePorts } from "./catalog-sponsor-entry.mjs";
import { resolveCatalogHostBinding } from "./original/catalog-decline-host.ts";
import { bindOriginalCatalogRelease } from "./original-release-binding.mjs";

const protectedCheckpointSql =
  "SELECT private.read_cloud_catalog_presentation_checkpoint_v1(CAST(:attemptKey AS jsonb)) AS result";

/** Bind the independently authenticated protected Work and transport clients at startup. */
export function createCatalogSponsorRuntime({ scope, work, originalRelease, sponsorInput, observation, clock }) {
  const workPorts = ["prepare", "readExisting", "readChoiceReceipt", "readCheckpoint", "recordPresentation", "closeChoice"];
  if (workPorts.some(name => typeof work?.[name] !== "function")) {
    throw new TypeError("The complete scoped Work client is required.");
  }
  const originalLifetime = bindOriginalCatalogRelease(originalRelease ?? {});
  if (typeof originalRelease.readPublishedPresentation !== "function") {
    throw new TypeError("The authoritative original publication reader is required.");
  }
  const release = Object.freeze({
    ...originalLifetime,
    readPublishedPresentation: key => originalRelease.readPublishedPresentation(key)
  });
  const native = createCatalogSponsorNativePorts({
    queryCheckpoint: (_, input) => work.readCheckpoint(protectedCheckpointSql, input),
    queryRecordPresentation: (sql, input) => work.recordPresentation(sql, input),
    queryCloseChoice: (sql, input) => work.closeChoice(sql, input)
  });
  return Object.freeze({
    catalogProposalPreparation: createCatalogProposalPreparation({
      resolveCatalogHostBinding,
      queryOne: (sql, input) => work.prepare(sql, input),
      readQueryOne: (sql, input) => work.readExisting(sql, input),
      readChoiceReceiptQueryOne: (sql, input) => work.readChoiceReceipt(sql, input),
      clock
    }),
    catalogSponsorEntry: createCatalogSponsorEntry({ scope, native, release, sponsorInput, observation })
  });
}

