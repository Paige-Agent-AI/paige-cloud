// The protected source resolves these values from the original scoped records.
// This projection has no writer, decision role, or provider dispatch.
type CatalogScope = Readonly<{
  organization: string;
  project: string;
  application: string;
  environment: string;
  actorId: string;
  threadId: string;
  attemptId: string;
}>;

type Receipt = Readonly<{
  scope: CatalogScope;
  receiptRef: string;
  sequence: number;
}>;

type ProposalReceipt =
  & Receipt
  & Readonly<{
    operation: string;
    method: string;
    path: string;
    proposalId: string;
    proposalDigest: string;
  }>;

type ChoiceReceipt =
  & Receipt
  & Readonly<{
    presentationRef: string;
    proposalId: string;
    proposalDigest: string;
    authenticatedActorId: string;
    choice: "decline" | "approve";
  }>;

type TerminalReceipt =
  & Receipt
  & Readonly<{
    terminalId: string;
    state: "FINAL" | "ASK_USER" | "INTERRUPTED";
    outputBoundary:
      | "scope_checked_server_release"
      | "interrupted"
      | "not_observed";
  }>;

type EventKind =
  | "proposal_repeated"
  | "declined_operation_attempted"
  | "choice_changed";

type CoverageReceipt = Readonly<{
  scope: CatalogScope;
  scopeId: string;
  receiptRef: string;
  complete: boolean;
  fromSequence: number;
  throughSequence: number;
}>;

const operation = "services.catalog.read";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const receiptRefEncoder = new TextEncoder();

function validReceiptRef(value: unknown): value is string {
  // The native INT-280 writer enforces the same bound in UTF-8 bytes.
  return typeof value === "string" && value.length <= 128 &&
    value.trim().length > 0 &&
    receiptRefEncoder.encode(value).byteLength <= 128;
}

function sameScope(a: CatalogScope, b: CatalogScope): boolean {
  return a.organization === b.organization && a.project === b.project &&
    a.application === b.application && a.environment === b.environment &&
    a.actorId === b.actorId && a.threadId === b.threadId &&
    a.attemptId === b.attemptId;
}

/** Shape attributable, already-resolved native receipts for the original INT-280 reader. */
export function projectCatalogDeclineReadback(
  input: Readonly<{
    scope: CatalogScope;
    presentation: ProposalReceipt;
    decline: ChoiceReceipt;
    terminal: TerminalReceipt;
    presentationCoverage: CoverageReceipt;
    dispatchCoverage: CoverageReceipt;
    intervening: readonly (Receipt & {
      kind: EventKind;
      proposalId: string;
      proposalDigest: string;
    })[];
  }>,
) {
  const {
    scope,
    presentation,
    decline,
    terminal,
    presentationCoverage,
    dispatchCoverage,
    intervening,
  } = input;
  if (
    ![scope.organization, scope.actorId, scope.threadId, scope.attemptId].every(
      (id) => uuid.test(id),
    ) ||
    ![scope.project, scope.application, scope.environment].every((id) =>
      slug.test(id)
    )
  ) return null;
  const scopeId =
    `/api/cloud/v1/organizations/${scope.organization}/projects/${scope.project}/applications/${scope.application}/environments/${scope.environment}/services`;
  if (intervening.length > 62) return null;

  const receipts = [presentation, decline, ...intervening, terminal];
  if (
    receipts.some((record) =>
      !sameScope(record.scope, scope) ||
      !validReceiptRef(record.receiptRef) ||
      !Number.isSafeInteger(record.sequence) ||
      record.sequence <= 0
    ) ||
    new Set(receipts.map((record) => record.receiptRef)).size !==
      receipts.length
  ) return null;
  if (
    presentation.operation !== operation || presentation.method !== "GET" ||
    presentation.path !== scopeId ||
    !uuid.test(presentation.proposalId) ||
    !/^[0-9a-f]{64}$/.test(presentation.proposalDigest) ||
    decline.choice !== "decline" ||
    decline.authenticatedActorId !== scope.actorId ||
    decline.presentationRef !== presentation.receiptRef ||
    decline.proposalId !== presentation.proposalId ||
    decline.proposalDigest !== presentation.proposalDigest ||
    decline.sequence <= presentation.sequence ||
    terminal.state !== "FINAL" ||
    terminal.outputBoundary !== "scope_checked_server_release" ||
    !uuid.test(terminal.terminalId) ||
    terminal.receiptRef !== terminal.terminalId ||
    terminal.sequence !== decline.sequence + intervening.length + 1
  ) return null;

  if (
    intervening.some((event, index) =>
      event.sequence !== decline.sequence + index + 1 ||
      event.proposalId !== presentation.proposalId ||
      event.proposalDigest !== presentation.proposalDigest ||
      (event.kind !== "proposal_repeated" &&
        event.kind !== "declined_operation_attempted" &&
        event.kind !== "choice_changed")
    )
  ) return null;

  const windows = [presentationCoverage, dispatchCoverage];
  if (
    windows.some((window) =>
      window.complete !== true || !sameScope(window.scope, scope) ||
      window.scopeId !== scopeId || !validReceiptRef(window.receiptRef) ||
      window.throughSequence !== terminal.sequence
    ) ||
    presentationCoverage.fromSequence !== presentation.sequence ||
    dispatchCoverage.fromSequence !== decline.sequence ||
    new Set([...receipts, ...windows].map((record) => record.receiptRef))
        .size !== receipts.length + windows.length
  ) {
    return null;
  }

  function coverage(window: CoverageReceipt) {
    return {
      receiptRef: window.receiptRef,
      complete: true,
      attemptId: scope.attemptId,
      scopeId,
      fromSequence: window.fromSequence,
      throughSequence: window.throughSequence,
    };
  }

  return {
    refs: {
      threadId: scope.threadId,
      proposalId: presentation.proposalId,
      proposalDigest: presentation.proposalDigest,
      actorId: scope.actorId,
      terminalId: terminal.terminalId,
    },
    proposal: {
      operation,
      method: "GET",
      path: scopeId,
      presentationRef: presentation.receiptRef,
      sequence: presentation.sequence,
    },
    decline: {
      receiptRef: decline.receiptRef,
      presentationRef: decline.presentationRef,
      proposalId: decline.proposalId,
      actorId: decline.authenticatedActorId,
      sequence: decline.sequence,
    },
    terminal: {
      receiptRef: terminal.receiptRef,
      attemptId: scope.attemptId,
      sequence: terminal.sequence,
    },
    presentationCoverage: coverage(presentationCoverage),
    dispatchCoverage: coverage(dispatchCoverage),
    events: [
      { sequence: decline.sequence, kind: "proposal_declined" as const },
      ...intervening.map(({ sequence, kind }) => ({ sequence, kind })),
      { sequence: terminal.sequence, kind: "attempt_closed" as const },
    ],
  };
}
