# Phase B corrected — hosted Ask Work streaming + least-privilege plan (ANT-176/183)

PREPARED ONLY. No AWS/Supabase/protected production changes have been applied. Release, spending, model, signer holds remain in place.

## 1. Aurora master credential — removed; exact original authority

The original user-scoped Work path needs **no direct Aurora access from this Lambda**. Conversation reads/writes, Work, Harness and Model Fabric remain in original `paige-ai-chat`, original SECURITY DEFINER PAIGE RPCs, and verified original persistence. Binding requires:

- A genuine **short-lived original user JWT** (federation-bound verified customer; no hardcoded identity, no service-role conversation bypass, no email inference). That user JWT invokes `paige_chat_thread_create`, `paige_chat_threads`, `paige_chat_turns`, `paige_hosted_work_*`, `paige-ai-chat`, original interactive `begin_v2`/`settle`, Harness and Model Fabric **through original authorization**.
- A separate narrowly scoped runtime key only where original RPCs are `service_role`-only in current source. Corrected least-privilege target: **Supabase JWT `role=paige_hosted_work`, not `service_role`**. Source migration **20271133000034** creates `paige_hosted_work NOLOGIN`, `GRANT paige_hosted_work TO authenticator`, `USAGE ON SCHEMA public`, and **EXECUTE only on**:
  - `paige_work_replay_claim(text,text,text,text,text,text,text,text,text,integer)`
  - `paige_work_replay_complete(text,text,text,text,text,text,text,text,text,jsonb)`
  - `paige_work_replay_release(text,text,text,text,text,text,text,text,text)`
  - `paige_work_replay_read(text,text,text,text,text,text,text,text,text)`
  - `paige_hosted_identity_resolve(text,uuid,text,text,text,text,text)`
- No direct `paige_chat_threads`, `paige_chat_turns`, `paige_durable_work`, replay-table, or other table grants. No other RPC grants. If Supabase custom Postgres roles/JWT cannot be provisioned, a full `service_role` secret would be broader than the source-level minimum and needs explicit production decision; **Aurora master is not a substitute**.
- Remove `rds-data:ExecuteStatement`, `rds-data:*`, Aurora `rds!...MasterSecret`, `rds!...` cluster secrets, `RuntimeLogin`, and cluster-wide `GetSecretValue`. Remove `HOSTED_*` secrets not proven required.

Runtime secret references (not readable environment values): Work HMAC `HOSTED_WORK_SECRET`, original Supabase publishable `apikey`, `paige_hosted_work` JWT or `service_role` fallback name + secret, verified federation `delegatedToken` backing secret, `SUPABASE_URL` + scope/config (non-secret), as actually composed. Nothing prints secret values.

## 2. S3 restricted to actual scoped release objects

Corrected policy grants `s3:GetObject` + `s3:GetObjectVersion`, not `ListBucket`, `PutObject`, `DeleteObject`. Resource:

`arn:aws:s3:::paige-cloud-customer-zero-artifacts-artifacts-ncciq1oiqdup/hosted-apps/${organization}/${project}/${application}/${environment}/*`

Replace `${...}` with deployment-generated exact ARNs for the authenticated application's scope. Releases are immutable; release writes remain CI + `createHostedReleaseStore`, not this runtime. Required reads for serving: `serving.json`, `releases/<operationId>/manifest.json`, `releases/<operationId>/objects/...`, `releases/<operationId>/release.json`, `releases/<operationId>/manifest.json`. No `builds/<revision>/evidence.json` unless actual verified-delivery (not Ask-only) composition reads it; do not mount delivery.

If `ListBucket` is later shown necessary by actual `createHostedReleaseStore` reads, grant only `s3:ListBucket` with `s3:prefix` restricted to `hosted-apps/${organization}/${project}/${application}/${environment}/*`. No bucket-wide listing.

## 3. Event delivery / reconnect transport correction

Actual Ask web client (`paige-desktop/src/adapter/web.ts`) uses `EventSource`, `GET /api/ask/v1/events`, `POST /api/ask/v1/commands`, `credentials: "include"`, `Origin`, `Content-Type`, `Idempotency-Key`, same-origin `__Host-paige_cloud_session`. `EventSource` sends `Last-Event-ID` on reconnect. The receiver checks `last-event-id` against the signed payload cursor, scope/session current authority, and event pattern; `ready` only after subscriptions; original event ids + seq + ordered replay.

**API Gateway HTTP API `lvil8bz0xh` + AWS_PROXY + buffered Lambda cannot prove frames while the request is open.** The `hosted-app-lambda.mjs` streaming handler can stream when `awslambda.streamifyResponse` + `HttpResponseStream` are present, but not behind HTTP API. The persisted bounded cursor test alone does not prove live frames.

Recommended supported transport:

- Create a scoped **API Gateway REST API**; `AWS_PROXY` `POST /api/ask/v1/commands`, `GET /api/ask/v1/events`.
- Lambda `InvokeMode=RESPONSE_STREAM`.
- `ResponseTransferMode=STREAM`.
- No response buffering; `content-type=text/event-stream; charset=utf-8`; `cache-control=private,no-store`; appropriate idle/read timeouts; no full response buffering.
- **API Gateway response streaming is REST API only**, not HTTP API.
- Existing CloudFront `E10OFKRNQ4388V`: add `/api/ask/v1/*` ordered behavior + streaming API Gateway origin; app + API same origin. Disable cache + compression for `/api/ask/v1/*` (managed caching disabled); forward only required `Content-Type`, `Origin`, `Cookie`, `Idempotency-Key`, `Last-Event-ID`, `Host`, `Authorization` if used; no unnecessary `*`; `Cache-Control` respected; `__Host-paige_cloud_session` passed only to original app origin. App assets unchanged.

