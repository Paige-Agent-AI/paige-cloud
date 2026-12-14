const accountsScope = "CAST(:actor AS uuid), CAST(:organization AS uuid), :project, :application, :environment";
const readSnapshot = `SELECT CAST(cloud_accounts.read_github_connect_review_snapshot_v1(
  ${accountsScope}, :repositoryId) AS text)`;
const publish = `SELECT CAST(jsonb_build_object('recorded',paige_trust.publish_current_cloud_github_connect_decision_v1(
  CAST(:approvalId AS uuid), :evidenceSha256, CAST(:claim AS jsonb), CAST(:expiresAt AS timestamptz))) AS text)`;
const readBinding = `SELECT CAST(cloud_accounts.read_reviewed_github_connect_operation_v1(
  CAST(:operationId AS uuid), ${accountsScope}, CAST(:approvalId AS uuid),
  :evidenceSha256, :repositoryId, :ref, :commit) AS text)`;
const bind = `SELECT CAST(cloud_accounts.apply_reviewed_github_connect_operation_v1(
  CAST(:operationId AS uuid), ${accountsScope}, CAST(NULLIF(:expectedBindingId, '') AS uuid),
  CAST(:approvalId AS uuid), :evidenceSha256, :repositoryId, :repository, :ref, :commit,
  CAST(:consentReceiptId AS uuid), :installationId, CAST(:providerValidUntil AS timestamptz)) AS text)`;

function receiptParameters({ claim, approvalId, evidenceSha256 }) {
  const { operationId, actor, organization, project, application, environment, repositoryId, ref, commit } = claim;
  return { operationId, actor, organization, project, application, environment, approvalId, evidenceSha256,
    repositoryId, ref, commit };
}

// Each fixed query is executed through its own confined service. It is unsafe
// to reuse the ordinary Accounts database login for either query.
export function createGitHubConnectApprovalRecords({ queryAccounts, queryTrust }) {
  if (typeof queryAccounts !== "function" || typeof queryTrust !== "function" || queryAccounts === queryTrust) {
    throw new TypeError("Separate protected Accounts and Trust query ports are required");
  }
  return {
    readCurrentSnapshot({ actor, scope: { organization, project, application, environment }, repositoryId }, signal) {
      return queryAccounts(readSnapshot, { actor, organization, project, application, environment, repositoryId }, signal);
    },
    async publishDecision({ approvalId, claim, evidenceSha256, expiresAt }, signal) {
      const result = await queryTrust(publish, {
        approvalId, claim: JSON.stringify(claim), evidenceSha256, expiresAt,
      }, signal);
      return result?.recorded === true;
    },
    readBinding(approval, signal) {
      return queryAccounts(readBinding, receiptParameters(approval), signal);
    },
    applyBinding(approval, providerValidUntil, signal) {
      const { expectedBindingId, repository, consentReceiptId, installationId } = approval.claim;
      return queryAccounts(bind, { ...receiptParameters(approval), expectedBindingId: expectedBindingId ?? "",
        repository, consentReceiptId, installationId, providerValidUntil }, signal);
    },
  };
}
