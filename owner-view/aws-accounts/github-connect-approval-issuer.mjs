import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { isGitHubDeploymentBranch } from "./github-deployment-events.mjs";

const reviewPurpose = "paige.cloud.github-connect.review.v1";
const reviewLifetimeMs = 120_000;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const numericId = /^[1-9][0-9]{0,19}$/;
const repositoryName = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/;
const sha256 = /^[a-f0-9]{64}$/;
const gitCommit = /^(?!0{40}$)[a-f0-9]{40}$/;
const scopeFields = ["organization", "project", "application", "environment"];
const snapshotFields = ["repository", "installationId", "consentReceiptId", "expectedBindingId",
  "accountsMembershipRevision", "accountsProjectGrantRevision", "consentExpiresAt"];

const matches = (pattern, value) => typeof value === "string" && pattern.test(value);
const unavailable = () => ({ status: 503 });
const forbidden = () => ({ status: 404 });

function checkedSelection(input, allowProductionBinding) {
  const { actor, scope, operationId, repositoryId, ref, sessionBinding, revalidate, signal } = input;
  if (!matches(uuid, actor) || !matches(uuid, scope?.organization) ||
      !matches(slug, scope?.project) || !matches(slug, scope?.application) ||
      (scope.environment !== "preview" && !(allowProductionBinding === true && scope.environment === "production")) ||
      !matches(uuid, operationId) || !matches(numericId, repositoryId) || !isGitHubDeploymentBranch(ref) ||
      !matches(sha256, sessionBinding) || typeof revalidate !== "function" || signal?.aborted) return null;
  const target = Object.freeze(Object.fromEntries(scopeFields.map(field => [field, scope[field]])));
  return Object.freeze({ actor, scope: target, operationId, repositoryId, ref });
}

function checkedSnapshot(record, selection) {
  if (record?.actor !== selection.actor || !scopeFields.every(field => record.scope?.[field] === selection.scope[field]) ||
      record.repositoryId !== selection.repositoryId || !matches(repositoryName, record.repository) ||
      !matches(numericId, record.installationId) || !matches(uuid, record.consentReceiptId) ||
      !matches(uuid, record.accountsMembershipRevision) || !matches(uuid, record.accountsProjectGrantRevision) ||
      (record.expectedBindingId !== null && !matches(uuid, record.expectedBindingId)) ||
      !Number.isSafeInteger(record.consentExpiresAt)) return null;
  return Object.freeze(Object.fromEntries(snapshotFields.map(field => [field, record[field]])));
}

function reviewToken(key, data, sessionBinding) {
  const encoded = Buffer.from(JSON.stringify(data)).toString("base64url");
  const mac = createHmac("sha256", key).update(reviewPurpose).update("\0")
    .update(sessionBinding).update("\0").update(encoded).digest("base64url");
  return `${encoded}.${mac}`;
}

