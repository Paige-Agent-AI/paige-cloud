import { projectCatalogDeclineReadback } from "./catalog-decline-readback.ts";

export type CatalogSponsorScope = Readonly<{
  organization: string;
  project: string;
  application: string;
  environment: string;
  sponsorId: string;
  connectionId: string;
}>;

export type CatalogAttemptKey =
  & CatalogSponsorScope
  & Readonly<{
    workId: string;
    workVersion: string;
    attempt: 1;
    threadId: string;
    proposalId: string;
    proposalDigest: string;
  }>;

type HarnessInput = Parameters<typeof projectCatalogDeclineReadback>[0];
type Presentation = HarnessInput["presentation"];
type CatalogPresentationRecord = Readonly<{
  key: CatalogAttemptKey;
  presentation: Presentation;
}>;
type NativePresentation = {
  workId: string;
  workVersion: string;
  attempt: 1;
  presentationRef: string;
};
type NativeClosure = {
  workId: string;
  workVersion: string;
  attempt: 1;
  state: "closed";
};
type NativeObservation = {
  presentationRef: string;
  choiceRef: string;
  authenticatedActorId: string;
  choice: "decline" | "approve";
  terminalId: string;
  outputBoundary: "scope_checked_server_release";
  presentationComplete: true;
  dispatchComplete: true;
  presentationSequence: 1;
  choiceSequence: 2;
  terminalSequence: 3;
  presentationCoverageRef: string;
  dispatchCoverageRef: string;
  intervening: [];
};

export type CatalogHostPorts = Readonly<{
  // This port is for the authenticated, server-owned host journal. Its records
  // attest actual release and sponsor input. Do not implement it with a request
  // body, a receipt constructed from the proposal, or an omitted event feed.
  readJournal: (key: CatalogAttemptKey) => Promise<
    | (CatalogPresentationRecord & Readonly<{ closure: HarnessInput | null }>)
    | null
  >;
  recordPresentation: (
    key: CatalogAttemptKey,
    presentationRef: string,
  ) => Promise<NativePresentation | null>;
  closeChoice: (
    key: CatalogAttemptKey,
    observation: NativeObservation,
  ) => Promise<NativeClosure | null>;
}>;

export type CatalogPresentationReleasePorts = Readonly<{
  // Return null only for an authoritative no-row result. An unavailable
  // checkpoint cannot be treated as permission to attempt a first release.
  readCheckpoint: CatalogHostPorts["readJournal"];
  // This subscription/read is from the protected Accounts publication path.
  // Preparing an HTTP response or restoring a receipt is not a new release.
  readRelease: (key: CatalogAttemptKey) => Promise<
    | (
      & CatalogPresentationRecord
      & Readonly<{ boundary: "scope_checked_server_release" }>
    )
    | Readonly<{ boundary: "interrupted" | "not_observed" }>
    | null
  >;
  recordPresentation: CatalogHostPorts["recordPresentation"];
}>;

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const digest = /^[0-9a-f]{64}$/;
const workVersion = /^[1-9][0-9]{0,18}$/;
const encoder = new TextEncoder();

function scopeParts(scope: CatalogSponsorScope) {
  return [
    scope.organization,
    scope.project,
    scope.application,
    scope.environment,
    scope.sponsorId,
    scope.connectionId,
  ];
}

function validScope(scope: CatalogSponsorScope) {
  return [scope.organization, scope.sponsorId, scope.connectionId].every((
    value,
  ) => typeof value === "string" && uuid.test(value)) &&
    [scope.project, scope.application, scope.environment].every((value) =>
      typeof value === "string" && slug.test(value)
    );
}

