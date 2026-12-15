# Journey 01 — integrated production release-readiness package

**2026-12-15 · ANT-169 · Release preparation only, not approval or a deployed
capability.** Owner-selected ordinary paste-only Knowledge journey. Outcome 11/12
remain M1 overall. Automation Discovery `50d08f80 / c641af26` is already live;
its separate acceptance, cost reservation and rollback are not Journey 01
execution authority. No model, publishing, indexing, embedding, file ingestion,
legacy Supabase reactivation or unrestricted worker. No new grant, spend, native
SQL activity, customer operation or provider write under this preparation.

## 1. Immutable composed source and source landing

- Canonical composed receiver: [`ee23eb057bf8b55f41e5e210156b4e18512693dc`](https://github.com/Paige-Agent-AI/paige-cloud/commit/ee23eb057bf8b55f41e5e210156b4e18512693dc),
  branch `codex/ant169-journey01-packaged-integration`. Preserve exact pin.
- Original Knowledge source `79e2f303e41662af2a8e7c3027ec4189127727d5`
  (`3a724b0a` original Cloud carrier). Original historical result `63c86a11`,
  [Work completion](https://github.com/Paige-Agent-AI/paige-cloud/commit/6751fd260ad997bdfedb3626cd9288d8774337de),
  [terminal receipt](https://github.com/Paige-Agent-AI/paige-cloud/commit/8d2b6ac0bb17d882f823d71f805460a0e1edec1f),
  [uncertain start](https://github.com/Paige-Agent-AI/paige-cloud/commit/b7bf94dc155258a5e4de466037d4b8bbc171cb95).
- [Original Operations PR #154](https://github.com/Paige-Agent-AI/paige-cloud/pull/154)
  open, draft, unmerged: its base is **`codex/ant169-journey01-terminal-receipt@8d2b6ac0`**,
  not main; exact head `c065eb275e2582baa2e165c5ed5c2f2eedd6acaf`, four added paths.
  Work and RIA independent controlled source PASS (19 checks); GitHub review
  submissions empty at readback. Composed candidate is three commits/three
  changed paths above c065eb27; it preserves all four Operations paths, history
  and prior carrier bytes. No hosted combined status / push workflow runs returned
  for ee23eb05. [RIA exact composition intake](https://linear.app/paigeagentai/issue/ANT-182#comment-8d2cf3a5-f228-45bd-a7ae-d119ad971c2f).
  Independent composed disposition still requested when preparing this record.

Exact Git readback at `ee23eb05` under `infra/aws/customer-zero/knowledge-paste/`:

| Path | Git blob | Disposition |
|---|---|---|
| knowledge-paste-carrier.mjs | dd83289e5d42c09cd00ec456dd160a2d170834bb | exact qualified b7bf94dc carrier |
| knowledge-paste-carrier.test.mjs | 1e87c64c9372c4d1c6f299480d3a0048884eef61 | composed integration fixture |
| package-knowledge-paste.mjs | f11a2b4ef39def089ed5482c94734b1d28edcb34 | packs original Ops/C1 modules and checks raw pins before writing |
| knowledge-paste-history.mjs | 2bf012b393abc45e2d8560135e0512d005b1468e | unchanged terminal history |
| knowledge-paste-history.test.mjs | e4a7a4a3ddbaf7fd9651497f9f0a1ab6081df84a | unchanged |
| knowledge-execution-observation.mjs | 90333a3b489f98c5cc6ae87dcc9dab80d86c1db3 | unchanged PR154 |
| knowledge-execution-observation.test.mjs | aa51368416995305658b0a509f715922c2c13d78 | unchanged PR154 |
| hvises-work-execution-evidence.mjs | 087e4f69db65a30f766a2b1c89248bf5f0937741 | unchanged PR154 |
| hvises-utc-evidence.mjs | c75e596f8232aafe1a2d9204401ffc21de0d62ff | unchanged PR154 |
| WORK-HANDOFF.md | 61645c2b89d86a3f0fc76db91437831e34c32408 | unchanged |

**Proposed source-only landing order, pending original Operations concurrence and
protected review:** [ANT-188 coordination](https://linear.app/paigeagentai/issue/ANT-188#comment-1508462e-1455-4dea-98bd-13339d1c625b).
Keep both immutable review pins. Obtain RIA composition disposition and applicable
PR154 protected checks; Operations owns its promotion/landing to the actual
terminal-receipt branch. Read actual landed ref and compare exact original four
files, then submit only the three composed deltas against it. Re-run exact tests,
applicable independent review and merge controls at actual landing revision.
Different merge SHA/parents require exact-content reconciliation; do not assume
carried verdict automatically. A single combined landing is admissible only with
original owner concurrence and protected review, not duplicate merges. Nothing
in this preparation changes PR154, original branches, main or production.

## 2. Reproduced component runtime artifact

Actual **two separate byte-identical local builds** on Node.js `24.18.0`, using
existing exact original two TypeScript files verified by the packager:

- `knowledge-extraction.ts`: SHA-256
  `b3697f874ab52b706a4e9b7331fff01358083deb8acab3376c32c80799bc6ab3`
- `knowledge-ingest-scope.ts`: SHA-256
  `277b63890e75cb898a61dd4407a21ebc2a2ce2c23388f6b0ced6cebf03144e31`

From exact composed checkout, use the existing builder
`node infra/aws/customer-zero/knowledge-paste/package-knowledge-paste.mjs <verified-original-source-directory> <empty-output-directory>`.
The builder strips original TS with the pinned Node version, includes exact raw
original C1/Operations modules and checks their source digests, emits no test
files, and writes source.json with original source + Operations revision/digests.
Do not distribute original customer input or runtime credentials.

| Runtime file | Bytes | SHA-256 |
|---|---:|---|
| hvises-utc-evidence.mjs | 453 | 7654f7495fb73cd76fb8368595e2f09d17d521f083082a053c5c418e12fca7a9 |
| hvises-work-execution-evidence.mjs | 2863 | 8949cdfe8c0095142dd9545c8f80701f5889d166700b48d5e8e449fd17a21c0c |
| knowledge-execution-observation.mjs | 2741 | ba65e2ec5d3fa23bd197c74dd032c31c4e47527f7faab0a745cea79684315a14 |
| knowledge-extraction.mjs | 13257 | 8954f0fd22e599ad8868ba0dc1a191aa1c5c1bf9a7e9f840291d3d4f54d660aa |
| knowledge-ingest-scope.mjs | 1832 | 072f7595242d279ef904ce95ce22b0c4c4d68b6abeb3382de7474b33c5fdf4d6 |
| knowledge-paste-carrier.mjs | 5449 | e6e2d1d06b7d9e5c78309b58bb3ce2f9e2a0cd274fff6600101d393b62c86dbe |
| knowledge-paste-history.mjs | 8588 | e715f8b566690d01dfc045f3e8357d228fc633f742280a514541bb0333db7bad |
| source.json | 1339 | d26856958e5e11a91fd47fa82f58c98d639c4027c413e4d03fccd418dc81fd21 |
| **Total (uncompressed; component only)** | **36522** | All eight separately verified byte-identical |

Controlled Node exact composed tests 33/33; test-first prior packager failed
three new groups + parent (29 pass/4 fail). Tampered original C1 input before any
runtime output is refused. Same packaged synthetic attempt -> original retained
result/receipt -> optional timing -> reopen exact same Work; read-only evidence
does not redispatch or meter. The 250 ms fixture is not measured runtime.
This artifact is **not** a complete managed Lambda/worker ZIP, deployable stack,
installed native function, or authorized route. The original mount/host and its
locks/dependencies must be supplied and exactly reproduced by their custodians.

## 3. Original producer dependency register

| Interface | Exact available implementation revision and receiving contract | Accountable original writer and prerequisite |
|---|---|---|
| Current customer identity, native tenant and scoped operation eligibility | Cloud [base 8113e1e2](https://github.com/Paige-Agent-AI/paige-cloud/commit/8113e1e2ab7af163e65db5d3236a233eee44ec0d), 001-accounts 3e959325 (verified issuer/subject -> Cloud account UUID only), 002 registry b64ba333 (membership/project/registered scope), runtime 644c8610 (Cognito GetUser and separate native identity lookup). ANT-191 new draft [#155](https://github.com/Paige-Agent-AI/paige-cloud/pull/155) `51fc082c`, database-status decision b85f5e39 only, requires missing original session and observation hooks; no Journey-specific current authority or runtime mount. Existing source-dispatch Trust 4eb26cad is not a paste grant. | ANT-191, original [custody](https://linear.app/paigeagentai/issue/ANT-191#comment-16f091ca-4b6c-4d8a-a1ba-7118e92c479d) and [current checkpoint](https://linear.app/paigeagentai/issue/ANT-191#comment-fc72aba7-72c3-4692-9484-191ecfc93552). Current server-derived native actor+tenant (not inferred UUID equality), ordinary consenting account/Agent, exact registered org/project/app/env, paste-only operation, intent, allowance, withdrawal and earliest bounded cutoff inside original same-primary transaction; exact read entitlement for retained result. Return immutable issuer/mapping source, existing restricted caller role, release/mount availability. |
| Atomic admission, execution dispatch and recovery | Original SaaS `79e2f303` migration `20270532000000_knowledge_extraction_work.sql` blob `ac5c35c1e0dee903ea9bce2d4a5483e473444e09`. Original actor/tenant/intent advisory lock, request-hash refusal, Work and draft created atomically; exact replay may omit revision. Legacy net.http_post wakes inactive runtime; start locks winning attempt and marker; expired dispatched attempt becomes outcome_unknown, only eligible missed-undispatched recovery allowed. Cloud carrier dd83289e receives only exact original paste/Work binding, unknown start no retry or fabricated settlement. | ANT-186 and original Action Bus/Harness; implement current Accounts authorization + exact intent/accepted operation into native admission, authoritative Work/draft/attempt/lease, committed confined original sender on eligible Cloud carrier replaces only legacy wake. Reconcile uncertain dispatch; no duplicate attempt or generic cross-work sweep. Return exact source/ref, managed installation, cutoff, recipient role and recovery/rollback. |
| Managed execution environment | Existing [Infrastructure handover](https://linear.app/paigeagentai/issue/ANT-176#comment-93b40110-5c8a-46b0-8766-2973c44af50b), Ohio Accounts Node24 runtime verified, but not evidence of eligible Knowledge worker. Disabled Workspace launch template 05176cd5, source-preparation and inspection-only reference are **not** Knowledge carrier qualification. | Infrastructure, Edge & Configuration + Work. Identify already entitled managed carrier and exact package host/role, region, private connection to authoritative writer, bounded runtime/resources/cutoff, original sender and cleanup/readback. No new runtime/provider or spend without release-specific authority. |
| Native persistence and authorized retained result | Original Work candidate 6751fd26 (original function body MD5 82406858b84b91cd38171709272611df, static candidate SHA256 c87a1ffbe811b7edaff46960f437d9f804092999e0fe95c8eb6d780e7fb9ccb9); Cloud 8d2b6ac0 joint receiver verifies exact marked scope/work/attempt, retained draft revision/bytes, terminal outcome and unique Rail ID/attempt/digest. Backend 9d2ca884 accepted offline packet, e5b17d698032931ef3eb4cf9a358a747dd382426 separately [RIA static PASS](https://linear.app/paigeagentai/issue/ANT-186#comment-48239c73-89c8-4c6f-a8f2-0eda28271b09): metadata/max_attempts, Rail fields, overloads/defaults/effective EXECUTE only; no actual call resolution/RLS read. | Backend + original Work + Accounts. Exact protected same-primary joint procedure/role under current scope, atomic original outcome and immutable attempt receipt, authorized retained content (unrecorded remains distinct), actual installed named primary and custody. Original native fixture and managed qualification separate, no SQL by Outcome 11/12. |
| Receipt timing and measured consumption | Original Ops draft PR154 c065eb27 (independent exact functional 19/19), timing projection accepts optional original same-scope/operation/Work/mark/attempt/sourceRevision and immutable terminalReceiptId + same-clock original phase boundaries. Blank/unknown/large unsafe mark -> timing unverified while valid saved receipt retained. Integrated package preserves original bytes. | Operations + original Work. Produce actual immutable execution start/end and measured resource units bound to admitted operation + exact original attempt, compare original read/no-repeat metrics, record estimated vs posted costs and separate attributable read overhead. Existing heartbeat/settlement stamp is not physical phase evidence. |
| Independent native facility | [Work/Infrastructure facility status](https://linear.app/paigeagentai/issue/ANT-186#comment-ef16dc20-82e2-4f49-bbbf-406aa93ed74e): generic environments lack attested approved offline facility, seeking existing named isolated PG16 guest. | ANT-186, Infrastructure, original execution-security reviewer. Name actual isolated disposable guest, administrator, detached network/local-only source/evidence, no telemetry/copy-out, cleanup, exact approved 9d2ca884 fixture. Explicit reviewer approval first. Zero native SQL assertions. e5b17d69 does not replace the packet unless original custody formally incorporates it. |

## 4. Deployment prerequisites and recovery sequence (not executed)

1. Confirm exact source landing after original concurrence, actual final composed
   commit/manifest and independent applicable reviews; preserve original fixture
   pin. Obtain original producer revisions/contracts, proof of compatibility
   and explicit current ordinary scope/operation/usage authority. No new code
   in shared Accounts roots until original OpenCode 03/04 merge/release hold and
   compatibility process addressed; incumbent Accounts package 4e86be22 (runtime
   8c3544f9) and versioned rollback are separate protected evidence. PR155 is not
   an approved replacement.
2. Original Work and Backend complete explicitly approved offline native fixture
   with exact pins, separately resolve e5b17d69 adoption, original overloads/
   grants and current actor/tenant admission and retained result isolation. No
   execution here; don't substitute a generic workspace or stopped environment.
3. Original protected operators prepare one exact joint managed candidate:
   native compatible schema/function/role changes and original same-primary
   transaction, confined committed wake and recovery, worker runtime packaging,
   current authorized submit/read routes and original observation. Stage
   source-only/disabled (or equivalent existing controlled non-effect state)
   before activation, with current production preimages and actual versioned
   rollback per changed component. Original operator verifies no unintended
   legacy wake, role expansion, external routing or inference. Source component
   36,522 bytes is not full staged archive size.
4. Independent review of exact deployable artifact, planned change, approved
   one-run scope/finite cutoff, rollback/recovery and financial envelope before
   any provider publication. Authorized Infrastructure/Accounts/Work operators
   perform protected deployment in original dependency-safe sequence: compatible
   persistence/roles and original authority first, inactive receiver/worker
   bindings next, verify exact versions and protected route, enable only approved
   original operation and controlled dispatch with one allowable attempt. Record
   actual native schema version, package/version, deployed runtime, role/source,
   sender and ordinary checks. Activation needs its own recorded authority.
5. Stop new admission/dispatch using original confined authority on wrong scope,
   withdrawal, unexpected spend or unverifiable effect; preserve exact accepted
   Work, request/attempt, draft, immutable receipt and evidence for original
   reconciliation. Do not delete retained Work or redo uncertain effects to
   restore availability. Original Work decides known undispatched recovery vs
   dispatched outcome_unknown. Original operators restore exact previous
   compatible package/config/route/worker versions; roll forward safely or
   restore a qualified native rollback only under Work/Backend authority, never
   down-migrate away persisted customer records. Verify previous serving state,
   quarantine suspect operation, revoke/cleanup temporary approved carrier via
   original receipt and settle cost. Exact Journey-managed rollback artefacts
   and approved native migration recovery are **owed**, not substituted by site
   Automation rollback 47001e90.

## 5. Customer acceptance — one authorized ordinary Work

After all above gates and separate recorded authorization, use a consenting
customer's exact registered scope and approved deterministic short plain-text
fixture (proposed neutral sample used in controlled tests: 40 UTF-8 bytes, not
customer data). Production input remains tightly scoped: existing core max
480,000 UTF-16 code units, 2 MiB UTF-8 and trimmed title <=300 characters, but
the first proof is deliberately small. These are validated software limits,
not a resource allowance.

- Same current original ordinary actor/native tenant, purpose-specific scoped
  grant/allowance and cutoff. One exact intent and one accepted Work/draft/attempt.
  Native accepted operation and request hash recorded; no new intent to recover
  an uncertain acknowledgement.
- One actual original committed wake and winning attempt, sourceKind=paste,
  original start and completion with exact retained UTF-8 digest and authority.
  Read original terminal outcome and unique Rail receipt linked to same Work,
  mark, attempt, document and revision. No record -> unverified/unrecorded,
  not a successful receipt; wrong/changed or conflicting evidence withheld.
- Current authorized saved result, separate optional same-attempt execution
  observation, then return/reopen the same saved Work/result. Each uses one
  same-primary authorized projection, no new effect or metering write. Verify
  exact retained content/receipt, compare original Work attempt/effect and meter
  before/after, current scope and grant after refresh. Actual read overhead
  remains separately attributable. No second execution just to prove replay.
- On lost start/completion: preserve outcome_unknown and same accepted Work,
  stop and reconcile with original custodian; no retry/duplicate charge. Negative
  revocation/foreign scope, malformed/stale mark and receipt digest cases must
  be independently demonstrated safely in authorized fixtures; do not create a
  second live Work for a synthetic test. Ordinary signed-in acceptance remains
  consolidated through Operations; no extra Owner sign-in.

## 6. Expected resource consumption and exact financial gate

Measured now: two identical local component builds, eight runtime files /
36,522 uncompressed bytes. **Not** an actual managed cost, run duration, retained
DB physical size, full deployment size or provider billing observation.
For a normal first-proof path, the original source calls two pre-admission
authority assertion groups (getUser, readActiveTenant, owner and member
decisions each: 8 logical boundary calls), one submit, one start and one
complete. Proposed saved-result, observation and reopen: three protected
joint reads (14 logical method calls overall; provider requests may differ).
The actual wake, native rows/indexes/transaction/I/O, auth transport, work
runner CPU/memory/GB-second profile, logging, read overhead, cleanup and
retention are unknown until authorized original producer/carrier qualification.
Model inference/acquisition/training, file publication/indexing/embedding
and legacy provider calls: **zero authorized**. No ordinary execution yet;
no resource consumption or reconciled expense from one. No retry allowed
merely to fill evidence; any uncertain-outcome reconciliation/read/cleanup
must fit the separately approved envelope.

| Financial line | Exact state now | Required bounded quantity/rate before approval |
|---|---|---|
| Receiving source/local preparation | No new provider action | No provider booking claimed |
| Production stage, deployment, versioned rollback and verification | Unpriced; no named exact full carrier/archive/change | Actual immutable full package bytes, retained versions & duration, applicable requests/control plane/log/transfer rates and approved rollback |
| One acceptance operation | Unpriced; no eligible live Work or carrier | Exact current region/service/SKU, max attempts=1 for proof, enforceable maximum compute/lease and resource profile, request limits, native DB capacity/I/O/storage, actual measured units and pricing basis |
| Separate authorized read overhead, reconciliation/cleanup | Unpriced, not spend-approved | Bounded reads, no resubmission, retained observation/cost correlation, original cleanup/recovery stop, capped resource quantities and applicable gross rates |
| Artifact, result, receipt, logs/retention | Unpriced; retention authority/cost not established for this release | Maximum bytes/days, rates/time horizon, actual existing authorized retention and post-proof disposition |
| Model services usage | No model execution permitted | No allocation to this model-free journey |

**Additional expenditure authorized for this preparation: $0.** Actual gross
release + one-proof + bounded recovery/cleanup + retained-operation expense
cannot be quoted exactly until original service/carrier and billable quantities
are established. Require Infrastructure + Operations return a traceable
current gross rate/source/date/currency per actual meter and max quantity;
one-time stage and rollback, proof consumption, reconciliation and retention
separately; gross envelope = sum of bounded quantity × applicable rate across
those lines + applicable disclosed charges, not a guess. Obtain recorded
existing covered reservation or exact separate Owner-approved cap and
retention obligation before action; cutoff/kill evidence must enforce it.
The previous $0.01 Automation booking is release-specific and cannot be
repurposed. Separate Security and Workspace proposals are not authority for
this journey. Actual observed units, forecasted estimate and posted provider
cost/settlement must remain separate; never invent a customer charge, double
count or equate the synthetic 250 ms with real consumption.

[Infrastructure release and quotation handoff](https://linear.app/paigeagentai/issue/ANT-176#comment-60ee295b-e8cd-46c4-b34e-1168029c548c) ·
[Operations measurement/finance handoff](https://linear.app/paigeagentai/issue/ANT-188#comment-d94cf18e-34ed-404c-b282-256276d465ca) ·
[Original Work handoff](https://linear.app/paigeagentai/issue/ANT-186#comment-57f5ce4d-0e88-411d-af87-a0a15d1d36a4).

**Release disposition:** composed source + reproducible component runtime,
not yet independently qualified on exact composition at preparation; original
producers, actual managed carrier/roles/rollback, exact cost/limits and
explicit native/managed gates remain open. No executable production release
candidate exists yet. Earliest **commercial** increment is one approved
ordinary deterministic paste extraction with retained immutable receipt and
attributable consumption. Outcome 13 read-only model discovery runs separately
under original Intelligence/Fabric and Accounts authority; it must not
activate a model or become a Journey 01 prerequisite.
