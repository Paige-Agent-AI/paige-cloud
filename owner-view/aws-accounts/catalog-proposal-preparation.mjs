const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const segment = /^[a-z0-9][a-z0-9-]{0,47}$/;
const digest = /^[a-f0-9]{64}$/;
const workVersion = /^[1-9][0-9]{0,18}$/;
export const catalogProposalRequestRef = /^[A-Za-z0-9_-]{22,96}$/;

const prepareSql = `SELECT CAST(private.prepare_cloud_catalog_decline_work_v1(
  CAST(:organization AS uuid), CAST(:actor AS uuid), CAST(:connectionId AS uuid),
  :project, :application, :environment, CAST(:intentId AS uuid), CAST(:threadId AS uuid)
) AS text)`;

const readPreparationSql = `SELECT CAST(private.read_cloud_catalog_decline_preparation_v1(
  CAST(:organization AS uuid), CAST(:actor AS uuid), CAST(:connectionId AS uuid),
  :project, :application, :environment, CAST(:intentId AS uuid), CAST(:threadId AS uuid)
) AS text)`;

const readChoiceReceiptSql = `SELECT CAST(private.read_cloud_catalog_choice_receipt_v1(
  CAST(:organization AS uuid), CAST(:actor AS uuid), CAST(:connectionId AS uuid),
  :project, :application, :environment, CAST(:intentId AS uuid), CAST(:threadId AS uuid),
  CAST(:presentationRef AS uuid), :choice
) AS text)`;

function projectChoiceReceipt(value) {
  if (typeof value !== "string") return null;
  const receipt = JSON.parse(value);
  if (receipt?.state !== "closed" || receipt.attempt !== 1 ||
      !matches(receipt.workId, uuid) || !matches(receipt.workVersion, workVersion)) return null;
  return { state: "closed", workId: receipt.workId, workVersion: receipt.workVersion, attempt: 1 };
}

function matches(value, pattern) {
  return typeof value === "string" && pattern.test(value);
}

function projectPreparation(value, request, binding, now) {
  if (typeof value !== "string") return null;
  const work = JSON.parse(value);
  const proposal = work?.proposal;
  const { organization, project, application, environment } = request.scope;
  const path = `/api/cloud/v1/organizations/${organization}/projects/${project}/applications/${application}/environments/${environment}/services`;
  if (work?.state !== "prepared" || work.execution !== "unavailable" || work.attempt !== 1 ||
      !matches(work.workId, uuid) || !matches(work.workVersion, workVersion) ||
      typeof work.replayed !== "boolean" || typeof work.expiresAt !== "string" ||
      !(Date.parse(work.expiresAt) > now) ||
      proposal?.operation !== "services.catalog.read" || proposal.method !== "GET" || proposal.path !== path ||
      proposal.sponsorId !== request.actor || proposal.connectionId !== request.connectionId ||
      proposal.threadId !== binding.threadId || proposal.proposalId !== binding.intentId ||
      !matches(proposal.proposalDigest, digest)) return null;

  return {
    state: "catalog_proposal_prepared",
    execution: "unavailable",
    requestRef: request.requestRef,
    workId: work.workId,
    workVersion: work.workVersion,
    attempt: 1,
    threadId: binding.threadId,
    proposalId: proposal.proposalId,
    proposalDigest: proposal.proposalDigest,
    expiresAt: work.expiresAt,
    replayed: work.replayed
  };
}

// The resolver uses the original protected host's durable request binding. The
// HTTP caller's request reference is a lookup key, not a Work or thread ID.
export function createCatalogProposalPreparation({
  resolveCatalogHostBinding, queryOne, readQueryOne, readChoiceReceiptQueryOne, clock = Date.now
}) {
  if (typeof resolveCatalogHostBinding !== "function" || typeof queryOne !== "function") {
    throw new Error("Protected proposal binding and Work client are required");
  }

  async function access({ actor, scope, connectionId, requestRef }, query, project, unavailable, unknown = unavailable) {
    if (![actor, scope?.organization, connectionId].every(id => matches(id, uuid)) ||
        ![scope?.project, scope?.application, scope?.environment].every(id => matches(id, segment)) ||
        !matches(requestRef, catalogProposalRequestRef)) {
      return { status: 404 };
    }

    const target = Object.freeze({
      organization: scope.organization, project: scope.project,
      application: scope.application, environment: scope.environment
    });
    const request = Object.freeze({ actor, scope: target, connectionId, requestRef });
    let resolved;
    try {
      resolved = await resolveCatalogHostBinding(Object.freeze({ ...target, sponsorId: actor, connectionId }), requestRef);
    } catch {
      return { status: 503, error: unavailable };
    }
    if (resolved === null) return { status: 404 };
    if (!matches(resolved?.intentId, uuid) || !matches(resolved?.threadId, uuid) ||
        resolved.intentId === requestRef || resolved.threadId === requestRef ||
        resolved.intentId === resolved.threadId) {
      return { status: 503, error: unavailable };
    }

    const binding = Object.freeze({ intentId: resolved.intentId, threadId: resolved.threadId });
    try {
      const value = await query({ ...target, actor, connectionId, ...binding });
      if (value === null) return { status: 404 };
      const result = project(value, request, binding);
      if (result) return { status: 200, result };
    } catch {
      // A missing or unreadable response cannot confirm a native outcome.
    }
    return { status: 503, error: unknown };
  }

  const prepared = (value, request, binding) => projectPreparation(value, request, binding, clock());
  return {
    prepare: request => access(request,
      params => queryOne(prepareSql, params), prepared,
      "catalog_proposal_unavailable", "catalog_proposal_outcome_unknown"),
    ...(typeof readQueryOne === "function" && {
      readExisting: request => access(request, params => readQueryOne(readPreparationSql, params),
        (value, scope, binding) => {
          const result = prepared(value, scope, binding);
          return result?.replayed ? result : null;
        }, "catalog_presentation_unavailable")
    }),
    ...(typeof readChoiceReceiptQueryOne === "function" && {
      readChoiceReceipt(request) {
        const { presentationRef, choice } = request;
        if (!matches(presentationRef, uuid) || (choice !== "approve" && choice !== "decline")) {
          return Promise.resolve({ status: 404 });
        }
        return access(request, params => readChoiceReceiptQueryOne(readChoiceReceiptSql, { ...params, presentationRef, choice }),
          projectChoiceReceipt, "catalog_choice_confirmation_unavailable", "catalog_choice_outcome_unknown");
      }
    })
  };
}
