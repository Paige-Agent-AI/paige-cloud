# Ask Conversation streaming events stack

Serves `GET /api/ask/v1/events` for the hosted Ask browser over a Lambda
function URL in `RESPONSE_STREAM` invoke mode behind the existing production
CloudFront distribution, so incremental `ask-delta` frames reach the browser.
API Gateway HTTP API proxy integrations buffer the whole response and cannot
stream, so this route is kept separate from the buffered `POST /api/ask/v1/commands`
route (which stays on the existing Conversation API `wplibf7fj2` behind
`hosted-conversation`).

The function verifies the Ask owner session itself: a function URL supplies no
API Gateway authorizer context, so `ask-events-runtime.mjs` runs the same
`ask-owner-session` proof (Cognito access token, verified owner mailbox, Cloud
identity mapping, current production registry membership) that the Commands
REQUEST authorizer runs, and reads only the durable per-turn event log from the
shared `cloud_ask` store. It performs no inference and dispatches no worker.

## Storage prerequisite

The event log and generation-claim functions are added by the forward-only
migrations applied after the wire projection:

- `owner-view/sql/cloud-accounts/061-ask-conversation-wire.sql`
- `owner-view/sql/cloud-accounts/062-ask-conversation-streaming.sql`
- `owner-view/sql/cloud-accounts/063-ask-conversation-pending-recovery.sql`
- `owner-view/sql/cloud-accounts/064-ask-conversation-generation.sql`
- `owner-view/sql/cloud-accounts/065-ask-conversation-recovery.sql`

Apply them in numeric order with `node owner-view/aws-accounts/bootstrap.mjs`
(operator cluster ARN, admin secret ARN and provisioned runtime secret ARN in the
operator environment). 064 adds `claim_generation_v1`, the `generating:true`
replay receipt and generation tracking; 065 adds `begin_attempt_v1`,
`renew_lease_v1`, `generation_state_v1`, the attempt epoch/terminal columns and
the atomic single-terminal + closed-stream + read-path-recovery semantics on
`append_event_v1`/`read_events_v1`. Neither rewrites an installed 061-063
checksum. Ask's authoritative 13-function `verifyConversationAdapter`
(ask-paige `badc382`) must return `null` against the deployed adapter.

## Deploy order (exact, reversible)

1. Database first. Run bootstrap; confirm the migration ledger records 061–064
   checksums and the Ask verifier returns null. This is additive: saved turns,
   messages and events from earlier migrations are untouched.
2. Package the events artifact as
   `production-conversation-stream/<sha256>.zip` containing
   `ask-events-runtime.mjs` and its transitive local modules plus the pinned
   `@aws-sdk`/`aws-jwt-verify` dependencies. Record the artifact version and the
   SHA-256 checksum.
3. Deploy this stack. Pass the existing production `DistributionArn`, the
   staging/production `ClusterArn`, the runtime login secret, the Conversation
   edge secret and a dedicated session-fingerprint secret (32+ bytes, never a
   database credential). The events URL is `AWS_IAM` with a pinned `streaming`
   alias to the checksum-published version and a lambda-type CloudFront origin
   access control; it emits the function URL hostname (no scheme, no trailing
   slash) and the OAC id as outputs.
4. Update the edge distribution. In `production-https-edge.yaml` set
   `ConversationEventsUrlDomain` to the events function URL hostname output and
   `ConversationEventsOacId` to the OAC id output, then re-deploy. The
   `/api/ask/v1/events` behavior then targets `ask-events-stream` (a signed custom
   origin using that OAC) with `HostedConversationEventsPolicy`;
   `POST /api/ask/v1/commands` continues to target `hosted-conversation`.
   `__Host-ask-owner-session` is forwarded to both.
5. Ask owns the accept handler, async worker and the concrete
   `acceptTurn`/`claimGeneration`/`appendEvent`/`readEvents` wiring that writes
   this log; confirm their revision, then qualify the live browser journey.

## Rollback

- Edge first: clear `ConversationEventsUrlDomain` (or restore the prior edge
  template snapshot) and re-deploy the distribution so `/api/ask/v1/events`
  returns to the buffered `hosted-conversation` origin. Durable saved turns and
  the event log remain; only live incremental streaming is withdrawn.
- Then delete this stack. It creates no database objects; migrations are additive
  and roll forward. The `cloud_ask` tables/functions stay owner-only and are
  reused by a later deployment.
- A replaced runtime or edge secret must be restored to the matching version or
  rotated in lockstep with this stack's environment.

## Boundaries

No production effect, no new IAM principal beyond this function role, no model,
inference, storage-write, worker-dispatch or secret-read authority outside the
provisioned runtime login is granted here. Independent Coordinator review and
Owner release approval remain required before any production change.
