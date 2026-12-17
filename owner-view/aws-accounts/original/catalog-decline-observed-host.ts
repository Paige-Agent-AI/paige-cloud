import {
  type CatalogCapturePorts,
  createCatalogHostCapture,
  snapshotCatalogReceipt,
} from "./catalog-decline-capture.ts";
import type { CatalogAttemptKey } from "./catalog-decline-host.ts";

type Closure = NonNullable<
  Awaited<ReturnType<CatalogCapturePorts["readClosure"]>>
>;

type ObservationRefs = Readonly<{
  presentationRef: string;
  choiceRef: string;
  terminalRef: string;
}>;

type ObservationWindow = Readonly<{
  fromRef: string;
  throughRef: string;
  receipt: Closure["dispatchCoverage"];
}>;

export type CatalogObservedHostPorts =
  & Omit<CatalogCapturePorts, "readClosure">
  & Readonly<{
    // Read the scope-checked terminal produced by the original host transport.
    readTerminal: (
      key: CatalogAttemptKey,
      choiceRef: string,
    ) => Promise<Pick<Closure, "key" | "choiceRef" | "terminal"> | null>;
    // An independent observer of the original attempt supplies both windows
    // and the explicit intervening events from one authoritative snapshot.
    readObservationWindows: (
      key: CatalogAttemptKey,
      refs: ObservationRefs,
    ) => Promise<
      Readonly<{
        key: CatalogAttemptKey;
        presentation: ObservationWindow;
        dispatch: ObservationWindow;
        intervening: Closure["intervening"];
      }> | null
    >;
  }>;

function sameAttempt(
  expected: CatalogAttemptKey,
  observed: CatalogAttemptKey | undefined,
) {
  const fields = Object.keys(expected) as (keyof CatalogAttemptKey)[];
  return !!observed &&
    fields.every((field) => observed[field] === expected[field]);
}

/** Host input and independent window records converge on the original Work writer. */
export function createCatalogObservedHost(ports: CatalogObservedHostPorts) {
  return createCatalogHostCapture({
    ...ports,
    async readClosure(key, choiceRef, presentationRef) {
      const observedTerminal = await ports.readTerminal(key, choiceRef);
      if (
        !observedTerminal || observedTerminal.choiceRef !== choiceRef ||
        !sameAttempt(key, observedTerminal.key)
      ) return null;
      const terminal = snapshotCatalogReceipt(observedTerminal.terminal);
      if (
        !terminal || terminal.state !== "FINAL" ||
        terminal.outputBoundary !== "scope_checked_server_release" ||
        terminal.receiptRef !== terminal.terminalId
      ) return null;
      const refs = Object.freeze({
        presentationRef,
        choiceRef,
        terminalRef: terminal.terminalId,
      });
      const windows = await ports.readObservationWindows(key, refs);
      if (
        !windows || !sameAttempt(key, windows.key) ||
        windows.presentation?.fromRef !== refs.presentationRef ||
        windows.dispatch?.fromRef !== refs.choiceRef ||
        windows.presentation.throughRef !== refs.terminalRef ||
        windows.dispatch.throughRef !== refs.terminalRef
      ) return null;
      const presentationCoverage = snapshotCatalogReceipt(
        windows.presentation.receipt,
      );
      const dispatchCoverage = snapshotCatalogReceipt(windows.dispatch.receipt);
      if (
        !presentationCoverage || !dispatchCoverage ||
        !Array.isArray(windows.intervening)
      ) {
        return null;
      }
      // The original close adapter verifies all scopes, sequences, distinct
      // receipts and completeness, and requires an explicitly empty history.
      return {
        key,
        choiceRef,
        terminal,
        presentationCoverage,
        dispatchCoverage,
        intervening: Object.freeze([...windows.intervening]),
      };
    },
  });
}
