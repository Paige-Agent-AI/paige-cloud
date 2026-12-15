# Journey 01: bounded canonical Knowledge paste carrier

This package is the Cloud receiving implementation for existing original
Knowledge extraction, not a second Knowledge service, job store or scheduler.
It compiles the two byte-pinned original modules from SaaS revision `79e2f303`
with the existing Cloud Node 24 runtime. Build inputs must be obtained through
the original source custodian. No Supabase client, file adapters, model, network
downloader, new package dependency, IAM changes or HTTP route are installed.

Run `node package-knowledge-paste.mjs <verified-original-shared-source-directory> <empty-package-directory>`;
the source manifest identifies the original revision and exact input/output
hashes. Set `PAIGE_KNOWLEDGE_SOURCE_DIR` to the same original source directory
and run `node --test knowledge-paste-carrier.test.mjs` for controlled component
qualification. Do not substitute generated, copied or modified engine source.

## Required original ports before any production mount

- **Accounts/Trust:** verified ordinary Cloud session and current four-part
  environment grant, mapped to original native actor and tenant. Bind to the
  exact operation, intent, scope and existing financial limit. The original
  caller projection is not a replacement for this decision.
- **Knowledge/Work/Backend:** original paste-only submit; original atomic
  dispatch admission and claim scoped to the same Work, attempt, actor, tenant
  and retained document revision; original completion/failure/recovery and
  read-only pending-review/result projection. Replace the legacy hosted wake
  under original custody with an authorized existing Cloud sender and recovery
  lane, not a second writer, a generic wake or another queue. The worker binding
  is an internal original-owner output; the receiving code cannot authorize it.
- **Rail/Operations:** join actual immutable attempt receipt and measured units
  to the same original operation. Preserve completed-but-unrecorded separately.
  No customer-visible success with invented receipt or usage.
- **Main Cloud:** exact eligible existing runtime, qualified native primary
  and scoped service identity, first-run cost coverage, independent review,
  release revision and authenticated acceptance. Do not repurpose the existing
  inspection alias, create a new provider or expose generic SQL.

Withdraw only the Journey route/dispatch admission through the owning operator
on rollback; preserve committed Work/results/receipts and original recovery.
No production configuration, role, grant, migration, trigger or route is part
of this receiving change. It cannot run a customer job until these original
dependencies are qualified. An isolated package test is not production proof.

## Returning to an original saved paste result

The packaged `knowledge-paste-history.mjs` is read-only receiving code. It
requires a **single original authorized joint-read port** supplied by the
original Accounts/Trust, Work, Knowledge and Rail owners, not a sequence of
independent selectors that might leak after revocation. The port must check
current session/grant, original marked operation, Work version (decimal string),
attempt, actor, tenant, retained draft document and exact completion revision;
it must return an authorized binding, the native `read_tenant_knowledge_pending`
detail projection and exactly one matching immutable original Rail row or null.
This is an internal receiver requirement, not an existing deployed API or new
authority. A missing port or stale or mismatched selection fails closed.

Original source (SaaS `79e2f303`):

- `20270532010000_knowledge_review_management.sql` blob
  `378d84ad588f91c1455af59c4af8922b9ba7fb55`: pending-review detail,
  native Work status and extraction outcome.
- `20271130020019_knowledge_auth_lock_order.sql` blob
  `af7bf176c06be90d14c818ee30e3c12b29dca350`: retained paste completion
  and original Rail call. Knowledge currently passes NULL `job_attempt_id`;
  a native `capability_succeeded` marker is not same-attempt receipt proof.
- `docs/brain/paige-receipt-rail-contract.md` blob
  `efa03aa03b4434f72640f009a08af802175f7137`: original Rail seam and
  optional durable-job correlation. The receiver expects that exact Work/attempt
  correlation and document revision, not a synthesized receipt or new writer.

`node --test knowledge-paste-history.test.mjs` exercises controlled synthetic
joint responses: A/B/reopen A, exact scope/attempt/version, denied/retired
context, legacy missing and mismatched receipts, completed-but-unrecorded,
pending or failed Work, changed and non-paste drafts. A receipt is shown only
when the authorized original immutable row matches the selected attempt and
document revision. Consumption remains explicitly unverified until the original
Operations measurement interface is qualified. No customer execution or measured
cost is asserted by this suite. Native persistence, actual joint authorization,
retention beyond the unchanged pending review, generic historical Work and
managed runtime qualification remain with the respective original custodians.
