# Independent reviewer commissioning - preparation only

**Status:** COMMISSIONED (Dec 14, 2026) - roles and protected environments created under the Owner decision recorded in ANT-183. The review route and receiver are still not mounted, so no review can yet be delivered.

## Commissioned resources

| Resource | Value |
|---|---|
| IAM role `paige-cloud-reviewer-coder` | `AROA5KD33UEOSMX4IBDG5` |
| IAM role `paige-cloud-reviewer-ria` | `AROA5KD33UEO4J2CZIXKF` |
| Policy on both roles | `execute-api:Invoke` only on `arn:aws:execute-api:us-east-2:915087794461:lvil8bz0xh/$default/POST/v1/github-production-review` |
| GitHub environment `reviewer-coder` | Required reviewer `mrmogulmaker-bot`, prevent self review, main branch only |
| GitHub environment `reviewer-ria` | Required reviewer `mrmogulmaker-bot`, prevent self review, main branch only |
| Repository variable `PAIGE_ACCOUNTS_API_ID` | `lvil8bz0xh` |
| Workflow templates | Merged to main via PR #151 (`8113e1e2`) |

## Verified prerequisites in AWS (us-east-2, account 915087794461)

| Prerequisite | Verified state |
|---|---|
| Review receiver Lambda `paige-cloud-production-github-review` | **ABSENT** (`ResourceNotFoundException`) |
| HTTP API AWS_IAM route `POST /v1/github-production-review` | **ABSENT** on `lvil8bz0xh` |
| Publisher Lambda `paige-cloud-production-website-publisher` | **ABSENT** |
| Observer Lambda `paige-cloud-production-website-observer` | Present, version 1 |
| GitHub Actions OIDC provider | Present (`token.actions.githubusercontent.com`) |
| Two reviewer IAM roles with distinct `AROA...` IDs | **ABSENT** |
| Runtime DB logins (`paige_cloud_website_admit_runtime`, `paige_cloud_website_publish_runtime`) | NOLOGIN / not mounted |
| Credentials (`...website-admission`, `-observer`, `-publisher` secrets) | Present |

## Receiver identity contract (from source)

- Function ARN must match `arn:aws:lambda:us-east-2:915087794461:function:paige-cloud-production-github-review:<numeric version>`.
- API Gateway: exact `apiId`, stage `$default`, route key `POST /v1/github-production-review`, AWS_IAM authorization, no raw query string, body <= 2048 bytes.
- Two seats, `coder` and `ria`, each with a distinct IAM role ID (`AROA...`), role name and actor UUID. The IAM authorizer must present `assumed-role/<roleName>/<sessionName>` and `userId == roleId:sessionName`.
- The request body is exactly `{reviewId, repositoryId, pullNumber, head, tree, decision}` where decision is `approve` or `withdraw`.
- The original Trust grant must be current and is re-locked by the authoring port before writing.

## Reviewer role templates (not deployed)

`coder-role-trust.json` and `coder-role-policy.json` (and the equivalent `ria-` files) define the least-privilege pattern:

- Trust: only the existing GitHub Actions OIDC provider, with `aud = sts.amazonaws.com` and an exact fixed `sub` for a protected workflow in an immutable environment.
- Permission: only `execute-api:Invoke` on the exact POST route of the exact API ID.

`<API_ID>` and the final workflow refs remain parameters to be filled when the route is mounted. Each reviewer workflow must run in its own protected environment, present `id-token: write`, assume only its own role, and post one reviewed decision. A shared workflow or shared role would not satisfy the two-seat requirement.

Protected workflow templates are prepared at `.github/workflows/production-review-coder.yml` and `.github/workflows/production-review-ria.yml` (they are not active until the roles, environments and route exist).

## Grounded inventory (read-only AWS checks)

- GitHub Actions OIDC provider exists (`aud = sts.amazonaws.com`).
- `PAIGEIndependentReviewPilotExecution` (`AROA5KD33UEOZZMPDSF3N`) trusts only `lambda.amazonaws.com`; it is a Lambda execution role, not a reviewer identity, and cannot be reused as one.
- No role named for a coder or RIA reviewer exists.
- No Roles Anywhere anchor or profile exists, so no external CA is required or paid for.

## Incremental cost

- AWS: $0. IAM roles and OIDC federation are free; the only metered activity is a handful of API Gateway requests per release, far below any material charge. No Roles Anywhere, no CA, no new Lambda for identity.
- GitHub: standard runners under the existing plan. The review workflows run only when a release is reviewed.
- Reviewer engine: any qualified PAIGE review environment (OpenCode or another authorized environment). No new paid service is activated.

## The one Owner decision

**Appoint the reviewer-platform custodian and authorize the two protected reviewer identities.** Concretely: authorize the named PAIGE Identity & Access operator to create `paige-cloud-reviewer-coder` and `paige-cloud-reviewer-ria` (federated to the existing GitHub Actions OIDC provider) plus the `reviewer-coder` and `reviewer-ria` protected environments, each requiring the Owner's explicit approval per run. This establishes two separately controlled PAIGE-owned signing holders whose custody does not depend on any AI provider.

No credentials, roles, environments or routes are created until that decision is recorded.
