# Production release package - GitHub-to-PAIGE Cloud automatic publishing

**Prepared:** 2026-12-14 (OpenCode execution) - **Source checkpoint:** `integration/publishing-recovered` (`36cec80` on the reconciled branch, integration worktree `C:\Users\tonig\paige-cloud-integration`)
**Owning records:** ANT-169 (Cloud infrastructure and production delivery), ANT-176 (financial ledger), ANT-183 (governance)
**Status:** PREPARED, NOT EXECUTED. This document is the release plan for independent review; no production mutation is performed by it.

## 1. Verified managed state (AWS CLI, account 915087794461, us-east-2)

| Resource | State | Evidence |
|---|---|---|
| Accounts stack `paige-cloud-customer-zero-accounts` | UPDATE_COMPLETE | `list-stacks` |
| Accounts Lambda `paige-cloud-customer-zero-accounts-api` | Active, revision `7ddf14b2-40da-45da-b2d9-869ff878e16b` | `get-function` |
| Accounts HTTP API `lvil8bz0xh` | live, 3 original routes | `apigatewayv2 get-apis` |
| Accounts Aurora cluster | available | `rds describe-db-clusters` |
| Native runtime Aurora cluster | available | `rds describe-db-clusters` |
| Cognito pool `us-east-2_7GELbwTCI` | provisioned | `cognito-idp list-user-pools` |
| Observer Lambda `paige-cloud-production-website-observer` | Active, version **1**, revision `b5539ed0` | `list-versions-by-function` |
| Publisher Lambda `paige-cloud-production-website-publisher` | **DOES NOT EXIST** | `list-functions` |
| Review receiver Lambda `paige-cloud-production-github-review` | **DOES NOT EXIST** (`ResourceNotFoundException`) | `get-function` |
| State machine `paige-cloud-production-website` | **DOES NOT EXIST** | `stepfunctions list-state-machines` |
| Stack `paige-cloud-production-website` | REVIEW_IN_PROGRESS, change set `review-823e80ecf3b48806` AVAILABLE | `list-change-sets` |
| Secrets `paige-cloud/github-production-website-{admission,observer,publisher}` | exist (Dec 13) | `secretsmanager list-secrets` |
| OIDC providers | GitHub Actions, Vercel (PAIGE org) | `iam list-open-id-connect-providers` |

**DO NOT EXECUTE `review-823e80ecf3b48806`.** It references obsolete execute/observe function names; the exact execute Lambda version it names cannot be found. It must be deleted or superseded by a corrected change set.

## 2. Verified source state (integration branch)

All recovered components are present at HEAD and match the recorded receipt hashes:

| Component | File | sha256 prefix |
|---|---|---|
| Protected review receiver | `owner-view/aws-accounts/github-production-review-receiver.mjs` | `e5b7a391` |
| Production run ingress | `owner-view/aws-accounts/github-production-run-ingress.mjs` | `3c0419dc` |
| Review target | `owner-view/aws-accounts/github-production-review-target.mjs` | `cf4e31d4` |
| Independent head reviews (Trust) | `owner-view/sql/cloud-accounts/qualification/github-production-independent-head-reviews.sql` | `bd177911` |
| Independent review join | `owner-view/sql/cloud-accounts/qualification/github-production-independent-review-join.sql` | `38c4b0b5` |
| Reviewer grants | `owner-view/sql/cloud-accounts/qualification/github-production-reviewer-grants.sql` | `96070b6b` |
| Website Work admission | `owner-view/sql/cloud-accounts/qualification/github-production-website-work-admission.sql` | `ebe46a52` |
| Event Work carrier | `owner-view/sql/cloud-accounts/qualification/github-production-website-event-work.sql` | `b7c270a4` |
| Automatic event Work | `owner-view/sql/cloud-accounts/qualification/github-production-website-automatic-event-work.sql` | `f9afab84` |
| Incumbent evidence | `owner-view/sql/cloud-accounts/qualification/github-production-website-incumbent-evidence.sql` | `d3911af2` |
| Publisher | `infra/aws/customer-zero/production-static-website-publisher.mjs` | `d77828ad` |
| Static release executor | `infra/aws/customer-zero/production-static-release.mjs` | `dd4fd925` |
| Publisher runtime | `infra/aws/customer-zero/production-website-publisher-runtime.mjs` | `b17e629e` |
| Work carrier | `infra/aws/customer-zero/production-website-carrier.mjs` | `0d84c8c4` |
| Native rollback bridge | `owner-view/sql/cloud-accounts/qualification/github-production-website-rollback-authority.sql` | `42559099` |
| Mission Control recovery | `owner-view/aws-accounts/production-deployments.mjs`, `owner-view/public/mission-release.mjs` | `43e21a50`, `9e6d6ba0` |
| Corrected workflow template | `infra/aws/customer-zero/production-website-workflow.yaml` | 6,877 bytes; `ValidateTemplate` rc 0 |