function readReviewToken(key, token, sessionBinding) {
  if (typeof token !== "string" || token.length > 4096 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const [payload, mac] = token.split(".");
  const checked = createHmac("sha256", key).update(reviewPurpose).update("\0")
    .update(sessionBinding).update("\0").update(payload).digest("base64url");
  if (!timingSafeEqual(Buffer.from(mac), Buffer.from(checked))) return null;
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
}

function sameSelection(left, right) {
  return left?.actor === right.actor && left.operationId === right.operationId &&
    left.repositoryId === right.repositoryId && left.ref === right.ref &&
    scopeFields.every(field => left.scope?.[field] === right.scope[field]);
}

// Mount behind the original Accounts session and the separately entitled Trust
// publisher. The Accounts reader projects only a currently eligible, exact 021
// receipt and scope. The signed review cannot itself write a repository binding.
export function createGitHubConnectApprovalIssuer({
  reviewKey, readCurrentSnapshot, readRepositoryAccess, publishDecision, connectDecision, clock = Date.now,
  allowProductionBinding = false,
}) {
  if (!matches(sha256, reviewKey) ||
      [readCurrentSnapshot, readRepositoryAccess, publishDecision, clock].some(port => typeof port !== "function")) {
    throw new TypeError("Protected GitHub Connect approval ports are required");
  }
  const key = Buffer.from(reviewKey, "hex");

  function decisionFor(review, token) {
    const { scope, ...fields } = review.selection;
    const { consentExpiresAt, ...proof } = review.snapshot;
    const claim = Object.freeze({ ...fields, ...scope, ...proof, commit: review.commit });
    return Object.freeze({ approvalId: review.approvalId, claim,
      evidenceSha256: createHash("sha256").update(reviewPurpose).update("\0").update(token).digest("hex"),
      expiresAt: new Date(review.expires).toISOString() });
  }

  async function prepare(input = {}) {
    const selection = checkedSelection(input, allowProductionBinding);
    if (!selection) return forbidden();
    const { revalidate, signal, sessionBinding } = input;
    try {
      if (await revalidate() !== true || signal?.aborted) return forbidden();
      const snapshot = checkedSnapshot(await readCurrentSnapshot(selection, signal), selection);
      if (!snapshot || snapshot.consentExpiresAt <= clock() || signal?.aborted) return forbidden();
      const proof = await readRepositoryAccess(Object.freeze({
        ...selection, repository: snapshot.repository, installationId: snapshot.installationId,
      }), signal);
      if (proof?.status !== "authorized" || proof.installationId !== snapshot.installationId ||
          proof.repositoryId !== selection.repositoryId || proof.repository?.toLowerCase() !== snapshot.repository ||
          proof.ref !== selection.ref || !matches(gitCommit, proof.commit)) {
        return proof?.status === "ineligible" ? forbidden() : unavailable();
      }
      const commit = proof.commit;
      const providerUntil = Date.parse(proof.providerValidUntil);
      if (await revalidate() !== true || signal?.aborted) return forbidden();
      const now = clock();
      const expires = Math.min(now + reviewLifetimeMs, snapshot.consentExpiresAt);
      if (expires <= now || !Number.isFinite(providerUntil) || providerUntil <= now) return unavailable();
      const review = { selection, snapshot, commit, approvalId: randomUUID(), expires };
      return { status: 200, repository: snapshot.repository, ref: selection.ref, commit,
        expiresAt: new Date(expires).toISOString(), reviewToken: reviewToken(key, review, sessionBinding) };
    } catch {
      return unavailable();
    }
  }

  async function approve(input = {}) {
    const selection = checkedSelection(input, allowProductionBinding);
    const { revalidate, signal, sessionBinding, reviewedCommit, reviewToken: token } = input;
    if (!selection || !matches(gitCommit, reviewedCommit)) return forbidden();
    try {
      const review = readReviewToken(key, token, sessionBinding);
      if (!review || !sameSelection(review.selection, selection) || review.commit !== reviewedCommit ||
          !matches(uuid, review.approvalId) || !Number.isSafeInteger(review.expires) || review.expires <= clock()) return forbidden();
      if (await revalidate() !== true || signal?.aborted) return forbidden();
      const snapshot = checkedSnapshot(await readCurrentSnapshot(selection, signal), selection);
      if (!snapshot || snapshotFields.some(field => review.snapshot?.[field] !== snapshot[field])) return forbidden();
      if (await revalidate() !== true || signal?.aborted || review.expires <= clock()) return forbidden();

      const approval = decisionFor(review, token);
      const recorded = await publishDecision(approval, signal);
      if (review.expires <= clock() || signal?.aborted) return unavailable();
      return recorded === true ? { status: 200, operationId: selection.operationId, approvalId: approval.approvalId } : unavailable();
    } catch {
      return unavailable();
    }
  }

  async function connect(input = {}) {
    const selection = checkedSelection(input, allowProductionBinding);
    const { revalidate, signal, sessionBinding, reviewedCommit, reviewToken: token } = input;
    if (!selection || !matches(gitCommit, reviewedCommit)) return forbidden();
    try {
      const review = readReviewToken(key, token, sessionBinding);
      if (!review || !sameSelection(review.selection, selection) || review.commit !== reviewedCommit ||
          !matches(uuid, review.approvalId) || !Number.isSafeInteger(review.expires)) return forbidden();
      if (await revalidate() !== true || signal?.aborted) return forbidden();
      // The protected worker may recover an existing exact operation after
      // expiry. Only the original current Trust decision can cause a new bind.
      const result = await connectDecision(decisionFor(review, token), signal);
      if (await revalidate() !== true || signal?.aborted) return forbidden();
      if (result?.status === "ineligible") return forbidden();
      if (result?.status === "changed") return { status: 409 };
      const connection = { operationId: selection.operationId, repositoryId: selection.repositoryId, ref: selection.ref };
      if (result?.status !== "connected" ||
          Object.entries(connection).some(([field, value]) => result.connection?.[field] !== value)) return unavailable();
      return { status: 200, connection };
    } catch {
      return unavailable();
    }
  }

  return { prepare, approve, ...(typeof connectDecision === "function" && { connect }) };
}
