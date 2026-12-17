import { createCatalogObservedHost } from "./original/catalog-decline-observed-host.ts";
import { createCatalogPresentationCheckpointReader } from "./original/catalog-decline-presentation-checkpoint.ts";
import { createCatalogPresentationRelease } from "./original/catalog-decline-host.ts";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const sha = /^[a-f0-9]{64}$/;
const version = /^[1-9][0-9]{0,18}$/;
const scopeFields = ["organization", "project", "application", "environment"];
const keyFields = [...scopeFields, "sponsorId", "connectionId", "workId", "workVersion", "attempt",
  "threadId", "proposalId", "proposalDigest"];

const recordPresentationSql = "SELECT CAST(private.record_cloud_catalog_presentation_v1(" +
  "CAST(:attemptKey AS jsonb), CAST(:presentationRef AS uuid)) AS text)";
const closeChoiceSql = "SELECT CAST(private.close_cloud_catalog_choice_v1(" +
  "CAST(:attemptKey AS jsonb), CAST(:observation AS jsonb)) AS text)";

const matches = (value, pattern) => typeof value === "string" && pattern.test(value);
const sameKey = (left, right) => left && right && keyFields.every(field => left[field] === right[field]);

function checkedScope(scope) {
  if (!matches(scope?.organization, uuid) ||
      ![scope?.project, scope?.application, scope?.environment].every(value => matches(value, slug))) {
    throw new TypeError("A registered Cloud scope is required.");
  }
  return Object.freeze(Object.fromEntries(scopeFields.map(field => [field, scope[field]])));
}

function canonicalKey(key, scope) {
  if (!key || !scopeFields.every(field => key[field] === scope[field]) ||
      ![key.sponsorId, key.connectionId, key.workId, key.threadId, key.proposalId].every(value => matches(value, uuid)) ||
      key.sponsorId === key.connectionId || key.threadId === key.proposalId ||
      key.attempt !== 1 || !matches(key.workVersion, version) || !matches(key.proposalDigest, sha)) return null;
  return Object.freeze(Object.fromEntries(keyFields.map(field => [field, key[field]])));
}

function requiredFunctions(object, names) {
  if (typeof object !== "object" || object === null || names.some(name => typeof object[name] !== "function")) {
    throw new TypeError("The protected catalog host requires its original transports and native Work ports.");
  }
}

function workRecord(scalar) {
  if (scalar === null) return null;
  if (typeof scalar !== "string" || scalar.length > 2048) throw new TypeError("Invalid original Work response.");
  return JSON.parse(scalar);
}

/** The caller owns a protected function-only native connection. SQL remains fixed. */
export function createCatalogSponsorNativePorts({ queryCheckpoint, queryRecordPresentation, queryCloseChoice }) {
  requiredFunctions({ queryCheckpoint, queryRecordPresentation, queryCloseChoice },
    ["queryCheckpoint", "queryRecordPresentation", "queryCloseChoice"]);
  return Object.freeze({
    readCheckpoint: createCatalogPresentationCheckpointReader(queryCheckpoint, { requireAuthoritativeRead: true }),
    async recordPresentation(key, presentationRef) {
      return workRecord(await queryRecordPresentation(recordPresentationSql, {
        attemptKey: JSON.stringify(key), presentationRef
      }));
    },
    async closeChoice(key, observation) {
      return workRecord(await queryCloseChoice(closeChoiceSql, {
        attemptKey: JSON.stringify(key), observation: JSON.stringify(observation)
      }));
    }
  });
}