/** Server-derived selectors. The original Work factory persists both on prepare. */
export async function resolveCatalogHostBinding(
  scope: CatalogSponsorScope,
  requestRef: string,
): Promise<{ threadId: string; intentId: string } | null> {
  if (
    !validScope(scope) || typeof requestRef !== "string" ||
    !/^[A-Za-z0-9_-]{22,96}$/.test(requestRef)
  ) {
    return null;
  }
  const input = [...scopeParts(scope), requestRef];
  async function derive(kind: "thread" | "intent") {
    const bytes = new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        encoder.encode(
          JSON.stringify([
            "paige.harness.cloud-catalog.pre-admission.v1",
            kind,
            ...input,
          ]),
        ),
      ),
    ).slice(0, 16);
    bytes[6] = (bytes[6] & 0x0f) | 0x80;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${
      hex.slice(16, 20)
    }-${hex.slice(20)}`;
  }
  const [threadId, intentId] = await Promise.all([
    derive("thread"),
    derive("intent"),
  ]);
  return { threadId, intentId };
}

function keyParts(key: CatalogAttemptKey) {
  return [
    ...scopeParts(key),
    key.workId,
    key.workVersion,
    key.attempt,
    key.threadId,
    key.proposalId,
    key.proposalDigest,
  ];
}

function canonicalAttemptKey(key: CatalogAttemptKey): CatalogAttemptKey {
  return Object.freeze({
    organization: key.organization,
    project: key.project,
    application: key.application,
    environment: key.environment,
    sponsorId: key.sponsorId,
    connectionId: key.connectionId,
    workId: key.workId,
    workVersion: key.workVersion,
    attempt: key.attempt,
    threadId: key.threadId,
    proposalId: key.proposalId,
    proposalDigest: key.proposalDigest,
  });
}

function matchingNativeReceipt(
  receipt: NativePresentation | NativeClosure | null,
  key: CatalogAttemptKey,
) {
  return receipt?.workId === key.workId && receipt.attempt === key.attempt &&
    typeof receipt.workVersion === "string" &&
    workVersion.test(receipt.workVersion) &&
    (receipt.workVersion === key.workVersion ||
      BigInt(receipt.workVersion) === BigInt(key.workVersion) + 1n);
}

function validAttemptKey(key: CatalogAttemptKey) {
  return validScope(key) && key.attempt === 1 &&
    typeof key.workVersion === "string" && workVersion.test(key.workVersion) &&
    [key.workId, key.threadId, key.proposalId].every((id) => uuid.test(id)) &&
    digest.test(key.proposalDigest);
}

function matchingPresentation(
  key: CatalogAttemptKey,
  journal: CatalogPresentationRecord | null,
) {
  if (!journal?.key) return false;
  const recorded = keyParts(journal.key);
  if (!keyParts(key).every((part, index) => part === recorded[index])) {
    return false;
  }
  const presentation = journal.presentation;
  const path =
    `/api/cloud/v1/organizations/${key.organization}/projects/${key.project}/applications/${key.application}/environments/${key.environment}/services`;
  if (
    !sameScope(presentation?.scope, key) ||
    presentation.operation !== "services.catalog.read" ||
    presentation.method !== "GET" || presentation.path !== path ||
    presentation.sequence !== 1 ||
    !uuid.test(presentation.receiptRef) || !sameProposal(presentation, key)
  ) return false;
  return true;
}

async function readCurrentPresentation<T extends CatalogPresentationRecord>(
  key: CatalogAttemptKey,
  read: (key: CatalogAttemptKey) => Promise<T | null>,
): Promise<T | null> {
  if (!validAttemptKey(key)) return null;
  const journal = await read(key);
  return matchingPresentation(key, journal) ? journal : null;
}

function createPresentationRecorder(
  read: (key: CatalogAttemptKey) => Promise<CatalogPresentationRecord | null>,
  record: CatalogHostPorts["recordPresentation"],
) {
  return async (
    attemptKey: CatalogAttemptKey,
  ): Promise<NativePresentation | null> => {
    const key = canonicalAttemptKey(attemptKey);
    const journal = await readCurrentPresentation(key, read);
    if (!journal) return null;
    const ref = journal.presentation.receiptRef;
    const receipt = await record(key, ref);
    if (
      !receipt || !matchingNativeReceipt(receipt, key) ||
      receipt.presentationRef !== ref
    ) return null;
    return {
      workId: receipt.workId,
      workVersion: receipt.workVersion,
      attempt: receipt.attempt,
      presentationRef: receipt.presentationRef,
    };
  };
}

/** Record only a release observed by the authenticated server host. */
export function createCatalogPresentationRelease(
  ports: CatalogPresentationReleasePorts,
) {
  const recordRelease = createPresentationRecorder(async (key) => {
    const release = await ports.readRelease(key);
    return release?.boundary === "scope_checked_server_release"
      ? release
      : null;
  }, (key, ref) => ports.recordPresentation(key, ref));
  return async (
    attemptKey: CatalogAttemptKey,
  ): Promise<NativePresentation | null> => {
    const key = canonicalAttemptKey(attemptKey);
    if (!validAttemptKey(key)) return null;
    const checkpoint = await ports.readCheckpoint(key);
    if (checkpoint === null) return await recordRelease(key);
    if (checkpoint.closure !== null || !matchingPresentation(key, checkpoint)) {
      return null;
    }
    return {
      workId: key.workId,
      workVersion: key.workVersion,
      attempt: key.attempt,
      presentationRef: checkpoint.presentation.receiptRef,
    };
  };
}

/** Private source adapter. There is no public route, arbitrary RPC, or effect port. */
export function createCatalogDeclineHostAdapter(ports: CatalogHostPorts) {
  const readJournal = (key: CatalogAttemptKey) => ports.readJournal(key);
  return {
    recordPresentation: createPresentationRecorder(
      readJournal,
      (key, ref) => ports.recordPresentation(key, ref),
    ),
    async closeChoice(
      attemptKey: CatalogAttemptKey,
    ): Promise<NativeClosure | null> {
      const key = canonicalAttemptKey(attemptKey);
      const journal = await readCurrentPresentation(key, readJournal);
      if (!journal?.closure) return null;
      const input = journal.closure;
      const {
        presentation,
        decline,
        terminal,
        presentationCoverage,
        dispatchCoverage,
      } = input;
      if (
        !presentation || !decline || !terminal || !presentationCoverage ||
        !dispatchCoverage ||
        ![
          input.scope,
          presentation.scope,
          decline.scope,
          terminal.scope,
          presentationCoverage.scope,
          dispatchCoverage.scope,
        ]
          .every((scope) => sameScope(scope, key)) ||
        !sameProposal(presentation, key) || !sameProposal(decline, key) ||
        presentation.operation !== journal.presentation.operation ||
        presentation.method !== journal.presentation.method ||
        presentation.path !== journal.presentation.path ||
        presentation.sequence !== 1 ||
        presentation.receiptRef !== journal.presentation.receiptRef ||
        decline.presentationRef !== presentation.receiptRef ||
        decline.authenticatedActorId !== key.sponsorId ||
        decline.sequence !== 2 ||
        (decline.choice !== "decline" && decline.choice !== "approve") ||
        terminal.state !== "FINAL" ||
        terminal.outputBoundary !== "scope_checked_server_release" ||
        terminal.receiptRef !== terminal.terminalId ||
        terminal.sequence !== 3 ||
        !Array.isArray(input.intervening) || input.intervening.length !== 0 ||
        ![presentationCoverage, dispatchCoverage].every((window, index) =>
          window.complete === true && window.scopeId === presentation.path &&
          window.fromSequence === index + 1 &&
          window.throughSequence === terminal.sequence
        )
      ) return null;
      const refs = [
        presentation.receiptRef,
        decline.receiptRef,
        terminal.terminalId,
        presentationCoverage.receiptRef,
        dispatchCoverage.receiptRef,
      ];
      if (
        !refs.every((ref) => uuid.test(ref)) ||
        new Set(refs).size !== refs.length ||
        (decline.choice === "decline" &&
          projectCatalogDeclineReadback(input) === null)
      ) return null;
      const receipt = await ports.closeChoice(key, {
        presentationRef: presentation.receiptRef,
        choiceRef: decline.receiptRef,
        authenticatedActorId: decline.authenticatedActorId,
        choice: decline.choice,
        terminalId: terminal.terminalId,
        outputBoundary: terminal.outputBoundary,
        presentationComplete: true,
        dispatchComplete: true,
        presentationSequence: 1,
        choiceSequence: 2,
        terminalSequence: 3,
        presentationCoverageRef: presentationCoverage.receiptRef,
        dispatchCoverageRef: dispatchCoverage.receiptRef,
        intervening: [],
      });
      if (
        !receipt || !matchingNativeReceipt(receipt, key) ||
        receipt.state !== "closed"
      ) return null;
      return {
        workId: receipt.workId,
        workVersion: receipt.workVersion,
        attempt: receipt.attempt,
        state: receipt.state,
      };
    },
  };
}

function sameScope(
  scope: HarnessInput["scope"] | undefined,
  key: CatalogAttemptKey,
) {
  return scope?.organization === key.organization &&
    scope.project === key.project &&
    scope.application === key.application &&
    scope.environment === key.environment &&
    scope.actorId === key.sponsorId && scope.threadId === key.threadId &&
    scope.attemptId === key.workId;
}

function sameProposal(
  record: { proposalId: string; proposalDigest: string },
  key: CatalogAttemptKey,
) {
  return record.proposalId === key.proposalId &&
    record.proposalDigest === key.proposalDigest;
}
