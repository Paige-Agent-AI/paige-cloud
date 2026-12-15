# Original Work and Rail receiving for Journey 01

This increment extends the existing packaged history reader at
[`63c86a11`](https://github.com/Paige-Agent-AI/paige-cloud/commit/63c86a116b45ac696127a5f2adf6f4c275c15f33).
The original authorized joint read supplies the saved Work/attempt, retained
Knowledge draft and original Rail row in one disclosure decision. A verified
receipt now also requires the SHA-256 of the exact retained UTF-8 result. A
matching receipt with a different digest withholds the projection. Missing
digest stays unverified. Completed-but-unrecorded remains distinct.

The [native completion candidate](../../../../owner-view/sql/cloud-work/qualification/knowledge-paste/knowledge-paste-attempt-receipt.candidate.sql)
uses the original Rail writer and the existing native attempt correlation
`<work UUID>:<attempt>`. On paste completion it reads back the same tenant,
actor, Work, attempt, document, revision and result digest before attaching
the original Rail ID to the terminal Work. The exact preimage at the
[original Knowledge source](https://github.com/Paige-Agent-AI/Paige-Agent-AI/tree/79e2f303e41662af2a8e7c3027ec4189127727d5)
is body MD5 `82406858b84b91cd38171709272611df`; candidate SHA-256 is
`c87a1ffbe811b7edaff46960f437d9f804092999e0fe95c8eb6d780e7fb9ccb9`.

Eighteen controlled component checks passed against the exact original source
package and existing history receiver. Source-only validation matched the
native preimage and reversed the change byte-for-byte. The native A/B exercise
awaits the explicitly approved offline facility and applicable authorization.

Managed composition requires the original current Accounts decision inside the
native admission transaction, canonical intent binding, and the original
Action Bus/Harness sender and recovery path for admitted paste work. The
legacy wake replacement must use that original dispatch path. Bind the exact
native primary, history authorization and retained result through the existing
Cloud release. An unavailable or conflicting execution must reconcile against
the same Work before another dispatch. Operations accepts independently
observed consumption against the original Work and attempt once.

## Terminal Work linkage in the authorized historical read

The exact original completion candidate in `6751fd26` attaches the existing
`receipt_id`, `receipt_attempt` and `result_sha256` fields to the native
`terminal_outcome` after its Rail row readback. A matching Rail row alone does
not demonstrate that original Work recorded the completion. The receiving
port must therefore return the corresponding original terminal completion
fields in the same authorized joint projection as the selected Work mark,
pending review and unique original Rail row. It must not reconstruct a
terminal outcome from a Rail lookup or expose raw Work or receipt data to the
customer. The receiver checks Work/document/revision/phase/outcome/readback,
native receipt ID, exact attempt and retained UTF-8 digest; a missing legacy
terminal link or missing Rail proof remains unverified, and conflicting or
partial supplied terminal linkage fails closed. Known completed-but-unrecorded
remains distinct. No new reader service, native writer or metering is added.

The controlled Node tests verify this receiving boundary only. The original
same-primary authorized joint read, original native admission and replacement
wake, and approved offline SQL qualification remain required before mounting.
