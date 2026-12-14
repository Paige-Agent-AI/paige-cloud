import { validProductionCommit } from "./production-deployments.mjs";
import { isGitHubDeploymentBranch } from "./github-deployment-events.mjs";
import { createGitHubProductionReviewTargetReader, reviewGrantExpiration } from "./github-production-review-target.mjs";

const path = "/v1/github-production-review";
const route = `POST ${path}`;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const roleId = /^AROA[A-Z0-9]{17}$/;
const roleName = /^[\w+=,.@-]{1,64}$/;
const sessionName = /^[\w+=,.@-]{2,64}$/;
const providerId = /^[1-9][0-9]{0,15}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const inputKeys = ["reviewId", "repositoryId", "pullNumber", "head", "tree", "decision"];

function reply(statusCode) {
  return { statusCode, headers: { "cache-control": "no-store" }, body: "" };
}

// Only mount behind this exact AWS_IAM API Gateway route, using permission for
// that qualified endpoint to invoke the numeric Lambda. Caller-supplied headers
// or request data never decide the reviewer identity, class or review time.
export function createGitHubProductionReviewReceiver({ accountId, apiId, stage, functionArn, reviewers,
  readEnrolledTarget, openEvidenceReader, recordOriginalDecision, clock = Date.now,
  readOriginalTarget = createGitHubProductionReviewTargetReader({ readEnrolledTarget, openEvidenceReader, clock }) }) {
  const functionVersion = typeof functionArn === "string" &&
    /^arn:aws:lambda:us-east-2:([0-9]{12}):function:paige-cloud-production-github-review:([1-9][0-9]{0,9})$/.exec(functionArn);
  const seats = ["coder", "ria"].map(kind => ({ kind, ...reviewers?.[kind] }));
  if (!functionVersion || functionVersion[0] !== functionArn || functionVersion[1] !== accountId ||
      typeof apiId !== "string" || !/^[a-z0-9]{10}$/.test(apiId) ||
      stage !== "$default" ||
      !seats.every((seat, index) => seat.kind === ["coder", "ria"][index] && roleId.test(seat.roleId ?? "") &&
        roleName.test(seat.roleName ?? "") && uuid.test(seat.actor ?? "")) ||
      ["roleId", "roleName", "actor"].some(field => seats[0][field] === seats[1][field]) ||
      [readOriginalTarget, recordOriginalDecision].some(port => typeof port !== "function")) {
    throw new TypeError("Requires the pinned review endpoint and two distinct authorized review identities");
  }

  return async function receive(event, context) {
    const gateway = event?.requestContext;
    const identity = gateway?.authorizer?.iam;
    if (context?.invokedFunctionArn !== functionArn || context.functionVersion !== functionVersion[2] ||
        gateway?.apiId !== apiId || gateway.stage !== stage || gateway.accountId !== accountId ||
        event.version !== "2.0" || gateway.routeKey !== route || event.routeKey !== route ||
        gateway.http?.method !== "POST" || gateway.http.path !== path || event.rawPath !== path ||
        event.rawQueryString !== "") return reply(404);

    const prefix = `arn:aws:sts::${accountId}:assumed-role/`;
    const byRole = typeof identity?.userArn === "string" && identity.userArn.startsWith(prefix)
      ? identity.userArn.slice(prefix.length).split("/") : [];
    const reviewer = byRole.length === 2 && sessionName.test(byRole[1]) && identity.accountId === accountId &&
      seats.find(seat => seat.roleName === byRole[0] && identity.userId === `${seat.roleId}:${byRole[1]}`);
    if (!reviewer) return reply(403);
    if (event.isBase64Encoded === true || typeof event.body !== "string" || Buffer.byteLength(event.body) > 2048) return reply(400);

    let selection;
    try { selection = JSON.parse(event.body); } catch { return reply(400); }
    if (!selection || Object.keys(selection).length !== inputKeys.length ||
        !inputKeys.every(key => Object.hasOwn(selection, key) && typeof selection[key] === "string") ||
        !uuid.test(selection.reviewId) ||
        !providerId.test(selection.repositoryId) || !providerId.test(selection.pullNumber) ||
        !validProductionCommit(selection.head) || !validProductionCommit(selection.tree) ||
        !["approve", "withdraw"].includes(selection.decision)) return reply(400);

    try {
      const { decision, ...key } = selection;
      const subject = Object.freeze({ reviewerClass: reviewer.kind, reviewerActor: reviewer.actor, reviewerRoleId: reviewer.roleId });
      const target = await readOriginalTarget(Object.freeze(key), subject);
      const scope = target?.scope;
      if (scope?.environment !== "production" || !uuid.test(scope.organization ?? "") || !slug.test(scope.project ?? "") ||
          !slug.test(scope.application ?? "") || !uuid.test(target.authorActor ?? "") ||
          !uuid.test(target.bindingId ?? "") || !isGitHubDeploymentBranch(target.ref) ||
          seats.some(seat => seat.actor === target.authorActor) || Object.keys(key).some(field => key[field] !== target[field]) ||
          !(decision === "approve" ? target.state === "open" : ["open", "merged"].includes(target.state))) return reply(409);
      const grant = target.reviewerGrant;
      const observed = clock();
      if (reviewGrantExpiration(grant, scope, key.reviewId, subject) <= observed) return reply(403);
      // The original authoring port must lock this same grant before writing.
      const result = await recordOriginalDecision(Object.freeze({ ...key, scope: Object.freeze({ ...scope }),
        bindingId: target.bindingId, ref: target.ref, authorActor: target.authorActor,
        ...subject, reviewerGrantId: grant.id, decision, observedAt: new Date(observed).toISOString() }));
      if (result === "recorded" || result === "same") return reply(204);
      return reply(result === "denied" ? 403 : 503);
    } catch { return reply(503); }
  };
}