/** Compose existing Work with its protected release, sponsor ingress and independent observation streams. */
export function createCatalogSponsorEntry({ scope: inputScope, native, release, sponsorInput, observation }) {
  const scope = checkedScope(inputScope);
  requiredFunctions(native, ["readCheckpoint", "recordPresentation", "closeChoice"]);
  requiredFunctions(release, ["withCurrentReleasedHost", "publishOnce"]);
  requiredFunctions(sponsorInput, ["appendChoiceOnce", "readChoice"]);
  requiredFunctions(observation, ["readTerminal", "readObservationWindows"]);

  const makeHost = (readPublication, publishOnce) => createCatalogObservedHost({
    readCheckpoint: key => native.readCheckpoint(key),
    recordPresentation: (key, ref) => native.recordPresentation(key, ref),
    closeChoice: (key, packet) => native.closeChoice(key, packet),
    readPublication, publishOnce,
    readChoice: key => sponsorInput.readChoice(key),
    readTerminal: (key, choiceRef) => observation.readTerminal(key, choiceRef),
    readObservationWindows: (key, refs) => observation.readObservationWindows(key, refs)
  });

  // The HTTP readback cannot create a publication even if the checkpoint is missing.
  const readOnlyHost = makeHost(async () => null, async () => null);

  async function startPresentation(input, assertCurrentSponsor) {
    const key = canonicalKey(input, scope);
    if (!key || typeof assertCurrentSponsor !== "function" || await assertCurrentSponsor() !== key.sponsorId) return null;
    const recorded = await native.readCheckpoint(key);
    if (recorded !== null) return readOnlyHost.capturePresentation(key);
    if (typeof release.readPublishedPresentation === "function") {
      const published = await release.readPublishedPresentation(key);
      if (published !== null) {
        const observed = structuredClone(published);
        if (await assertCurrentSponsor() !== key.sponsorId) return null;
        return createCatalogPresentationRelease({
          readCheckpoint: selected => native.readCheckpoint(selected),
          readRelease: async () => observed,
          recordPresentation: async (selected, ref) => await assertCurrentSponsor() === key.sponsorId
            ? native.recordPresentation(selected, ref) : null
        })(key);
      }
    }
    // The provider invokes this callback inside the original active released lifetime.
    // It supplies the original execution capability and appends the actually released output.
    return release.withCurrentReleasedHost(key, async execution => {
      if (!sameKey(execution?.key, key) || typeof execution.checkReleasedPublication !== "function" ||
          await assertCurrentSponsor() !== key.sponsorId) return null;
      const host = makeHost(async selected => sameKey(selected, key) ? {
        key, checkReleasedPublication: async () => {
          if (await assertCurrentSponsor() !== key.sponsorId) throw new Error("Sponsor session is no longer current.");
          await execution.checkReleasedPublication();
        }
      } : null, async (selected, proposal) => {
        if (!sameKey(selected, key)) return null;
        return release.publishOnce(execution, key, proposal);
      });
      return host.capturePresentation(key);
    });
  }

  async function readPresentation(input) {
    const key = canonicalKey(input, scope);
    return key ? readOnlyHost.capturePresentation(key) : null;
  }

  async function submitSponsorChoice({ key: input, presentationRef, choice }, assertCurrentSponsor) {
    const key = canonicalKey(input, scope);
    if (!key || !matches(presentationRef, uuid) || !["approve", "decline"].includes(choice) ||
        typeof assertCurrentSponsor !== "function" || await assertCurrentSponsor() !== key.sponsorId) return null;

    const persisted = await readOnlyHost.capturePresentation(key);
    if (persisted?.presentationRef !== presentationRef || persisted.workVersion !== key.workVersion ||
        await assertCurrentSponsor() !== key.sponsorId) return null;

    // This is the actual, verified Accounts input. The authenticated transport
    // owns its stable event reference, ordering and replay check. No request fields
    // can claim a receipt, terminal, coverage, sequence or past verification.
    const inputEvent = Object.freeze({ key, actorId: key.sponsorId, presentationRef, choice });
    if (await sponsorInput.appendChoiceOnce(inputEvent) !== true || await assertCurrentSponsor() !== key.sponsorId) {
      return null;
    }
    return readOnlyHost.submitCatalogSponsorChoice({ key, presentationRef, choice });
  }

  return Object.freeze({
    scope, startPresentation, readPresentation, submitSponsorChoice
  });
}

