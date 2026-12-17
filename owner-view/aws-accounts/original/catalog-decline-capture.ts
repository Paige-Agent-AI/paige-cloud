import {
  type CatalogAttemptKey,
  type CatalogHostPorts,
  createCatalogDeclineHostAdapter,
  createCatalogPresentationRelease,
} from "./catalog-decline-host.ts";
import type { projectCatalogDeclineReadback } from "./catalog-decline-readback.ts";
import type { createInteractiveExecution } from "./interactive.ts";

type JournalInput = Parameters<typeof projectCatalogDeclineReadback>[0];
type SponsorChoice = Readonly<{
  key: CatalogAttemptKey;
  actorId: string;
  choice: "approve" | "decline";
  choiceRef: string;
  presentationRef: string;
  sequence: number;
}>;
type SponsorChoiceRequest = Readonly<
  Pick<SponsorChoice, "key" | "presentationRef" | "choice">
>;
type ObservedClosure =
  & Pick<
    JournalInput,
    "terminal" | "presentationCoverage" | "dispatchCoverage" | "intervening"
  >
  & Readonly<{ key: CatalogAttemptKey; choiceRef: string }>;

export type CatalogCapturePorts = Readonly<{
  readCheckpoint: CatalogHostPorts["readJournal"];
  recordPresentation: CatalogHostPorts["recordPresentation"];
  closeChoice: CatalogHostPorts["closeChoice"];
  // Native prepared Work and the authenticated host's original released-scope
  // execution boundary must be resolved together before output is possible.
  readPublication: (key: CatalogAttemptKey) => Promise<
    (
      & { key: CatalogAttemptKey }
      & Pick<
        ReturnType<typeof createInteractiveExecution>,
        "checkReleasedPublication"
      >
    ) | null
  >;
  // The actual host output operation. Return an observed server receipt only
  // on release. This entry owns dedupe/reconciliation for the same Work key.
  publishOnce: (
    key: CatalogAttemptKey,
    proposal: Pick<
      JournalInput["presentation"],
      "operation" | "method" | "path" | "proposalId" | "proposalDigest"
    >,
  ) => Promise<{ presentationRef: string; sequence: number } | null>;
  // Actual verified sponsor input and actual observed closure come from their
  // own host boundaries. Neither port is populated by request assertion.
  readChoice: (key: CatalogAttemptKey) => Promise<SponsorChoice | null>;
  readClosure: (
    key: CatalogAttemptKey,
    choiceRef: string,
    presentationRef: string,
  ) => Promise<ObservedClosure | null>;
}>;

function sameAttempt(a: CatalogAttemptKey | undefined, b: CatalogAttemptKey) {
  return a?.organization === b.organization && a.project === b.project &&
    a.application === b.application &&
    a.environment === b.environment && a.sponsorId === b.sponsorId &&
    a.connectionId === b.connectionId &&
    a.workId === b.workId && a.workVersion === b.workVersion &&
    a.attempt === b.attempt &&
    a.threadId === b.threadId && a.proposalId === b.proposalId &&
    a.proposalDigest === b.proposalDigest;
}

/** Detach a scoped receipt from its producer before another source is read. */
export function snapshotCatalogReceipt<
  T extends { scope: JournalInput["scope"] },
>(
  receipt: T | undefined,
) {
  return receipt?.scope
    ? Object.freeze({ ...receipt, scope: Object.freeze({ ...receipt.scope }) })
    : null;
}

/** Compose the original protected host's release and authenticated choice records. */
export function createCatalogHostCapture(ports: CatalogCapturePorts) {
  const capturePresentation = createCatalogPresentationRelease({
    readCheckpoint: (key) => ports.readCheckpoint(key),
    recordPresentation: (key, ref) => ports.recordPresentation(key, ref),
    async readRelease(key) {
      const output = await ports.readPublication(key);
      if (!output || !sameAttempt(output.key, key)) return null;
      const proposal = Object.freeze({
        operation: "services.catalog.read",
        method: "GET",
        path:
          `/api/cloud/v1/organizations/${key.organization}/projects/${key.project}/applications/${key.application}/environments/${key.environment}/services`,
        proposalId: key.proposalId,
        proposalDigest: key.proposalDigest,
      });
      await output.checkReleasedPublication();
      const observed = await ports.publishOnce(key, proposal);
      if (!observed || observed.sequence !== 1) return null;
      const { presentationRef, sequence } = observed;
      await output.checkReleasedPublication();
      return {
        boundary: "scope_checked_server_release",
        key,
        presentation: {
          ...proposal,
          scope: {
            organization: key.organization,
            project: key.project,
            application: key.application,
            environment: key.environment,
            actorId: key.sponsorId,
            threadId: key.threadId,
            attemptId: key.workId,
          },
          sequence,
          receiptRef: presentationRef,
        },
      };
    },
  });

  async function submitCatalogSponsorChoice(
    { key: attemptKey, presentationRef, choice }: SponsorChoiceRequest,
  ) {
    if (choice !== "approve" && choice !== "decline") return null;
    const adapter = createCatalogDeclineHostAdapter({
      recordPresentation: (key, ref) => ports.recordPresentation(key, ref),
      closeChoice: (key, observation) => ports.closeChoice(key, observation),
      async readJournal(key) {
        const checkpoint = await ports.readCheckpoint(key);
        const presentation = snapshotCatalogReceipt(checkpoint?.presentation);
        if (
          !checkpoint || checkpoint.closure !== null ||
          !sameAttempt(checkpoint.key, key) ||
          !presentation || presentationRef !== presentation.receiptRef
        ) return null;
        const value = await ports.readChoice(key);
        if (
          !value || !sameAttempt(value.key, key) ||
          value.actorId !== key.sponsorId ||
          value.presentationRef !== presentationRef ||
          value.choice !== choice ||
          value.sequence !== 2
        ) return null;
        const acceptedChoice = Object.freeze({
          scope: presentation.scope,
          proposalId: key.proposalId,
          proposalDigest: key.proposalDigest,
          presentationRef: value.presentationRef,
          receiptRef: value.choiceRef,
          authenticatedActorId: value.actorId,
          choice: value.choice,
          sequence: value.sequence,
        });
        const observed = await ports.readClosure(
          key,
          acceptedChoice.receiptRef,
          acceptedChoice.presentationRef,
        );
        if (
          !observed || !sameAttempt(observed.key, key) ||
          observed.choiceRef !== acceptedChoice.receiptRef
        ) return null;
        const terminal = snapshotCatalogReceipt(observed.terminal);
        const presentationCoverage = snapshotCatalogReceipt(
          observed.presentationCoverage,
        );
        const dispatchCoverage = snapshotCatalogReceipt(
          observed.dispatchCoverage,
        );
        if (
          !terminal || !presentationCoverage || !dispatchCoverage ||
          !Array.isArray(observed.intervening)
        ) {
          return null;
        }
        return {
          key,
          presentation,
          closure: {
            scope: presentation.scope,
            presentation,
            decline: acceptedChoice,
            terminal,
            presentationCoverage,
            dispatchCoverage,
            intervening: Object.freeze([...observed.intervening]),
          },
        };
      },
    });
    return await adapter.closeChoice(attemptKey);
  }
  return { capturePresentation, submitCatalogSponsorChoice };
}
