# ANT-169 — commercial execution allowance receiving handback

**Owner-approved Beta Commercial Service Catalog v1.0, 2026-12-16.**
Source-only candidate, not a deployment, subscription, billing event, entitlement,
customer-facing price, cost estimate, or customer acceptance. Current original
Journey 01 component `ee23eb057bf8b55f41e5e210156b4e18512693dc` remains pinned;
RIA independently passed all 33 controlled checks and exact packaging. This
addition does not modify or repackage that original runtime.

[Owner terms](https://linear.app/paigeagentai/issue/ANT-191#comment-5a623808-a4c2-46a5-a36e-5432c5c3c853)
and [independent ordinary-account acceptance](https://linear.app/paigeagentai/issue/ANT-183#comment-1f37f59a-fc37-4b22-b5da-d672b96fb6b9)
control. The two existing catalog service IDs are `cloud.event-job` and
`cloud.agent-execution`; the current catalog is discovery only, with unknown
entitlement, not an authorization grant. Accounts #161 supplies the public-safe
original commercial catalog and scoped account reader; these remain draft
source, not actual paid activation or managed original producer.

## Candidate boundaries, exact pins and units

- Original Accounts catalog `8113e1e2`: `service-catalog.mjs` blob
  `1a88f631ed333866d198ef506c4826f782d44e86`. No modification or new service ID.
- Exact Accounts #157 `8ab8944535a21aaf029ddc0ea6e9775c8109a400` Free reservation
  blob `a2fb4c1e077f71d52d77dea0e6e026ac08ae90ee` (RIA independent PASS).
- Accounts #161 `471b0089b4d756f67047590f4d6ea081d960e5fe`, catalog
  `2026-12-16.3`, is the clean public-source successor. The pairing script
  verifies the original catalog, account reader and bundle-preview blobs.
  Accounts retains pricing inputs and catalog qualification.
- Original Journey 01 history blob `2bf012b393abc45e2d8560135e0512d005b1468e`
  (retained UTF-8 bytes, original Work terminal outcome and immutable Rail).
- New `commercial-execution-allowance.mjs` maps only the two existing service
  IDs and original authenticated commercial-account.v1 includedOfferIds
  (automation, agent-execution; original automation-agents expansion). Combined coverage is a set:
  both service allowances exactly once, irrespective of overlaps, Studio or
  Complete. No independent pricing/billing system, grants or charge paths.

| Service | Approved included limits | Candidate exact integer units |
|---|---|---|
| Automation | 5,000 completed jobs; 50,000 actions; 5,000 GB-seconds; 500 MB logs; 1 GB results | completedJobs 5000; workflowActions 50000; computeGbMs 5000000 (GB-ms); logBytes 500000000; resultBytes 1000000000 |
| Agent Execution | 500 completed Work; 10 aggregate hours; one concurrent run up to 1 vCPU and 2 GB; 500 MB logs; 1 GB results | completedWorkItems 500; executionMs 36000000; agentSlots 1; vcpuMilli 1000; memoryBytes 2000000000; logBytes 500000000; resultBytes 1000000000 |

Decimal SI bytes follow exact Accounts catalog units. Original meter keys map
automation.gbSeconds × 1000 and agents.aggregateHours × 3600000 to integer
GB-ms/ms, with other counts/bytes unchanged. Exact approved limits are checked
against original account balances. Each balance must declare the exact unit
and monthly timing before conversion. Agent concurrency must declare count
with capacity timing. Admission uses the smaller of the original coarse
remaining coverage and the exact locked subunit balance. Unknown quantities
withhold new admission. Original meter/ledger producer must ratify conversion and
precise fractional consumption projection before activation; no rounding into
eligibility or inferred cost. The two counters never borrow from each other.
A native original bounded compute/time estimate must be positive, and includes
the maximum covered physical usage. Other meters require explicit nonnegative
integer quantities. No automatic upgrade, overage, unbounded admission,
inference tokens or monetary settlement. Current offers/prices, twelve-month
beta protection, subscription lifecycle/consent and cancellation remain
original Accounts/billing authority. Conditional model rates not published;
Advanced reasoning deferred, prepaid separate pending legal/financial review.
Journey 01 is strictly model-free.

## Original integration required, not a new executor or metering store

The candidate exports `createExecutionAllowance(withLockedOriginal,clock)`:
internal `reserve` and `settle` receiver invoked in original joint Accounts/Work
custody, never with client-supplied identity/plan/usage. `not-applicable` cannot
authorize another route. Original account schema/offer IDs/meter keys come from
exact #161. Admission matches the opaque Accounts period ID and dates with the
locked authority and ledger, and stops at its verified cutoff. Work
classification, native subunit ledger and receipt projection are receiving ABI awaiting
original producer concurrence; not claimed installed canonical native fields.

- **ANT-191 + Work:** resolve current actor/native tenant + registered scope,
  original billing account and period across all projects, current effective
  standalone/combined grant and cutoff. Provide exact original
  commercial-account.v1 authorized snapshot with current scope, includedOfferIds,
  period and balances under the same original fence, not client view replay. On same original account-wide fence
  and native Work transaction, resolve original immutable intent/hash and
  Work ID, look up existing by account + intent/operation (including conflict),
  re-read all service encumbrances and Agent active holds. At reserve effect
  time commit exactly one original receipt and bounded units/slot with original
  Work admission, no extra write on repeated intent. A lost ack retains the
  original hold; no duplicate hold or second dispatch.
- **ANT-186 + Infrastructure:** original managed committed wake, Work lease,
  resource/time/agent concurrency enforcement at effect boundary and recovery
  under the same intent, no new scheduling engine. Original settlement role
  may record pre-withdrawal effects independently of current customer access;
  no new execution after withdrawal. Read/current consent remains separate.
- **Operations + original Work/Rail:** on original authorized locked read,
  return exact terminal Work version/attempt, original immutable receipt ID,
  digest, unique measured operation-wide usage receipt and all service units
  with matching reservation/account/plan-period/scope. For Knowledge the
  original retained result and Rail link are validated by the pinned history
  receiver (the reader's result bytes are not exposed from the settlement
  adapter). A successful terminal receipt alone is not usage. Ambiguity, failed
  or unrecorded terminal, missing or mismatched usage, over-reservation actual
  quantities: leave encumbrance for original reconciliation; no second charge,
  no fabricated zero measurement, no automatic release/overage. Failure
  settlement policy and any released unconsumed hold belong to original
  custody; the candidate only settles verified successful completion.
- Ordinary `cloud.deployment` and `cloud.repository-binding`, Preview and
  inference are not applicable to the paid execution path; the original
  Accounts #157 Free reservation and 03/04 Work/publication controls are
  separate. Hosting classifier must be wired as the original trusted
  operation class; generic orchestration/Work identity is not a paid grant.
  No service from a caller-provided label alone. No special tenant exception.
- Historical reopen uses existing scoped original reader, never this
  admission or settlement path. Any attributable read overhead is distinct.
  Settlement is internal, not customer retrieval. No cost reconciliation,
  actual provider meter, spend or financial event implied.

## Controlled verification and release distinction

Run `node --test infra/aws/customer-zero/knowledge-paste/commercial-execution-allowance.test.mjs`.
Sixteen controlled groups pass on Node 24.18.0: original 17-item catalog and
coverage, Free/inference exclusion, separate exact meters, account-wide
last-slot race across projects, all caps/resource profiles, duplicate/changed
intent and lost acknowledgment, uncertain/unrecorded completion and original
recovery with one settlement, foreign receipt/account/attempt/digest/units,
A/B/reopen, Agent settlement and slot release, Agent uncertain recovery/duplicate
and contradictory re-settlement, declared meter units and timing, period identity,
cutoff and malformed or late receipts.
Generic Agent
historical reopen is still an original managed reader dependency, not a second
history implementation or a proven native read.
Tests use a disconnected serialized original-port double, not a managed lock.
Exact illustrative fixture: Automation hold 1 job / 2 actions / 2000 GB-ms /
30 log bytes / 100 result bytes, settle 1 / 1 / 1200 / 12 / 23; independent
Agent hold 1 Work / 3000 ms / 40 / 200, settle 1 / 2000 / 17 / 30. These are
synthetic values, not measured customer units or billed costs.

For optional cross-source check, retrieve the exact #157 module and the three
exact #161 original catalog/account/bundle modules into their original locations in an isolated checkout (do not modify
either branch), then `node infra/aws/customer-zero/knowledge-paste/commercial-execution-accounts-pair.mjs`.
The script checks exact Git blobs before import, uses the incumbent catalog,
four bundle-coverage cases and seven exact original scoped account-reader
coverage cases (standalone, combined, overlapping, Free), actual original Free reservation and duplicate
receipt; one reservation write, one release unit, zero paid-port calls. No
provider, native SQL, deployment or paid effect. This is not proof the actual
GitHub event/Work path uses these ports. 03/04 still owns the self-service
customer release, ordinary webhook ingress/authorization and protected
eligibility. During the real exercise engineers observe records only; no
manual trigger, individual approval, coaching, grants or exceptions.

The PR #154 and ee23eb05 independent composed pass remain separate from
canonical landing and complete managed deployment. This new source will not
replace or be added to the old runtime package until independently assessed
and the authentic producer contracts/managed mounting are established.
Original `9d2ca884` PG16 packet remains held; `e5b17d69` static-only. Zero SQL,
no live work, inference, provider writes, account/payment or production change.