## 3. Local verification results

- 61/61 Node test files pass on the integration branch.
- 22 Postgres qualification suites pass in their fixture environment; notable counts: managed-event admission 64, rollback authority 46, staged receipt 46, promotion 43, reviewer grants 33, run evidence 28, historical lifecycle 23, independent review join 24.
- `production-static-release.test.mjs`: 18/18 (includes once-only send, rollback reuse of qualified retained release, automatic release without manual handoff, HTTPS-content-matches-release check).

These are local qualifications. They are not managed activation.

## 4. Deployment dependency order (not yet executed)

1. **Accounts database contracts** (migration + ACL): install the publisher/admission/finalizer functions and grants from the qualification SQL, create the two runtime logins (currently NOLOGIN) with the secrets already stored. This requires an authorized DB migration operator and must follow the original Accounts-before-stack lock order.
2. **Publisher Lambda** `paige-cloud-production-website-publisher`: package `production-website-publisher-runtime.mjs` + its imports, deploy with numeric version, IAM role with only the exact ports it requires (rds-data, cloudformation, cloudfront, s3 on the registered site, secretsmanager read of its own credential).
3. **Observer**: already deployed at version 1; confirm the workflow references `paige-cloud-production-website-observer:1`.
4. **Workflow stack** (corrected template): deploy `production-website-workflow.yaml` with `ExecuteFunctionVersion=<publisher numeric version>` and `ObserveFunctionVersion=1`. Replace the parked change set - it must not be executed.
6. **Accounts API protected route**: mount the review receiver on the existing HTTP API (disabled by default until configured).
7. **End-to-end acceptance** (Section 8 of the Owner directive): ordinary Mission Control connect, protected GitHub release, automatic admission, HTTPS serving, Mission Control status, customer rollback, and a repeat release.

## 5. Rollback

- The incumbent production website remains live and untouched until a qualified replacement is ready: commit `61bc0b4d`, release `0e06e408-5f97-56f5-b5cd-f55135187f99`, inventory `b99b9d09...` (19 files, 146,335 bytes).
- Each new Lambda version is immutable and retained; the workflow stack is version-pinned and retained (`DeletionPolicy: Retain`).
- The parked change set is not part of any rollback path and must be deleted.

## 6. Reviewer identity dependency (open)

Two independent reviewer workloads are required (coder + final RIA) with separately controlled, short-lived credentials. Current AWS contains no Roles Anywhere trust anchor/profile, and the existing OIDC providers do not issue separate reviewer credentials. The GitHub Actions OIDC path is the supported commissioning route (two isolated protected workflows at immutable refs, each with its own role restricted to the exact review POST). Until two actual reviewer subjects exist, protected pre-merge review cannot be satisfied and no self-approval is permitted.

The exact receiver contract and the least-privilege reviewer role templates are recorded in `infra/aws/customer-zero/production-reviewer-commissioning/README.md`. The receiver Lambda `paige-cloud-production-github-review` and its `POST /v1/github-production-review` IAM route are verified absent.

## 7. What this package does NOT claim

- It does not claim managed activation, live reviewer evidence, production publishing, Mission Control serving status, or customer rollback.
- It does not execute any change set or create any AWS resource.

## 8. CEESS conformance (Customer Experience & Engineering Separation Standard)

| CEESS obligation | How this release path satisfies it |
|---|---|
| Autonomous execution by default | The customer connects a repository and GitHub releases trigger admission and publishing automatically; no PAIGE agent is in the customer's loop. |
| Provider-independent identity | Reviewer custody is PAIGE-owned IAM (two roles, protected environments) federated to the existing GitHub Actions OIDC issuer - not tied to Codex, OpenCode or any model vendor. |
| Governance without operational dependency | The protected review is executed by PAIGE's internal assurance function; the customer is never asked to coordinate it. |
| Universal self-service | Connect, publish, observe and roll back all use ordinary Mission Control routes with the customer's own authority (the Owner clarified that customers or assigned application agents perform their own production actions). |
| Complexity internalization | Admission, provenance, staging, promotion and observation are platform-side; the customer surface stays small. |
| Outcome-based acceptance | Local test success is explicitly separated from managed activation and customer acceptance in this document. |

Residual gap: the two protected review runs currently require a per-run approval by the Owner. That is the internal security control, not a customer prerequisite, but routine per-release approval should later be reduced by policy once the assurance function is staffed - without weakening the two-seat requirement.