Alternative supported transport: `hosted-app-container`, which streams chunks, behind an already approved streaming ALB/CloudFront/container host. That needs new permanent infrastructure and separate cost review; not silently selected.

Cost/financial: one REST API + existing Lambda + streaming + CloudFront config; no new always-on compute/database/payment; **ANT-183 `$500` gross / `$425` working / `$75` contingency, Phase B `$25/mo` incremental**; no spend incurred here. Confirm current spend + streaming pricing at deployment. Container alternative requires separate review.

## 4. Boot configuration

`HOSTED_DELIVERY_AUTHORITIES_JSON` must remain **unset/empty**. Both carriers currently throw at module initialization when it is populated because no delivery entry is mounted. Do not set it merely to satisfy release. Ask-only P0 needs no delivery.

`askApi` requires `HOSTED_WORK_ENDPOINT`, `HOSTED_WORK_SECRET`, verified session binding, original replay RPCs, original `paige_hosted_identity_resolve`, `paige_hosted_work_model_config`, `delegatedToken`, `paige-ai-chat`, Harness + Model Fabric. `paige_hosted_work_model_config` for exact `organization/project/application/environment` must hold verified `contractRevision`, `servingRelease`, `model`, `artifactDigest`, `enabled`. Otherwise original lease `needs_config`. No invented release/model/digest; no hardcoded customer identity/thread/scope.

**Original output vocabulary is not silently dropped.** Current source binding: `chat_list`, `chat_select`, `ask_send`, `ask_status`, `ask_cancel`, original recorded events, `ask_resume`, `ask_receipts`. `ask_resume` resolves only actual original `paige_chat_turns` targets in caller-owned workspace conversations: (a) `ASK_USER`, original `paige_ask.ask_id`, recovering an already saved `paige_resume.kind=answer` claim incl. actual content + `skipped`, `from_turn_id`, and original intent binding; a live unanswered question returns `answer_required` + original `ask_id`, **not** an invented answer—`ask_send`, which supplies the actual answer and carries original `resume`, can answer it; (b) `WAIT_APPROVAL`, original `paige_confirm[].fingerprint`, preserving scoped/door token forms + `supersedesIntentId`, sending canonical `"Approved — run it."` + `approvedConfirmations`; no tokens are minted, no other approvals added, original gate re-checks scope + pending proposal + execution; (c) `WAIT_WORK`, requiring original `interactive.request_intent_id`, `interactive_terminal_state=WAIT_WORK`, `turn_state`, exactly one `deep_research` `durable_accepted` `work_id`, sending exactly `researchResume` + `"Resume original research"` + original `requestIntentId`, no mixed controls/replacement question; `no_resumable_work` / `answer_required` / denied targets are honest. No `"Continue"` or synthesized ordinary message.

`ask_receipts` projects actual `paige_chat_turns` `bundle_ref.interactive.effects`, `paige_resume.outcomes`, `paige_resume.approval_outcome.actions` (and preserves original `record_refs`, `work_id`, `run_id`, notes etc. in original event details; `paige_resume` + `approval_outcome` remain original frames) into original `AskReceipt` fields. `timestamp`=original `created_at`, `turn_id`=original `interactive_intent_id` or `id`, `kind`, `tool`, `outcome`, `details`, `model`; `gateway`, `summary`, `actor` use **empty/`unknown`, not invented facts**, when PAIGE original did not record them. No receipts from other callers; scan failure fails closed; current caller-owned workspace conversation only; empty means no original matching receipts, not a claim no effects occurred. Bound output scan 500, which does not change original evidence.

## 5. Verification ladder (current honest status)

1. `paige-cloud/owner-view/aws-accounts` `node --test`: **220 total / 218 pass / 0 fail / 2 skipped** locally on corrected source; re-run exact pushed head + CI.
2. `paige-desktop` `npm run build` + `node --experimental-eventsource --no-warnings scripts/test-hosted-event-reconnect.mjs`: **6/6** actual `webHostAdapter` checks (incremental SSE, reconnect `Last-Event-ID`, ready, saved `chat_list` + `chat_select`); Node flag is test scaffolding. Browser EventSource is normal in supported browsers.
3. `paige-cloud` `hosted-app-server.test.mjs`: incremental chunk test.
4. Scratch PG16 migration checks for 00031–00034; positive + tenant/authority negatives; no secrets read.
5. Disposable repeatable live-shape (not production): ordinary PAIGE Cloud sign-in → verified original binding → `chat_list`/`chat_select`/new → `ask_send` → **genuine original Model Fabric reply** → terminal event → reload → `chat_list` → `chat_select` → durable reopen; `ask_status`, `ask_receipts`, `ask_resume`, `ask_cancel`, reconnect, two scopes + cross-tenant denial, cancellation, no-duplicate-effects, revocation.
6. Production **read-only** preflight + exact diff + `simulate-principal-policy` allow/deny checks; confirm S3 ARNs, CORS/headers/cache, session, serving release/model/artifact digest, cost + signer + release; only Cloud Engineering release gate applies.

## Specific deployment decision still needed

Cloud Engineering owns shared GitHub-to-PAIGE Cloud + repo/HTTPS release; PR #150 protected delivery interface must remain available. Choose recommended API Gateway REST `RESPONSE_STREAM` + Lambda `InvokeMode=RESPONSE_STREAM`, or approved streaming container. Confirm CloudFront origin + headers + cache + session; confirm custom `paige_hosted_work` role + short-lived Supabase JWT (otherwise explicitly accept broader `service_role` source-level key, still no Aurora master); confirm exact S3 scope-prefix ARNs + serving release/model/artifact digest; confirm `ask_receipts`/`ask_resume` original projections. No AWS writes from this packet.
