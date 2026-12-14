import { createHmac, timingSafeEqual } from "node:crypto";

export const githubDeploymentWebhookPath = "/api/cloud/v1/delivery/github/webhook";
const sha = /^[a-f0-9]{40}$/;
const zeroCommit = "0".repeat(40);
const deliveryId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const maxBodyBytes = 1_048_576;
const installationActions = new Set(["created", "deleted", "suspend", "unsuspend", "new_permissions_accepted"]);
const repositoryActions = new Map([["added", "repositories_added"], ["removed", "repositories_removed"]]);

export function hasGitHubDeploymentSignature(event) {
  const signature = event.headers?.["x-hub-signature-256"];
  return typeof signature === "string" && /^sha256=[a-f0-9]{64}$/.test(signature);
}

function providerId(id) {
  return Number.isSafeInteger(id) && id > 0 ? String(id) : null;
}

function intakeStatus(result) {
  if (result === "accepted" || result === "duplicate") return 202;
  return result === "ineligible" ? 204 : 503;
}

export function isGitHubDeploymentBranch(ref) {
  if (typeof ref !== "string" || !ref.startsWith("refs/heads/")) return false;
  const name = ref.slice("refs/heads/".length);
  return name.length > 0 && Buffer.byteLength(name) <= 255 &&
    !/[\x00-\x20\x7f~^:?*[\]\\]|\.\.|@\{|\/$|\.$/.test(name) &&
    name.split("/").every(part => part && !part.startsWith(".") && !part.endsWith(".lock"));
}

export function readCompletedGitHubPushWorkflow(payload) {
  const run = payload?.workflow_run;
  if (payload?.action !== "completed" || run?.status !== "completed" ||
      run.conclusion !== "success" || run.event !== "push") return { status: 204 };
  const installationId = providerId(payload.installation?.id);
  const repositoryId = providerId(payload.repository?.id);
  const workflowId = providerId(run.workflow_id);
  const runId = providerId(run.id);
  const runAttempt = providerId(run.run_attempt);
  const ref = typeof run.head_branch === "string" ? "refs/heads/" + run.head_branch : null;
  if (!installationId || !repositoryId || !workflowId || !runId || !runAttempt ||
      !isGitHubDeploymentBranch(ref) || typeof run.head_sha !== "string" ||
      !sha.test(run.head_sha) || run.head_sha === zeroCommit) return { status: 400 };
  if (providerId(payload.workflow?.id) !== workflowId ||
      providerId(run.repository?.id) !== repositoryId || providerId(run.head_repository?.id) !== repositoryId) return { status: 204 };
  return { status: 200, run: { installationId, repositoryId, ref, commit: run.head_sha, workflowId, runId, runAttempt } };
}

export function createGitHubDeploymentEvents({ webhookSecret, acceptPush, reconcileInstallation, acceptCompletedRun }) {
  if (typeof webhookSecret !== "string" || Buffer.byteLength(webhookSecret) < 32 ||
      (typeof acceptPush !== "function" && typeof acceptCompletedRun !== "function")) {
    throw new Error("GitHub deployment events require the app secret and the original deployment intake");
  }

  return async function receive(event) {
    if (!hasGitHubDeploymentSignature(event)) return 401;
    const signature = event.headers["x-hub-signature-256"];
    if (typeof event.body !== "string") return 400;
    const maxEnvelope = event.isBase64Encoded ? Math.ceil(maxBodyBytes / 3) * 4 : maxBodyBytes;
    if (event.body.length > maxEnvelope) return 413;
    const body = Buffer.from(event.body, event.isBase64Encoded ? "base64" : "utf8");
    if (body.length > maxBodyBytes) return 413;
    const digest = createHmac("sha256", webhookSecret).update(body).digest();
    if (!timingSafeEqual(digest, Buffer.from(signature.slice(7), "hex"))) return 401;
    const type = event.headers?.["x-github-event"];
    if (type === "workflow_run" ? typeof acceptCompletedRun !== "function" :
      !["push", "installation", "installation_repositories"].includes(type)) return 204;

    const delivery = event.headers?.["x-github-delivery"];
    if (typeof delivery !== "string" || !deliveryId.test(delivery)) return 400;
    let payload;
    try {
      payload = JSON.parse(body.toString("utf8"));
    } catch {
      return 400;
    }
    if (type === "workflow_run") {
      const result = readCompletedGitHubPushWorkflow(payload);
      if (result.status !== 200) return result.status;
      return intakeStatus(await acceptCompletedRun(Object.freeze({ deliveryId: delivery.toLowerCase(), ...result.run })));
    }
    if (type !== "push") {
      const installationId = providerId(payload?.installation?.id);
      const action = payload?.action;
      if (!installationId || typeof action !== "string") return 400;
      const selection = repositoryActions.get(action);
      if (type === "installation" ? !installationActions.has(action) : !selection) return 204;
      const repositories = type === "installation_repositories" ? payload[selection] : [];
      if (!Array.isArray(repositories)) return 400;
      const repositoryIds = repositories.map(repository => providerId(repository?.id));
      if (repositoryIds.includes(null) || new Set(repositoryIds).size !== repositoryIds.length) return 400;
      if (typeof reconcileInstallation !== "function") return 503;

      // A lifecycle event asks the protected host to recheck provider authority.
      // It cannot grant access or revive an old connection from webhook data.
      return intakeStatus(await reconcileInstallation(Object.freeze({ deliveryId: delivery.toLowerCase(),
        installationId, type, action, repositoryIds: Object.freeze(repositoryIds) })));
    }
    if (typeof acceptPush !== "function") return 204;
    if (typeof payload?.ref !== "string") return 400;
    if (!payload.ref.startsWith("refs/heads/")) return 204;

    const installationId = providerId(payload.installation?.id);
    const repositoryId = providerId(payload.repository?.id);
    if (!installationId || !repositoryId ||
        !isGitHubDeploymentBranch(payload.ref) || typeof payload.before !== "string" || !sha.test(payload.before) ||
        typeof payload.after !== "string" || !sha.test(payload.after) ||
        typeof payload.deleted !== "boolean" || payload.deleted !== (payload.after === zeroCommit)) return 400;

    // The intake resolves current tenant, repository, ref and release policy. GitHub data supplies none of those grants.
    return intakeStatus(await acceptPush(Object.freeze({ deliveryId: delivery.toLowerCase(), installationId,
      repositoryId, ref: payload.ref, previousCommit: payload.before, commit: payload.deleted ? null : payload.after })));
  };
}
