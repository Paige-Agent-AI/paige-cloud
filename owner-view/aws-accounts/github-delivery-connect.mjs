import { isGitHubDeploymentBranch } from "./github-deployment-events.mjs";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const providerId = /^[1-9][0-9]{0,19}$/;
const repositoryName = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_.-]{1,100}$/;
const commit = /^[a-f0-9]{40}$/;
const digest = /^[a-f0-9]{64}$/;
const scopeFields = ["organization", "project", "application", "environment"];
const scopeArgs = "CAST(:actor AS uuid), CAST(:organization AS uuid), :project, :application, :environment";
const readSql = `SELECT CAST(cloud_accounts.read_github_current_binding_receipt_v1(${scopeArgs}) AS text)`;
const writeSql = `SELECT CAST(cloud_accounts.record_approved_github_connect_v1(
  CAST(:operationId AS uuid), ${scopeArgs}, CAST(:expectedBindingId AS uuid), CAST(:approvalReceiptId AS uuid),
  :evidenceSha256, :repositoryId, :repository, :ref, :reviewedCommit,
  CAST(:consentReceiptId AS uuid), :installationId, CAST(:providerValidUntil AS timestamptz)) AS text)`;

const matches = (pattern, value) => typeof value === "string" && pattern.test(value);
const sameConnection = (receipt, selected) => receipt?.operationId === selected.operationId &&
  receipt.repositoryId === selected.repositoryId && receipt.ref === selected.ref;

// The protected setup host supplies current verified approval and consent evidence.
// Its write runs as the original Accounts owner and locks the Trust decision on the same primary.
export function createGitHubDeliveryConnect({ readConnectApproval, readRepositoryAccess, queryOne, clock = Date.now }) {
  if ([readConnectApproval, readRepositoryAccess, queryOne, clock].some(port => typeof port !== "function")) {
    throw new TypeError("Protected Connect approval, provider and Accounts ports are required");
  }

  return async function connect({ actor, scope, intent, revalidate, signal } = {}) {
    if (intent?.action !== "connect" || !matches(uuid, actor) || !matches(uuid, scope?.organization) ||
        !matches(slug, scope.project) || !matches(slug, scope.application) || scope.environment !== "preview" ||
        !matches(uuid, intent.operationId) || !matches(providerId, intent.repositoryId) || !isGitHubDeploymentBranch(intent.ref) ||
        typeof revalidate !== "function" || signal?.aborted) return { status: 404 };

    const selected = Object.freeze({ operationId: intent.operationId, repositoryId: intent.repositoryId, ref: intent.ref });
    const target = Object.freeze(Object.fromEntries(scopeFields.map(field => [field, scope[field]])));
    const keys = Object.freeze({ actor, ...target });
    const approvalRequest = Object.freeze({ actor, scope: target, ...selected });
    const current = async () => (await revalidate()) === true && !signal?.aborted;
    const matchesApproval = approval => approval?.actor === actor &&
      scopeFields.every(field => approval.scope?.[field] === target[field]) && sameConnection(approval, selected);

    try {
      if (!await current()) return { status: 404 };
      const prior = await queryOne(readSql, keys);
      if (prior?.operationId === selected.operationId) {
        if (!sameConnection(prior, selected)) return { status: 409 };
        return await current() ? { status: 200, connection: selected } : { status: 404 };
      }

      const approval = await readConnectApproval(approvalRequest, signal);
      if (!approval) return { status: 503 };
      if (!matchesApproval(approval) || !matches(repositoryName, approval.repository) ||
          !matches(providerId, approval.installationId) || !matches(uuid, approval.consentReceiptId) ||
          !matches(uuid, approval.approvalReceiptId) || approval.approvalReceiptId === approval.consentReceiptId ||
          !matches(digest, approval.evidenceSha256) || !matches(commit, approval.reviewedCommit) ||
          approval.reviewedCommit === "0".repeat(40) ||
          (approval.expectedBindingId !== null && !matches(uuid, approval.expectedBindingId))) return { status: 404 };

      const { repository, installationId, consentReceiptId, approvalReceiptId,
        evidenceSha256, expectedBindingId, reviewedCommit } = approval;
      const approvedEvidence = { repository, installationId, consentReceiptId, approvalReceiptId,
        evidenceSha256, expectedBindingId, reviewedCommit };
      const proof = await readRepositoryAccess(Object.freeze({
        repository, installationId, repositoryId: selected.repositoryId, ref: selected.ref,
      }), signal);
      if (proof?.status === "ineligible") return { status: 404 };
      if (proof?.status !== "authorized" || proof.installationId !== installationId ||
          proof.repositoryId !== selected.repositoryId || proof.ref !== selected.ref ||
          proof.repository?.toLowerCase() !== repository.toLowerCase()) return { status: 503 };
      if (proof.commit !== reviewedCommit) return { status: 409 };

      const providerValidUntil = proof.providerValidUntil;
      const expiresAt = typeof providerValidUntil === "string" ? Date.parse(providerValidUntil) : NaN;
      if (!Number.isFinite(expiresAt) || new Date(expiresAt).toISOString() !== providerValidUntil) return { status: 503 };
      if (!await current()) return { status: 404 };
      // Project access alone cannot prove the approval and App consent survived the provider read.
      const latestApproval = await readConnectApproval(approvalRequest, signal);
      if (!latestApproval) return { status: 503 };
      if (signal?.aborted || !matchesApproval(latestApproval) ||
          Object.entries(approvedEvidence).some(([field, value]) => latestApproval[field] !== value)) return { status: 404 };
      if (expiresAt <= clock()) return { status: 503 };

      const recorded = await queryOne(writeSql, {
        ...keys, ...selected, ...approvedEvidence, providerValidUntil,
      });
      if (["binding_changed", "binding_operation_conflict", "binding_method_conflict", "repository_identity_conflict"]
          .includes(recorded?.error)) return { status: 409 };
      if (recorded?.operationId !== selected.operationId || !sameConnection(recorded.connection, selected)) {
        return { status: 503 };
      }
      const readback = await queryOne(readSql, keys);
      if (!await current()) return { status: 404 };
      return sameConnection(readback, selected) ? { status: 200, connection: selected } : { status: 503 };
    } catch {
      return { status: 503 };
    }
  };
}
