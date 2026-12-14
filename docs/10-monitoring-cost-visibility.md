# PAIGE Cloud monitoring, recovery and costs

## Financial visibility and delegated admission

Apply the PAIGE Lean Capital & Delegated Financial Authority Standard (LCDA) through DOC-05, DOC-06 and Governing Requirement PC-GR-32. Use the current restricted financial baseline in DOC-07 IP-073. Product and workload costs flow through authorized Cloud Usage & Costs and Platform Operator views.

1. Resolve the workload, purpose, provider, permitted scope, risk, time window and workload ceiling through current Trust and Spine authority. Reuse an applicable delegation and the dated corporate procurement evidence. Refresh provider observations and concurrent reservations proportionately. Reopen the decision when authority expires, scope or evidence changes materially, or uncertainty affects safe admission.
2. Reconcile credits separately from gross accrued and forecast charges. Count each overlapping actual, forecast, commitment and reservation once. Include uncovered commitments and billing-lag uncertainty. Check the workload allowance and working envelope independently, with protected contingency outside routine admission.
3. Reserve capacity atomically through original Work. Use an idempotent reservation for the same admitted operation, constrain execution to its approved lifetime and usage, and reconcile ambiguous outcomes before retry. Attribute provider evidence to the organization, project, application, environment and workload. Original Rail records the authority, effects and verified teardown. Settle and release the reservation after reconciliation.

Use scoped projections for reads. Keep the signed or independently verified payer evidence, commitment allocations and admission receipts in authorized custody. Missing material evidence holds the affected workload. Routine work proceeds under valid existing delegation, while reserved procurement, activation and release decisions retain their own controls. These are acceptance conditions for financial admission. Confirm live enforcement and settlement from runtime evidence.

## Readback on November 20, 2026

- Hostinger hPanel showed KVM 2 running Ubuntu **26.04 LTS** in Boston 2, with 2 vCPU, 8 GB RAM, 100 GB disk and 8 TB monthly bandwidth. The earlier handoff listed Ubuntu 24.04. hPanel showed 2% CPU and 9% memory over the previous 24 hours, with 6 GB disk in use. Coolify sampled 1.9% CPU, 0.98 GB memory and 6.6% disk.
- Coolify Cloud 4.7.6 reported server `p2mh5nemklmkmb6rtnuw8swd` reachable and usable. Legacy F1, v3 and v4 were healthy, with Dockerfile healthchecks and the separate application-level health setting disabled. Three other legacy resources showed exited/unhealthy.
- Hostinger payment history showed **$13.99 paid November 19** for KVM 2. Subscriptions showed **$24.49 renewal before tax**, auto-renewing December 19. The Coolify billing portal showed **$5/month**, with a $5 invoice paid November 19 and the next bill December 19. hPanel showed a weekly backup schedule and zero snapshots/backups during inspection.
- On owner authorization, the Coolify team changed to the included hosted email provider. Deployment failure, server disk usage and unreachable server email events were already selected. Coolify reported one test email sent to the team owner. The provider result and inbox delivery are separate checks.

| Legacy app | Deployment ID | Readback |
|---|---|---|
| `fxfz4l18wzsufmveobxljvce` | `4tsawvm684qvrx9eph2dr20e` | Finished, HTTPS health 200 `ok`, build `dev-mwo0rpxa` |
| `dbruxwisffft4ua1scxckjou` | `og8z57q2lnonrvawhrlvrlgh` | Finished, Coolify healthy |
| `x9mjc06noelwqupykogyppqj` | `dggrpvieekke4oruun3gasoz` | Finished, HTTPS health 200 `ok v3`, build `dev-mwp9juuh` |
| `2xohh97jxgrsjschqjcae6gn` | `07hfnz1k56kycjb0ijfmpgyf` | Finished, HTTPS health 200 `ok`, build `dev-mwp9juuh` |

Coolify reported `HEAD` for the legacy deployment records. The [digest release runbook](05-rollback-runbook.md) applies to the dedicated F2 app.

## Operating the governed preview

- Inspect Coolify application status and deployment logs, then probe `/healthz`, `/version.json` and `/release.json` over HTTPS. Use application logs for startup and requests.
- Verify the existing alert destinations for deployment failures, stopped containers, server reachability and disk usage. Record delivery after a controlled failure or notification test. Platform capability and configuration alone do not prove delivery.
- Keep the private Cloud repo, both GHCR images, release records and the nonsecret Coolify app settings. The static preview has no data volumes. Restore requires the saved configuration, registry access and TLS on a working host. Retrieve credentials from the approved secret store.
- GitHub organization billing showed zero-dollar enforced overage budgets for Actions and Packages. One VPS hosts all previews. A host outage can affect each of them and there is no second host for failover.
