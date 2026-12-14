import { createHash, createPrivateKey, sign } from "node:crypto";
import { isGitHubDeploymentBranch, readCompletedGitHubPushWorkflow } from "./github-deployment-events.mjs";
import { readGitHubBuildSourceArchive } from "./github-build-source-archive.mjs";
import { websiteArtifactList } from "./github-website-artifact-selection.mjs";

const api = "https://api.github.com";
const providerId = /^[1-9][0-9]{0,19}$/;
const repositoryName = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_.-]{1,100}$/;
const clientIdentifier = /^[A-Za-z0-9_.-]{8,100}$/;
const commitId = /^[a-f0-9]{40}$/;
const installationToken = /^ghs_[A-Za-z0-9_.-]{12,4096}$/;
const providerRequestTimeoutMs = 4_000;
const buildSourceTimeoutMs = 45_000;
const maxTokenLifetimeMs = 61 * 60 * 1000;
const recoveryWindowMs = 3 * 24 * 60 * 60 * 1000;
const throttleDelayMs = 60_000;
const deliveryId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const recoverableEvents = new Set(["push", "installation", "installation_repositories"]);
const evidencePermissions = Object.freeze({ actions: "read", contents: "read", metadata: "read", pull_requests: "read" });
const headReviewPermissions = Object.freeze({ contents: "read", metadata: "read", pull_requests: "read" });
const artifactLookupPermissions = Object.freeze({ actions: "read", metadata: "read" });
const mergeLookupPermissions = Object.freeze({ metadata: "read", pull_requests: "read" });
const workflowFile = /^\.github\/workflows\/[a-z0-9][a-z0-9_.-]{0,119}\.ya?ml$/i;
const artifactDigest = /^sha256:[a-f0-9]{64}$/;
const releaseArchiveHosts = /^(?:[a-z0-9]+\.blob\.core\.windows\.net|[a-z0-9-]+\.actions\.githubusercontent\.com)$/;
const maxReleaseArchiveBytes = 64 * 1024 * 1024;

const unavailable = Object.freeze({ status: "unavailable" });
const ineligible = Object.freeze({ status: "ineligible" });

function matches(pattern, value) {
  return typeof value === "string" && pattern.test(value);
}

function exactNumber(value) {
  return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
}

function readOnlyContents(permissions) {
  return permissions?.contents === "read" && permissions.metadata === "read" &&
    Object.keys(permissions).every(name => name === "contents" || name === "metadata");
}

function readOnlyEvidence(permissions, expected = evidencePermissions) {
  return permissions && Object.keys(permissions).length === Object.keys(expected).length &&
    Object.entries(expected).every(([name, permission]) => permissions[name] === permission);
}

function jwtSigner(clientId, privateKey) {
  const key = createPrivateKey(privateKey);
  if (key.asymmetricKeyType !== "rsa" || key.asymmetricKeyDetails.modulusLength < 2048) {
    throw new Error("GitHub App requires an RSA signing key of at least 2048 bits");
  }
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encode({ alg: "RS256", typ: "JWT" });
  return now => {
    const second = Math.floor(now / 1000);
    const value = header + "." + encode({ iat: second - 60, exp: second + 480, iss: clientId });
    return value + "." + sign("RSA-SHA256", Buffer.from(value), key).toString("base64url");
  };
}

function sendGitHub(fetcher, path, bearer, signal, method = "GET", body) {
  const headers = { accept: "application/vnd.github+json", authorization: "Bearer " + bearer,
    "x-github-api-version": "2026-03-10" };
  return fetcher(api + path, { method, headers, signal, redirect: "error", ...(body && {
    headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body),
  }) });
}

async function readBoundedBody(response, limit) {
  if (response.status !== 200 || !response.body) return null;
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        return null;
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, size);
  } finally {
    reader.releaseLock();
  }
}

function retryAfterThrottle(record, deliveredAt) {
  const headers = record.response?.headers;
  const raw = typeof headers === "object" && headers !== null
    ? Object.entries(headers).find(([name]) => name.toLowerCase() === "retry-after")?.[1] : null;
  if (matches(/^\d+$/, raw)) {
    const duration = record.duration;
    if (!Number.isFinite(duration) || duration < 0 || duration >= recoveryWindowMs / 1000) return null;
    // GitHub reports send time at second precision. Use an upper bound for
    // response completion before applying a relative HTTP Retry-After.
    const responseBy = deliveredAt + Math.ceil(duration * 1000) + 1000;
    return responseBy + Math.max(throttleDelayMs, Number(raw) * 1000);
  }
  const candidate = typeof raw === "string" ? Date.parse(raw) : NaN;
  return Math.max(deliveredAt + throttleDelayMs, Number.isFinite(candidate) ? candidate : deliveredAt);
}

// Intended for the protected provider host. The caller must derive scope and
// the repository tuple from a current native binding before asking GitHub.
export function createGitHubAppRepositoryAuthorization({ appId, clientId, privateKey, unifiedReleaseApp = false, fetcher = fetch, clock = Date.now }) {
  if (!matches(providerId, appId) || !matches(clientIdentifier, clientId)) throw new Error("Invalid GitHub App identity");
  const makeJwt = jwtSigner(clientId, privateKey);

  async function read(path, bearer, signal, body) {
    const response = await sendGitHub(fetcher, path, bearer, signal, body ? "POST" : "GET", body);
    return response.status === (body ? 201 : 200) ? await response.json() : null;
  }

  async function readCurrentInstallationRepository(binding, signal, approvedSource) {
    const { installationId, repositoryId, repository, ref } = binding ?? {};
    if (!matches(providerId, installationId) || !matches(providerId, repositoryId) ||
        exactNumber(Number(repositoryId)) !== repositoryId || !matches(repositoryName, repository) ||
        repository.endsWith("/.") || repository.endsWith("/..") || signal?.aborted ||
        (approvedSource && (ref === undefined || !matches(commitId, approvedSource.commit))) ||
        (ref !== undefined && (!isGitHubDeploymentBranch(ref) ||
          !/^refs\/heads\/[A-Za-z0-9][A-Za-z0-9_/-]{0,119}$/.test(ref) || /\/-/.test(ref)))) return unavailable;

    try {
      const startedAt = clock();
      const requestSignal = signal && ref === undefined ? signal : AbortSignal.any(
        [AbortSignal.timeout(providerRequestTimeoutMs), ...(signal ? [signal] : [])]);
      const grant = makeJwt(startedAt);
      const path = repository.split("/").map(encodeURIComponent).join("/");
      const installation = await read(`/repos/${path}/installation`, grant, requestSignal);
      if (exactNumber(installation?.app_id) !== appId || exactNumber(installation.id) !== installationId) return unavailable;
      if (typeof installation.suspended_at === "string" && Number.isFinite(Date.parse(installation.suspended_at))) return ineligible;
      if (!unifiedReleaseApp && installation.repository_selection === "all") return ineligible;
      const allowedSelections = unifiedReleaseApp ? ["selected", "all"] : ["selected"];
      const validPermissions = unifiedReleaseApp ? readOnlyEvidence : readOnlyContents;
      if (installation.suspended_at !== null || !allowedSelections.includes(installation.repository_selection) ||
          !validPermissions(installation.permissions)) return unavailable;
      const access = await read(`/app/installations/${installationId}/access_tokens`, grant, requestSignal,
        { repository_ids: [Number(repositoryId)], permissions: { contents: "read", metadata: "read" } });
      const expiresAt = Date.parse(access?.expires_at);
      const now = clock();
      // The credential can live longer than this exact branch observation.
      const validUntil = ref === undefined ? expiresAt : Math.min(expiresAt, startedAt + providerRequestTimeoutMs);
      if (!matches(installationToken, access?.token) || !Number.isFinite(expiresAt) || expiresAt <= now ||
          validUntil <= now || expiresAt > now + maxTokenLifetimeMs || !readOnlyContents(access.permissions)) return unavailable;
      const selected = await read("/installation/repositories?per_page=2", access.token, requestSignal);
      const entry = selected?.repositories?.[0];
      if (selected?.total_count !== 1 || !Array.isArray(selected.repositories) || selected.repositories.length !== 1 ||
          exactNumber(entry?.id) !== repositoryId || typeof entry.full_name !== "string" ||
          entry.full_name.toLowerCase() !== repository.toLowerCase()) return unavailable;
      if (entry.archived === true || entry.disabled === true) return ineligible;
      if (entry.archived !== false || entry.disabled !== false || requestSignal.aborted || validUntil <= clock()) return unavailable;
      const verified = { status: "authorized", installationId, repositoryId, repository: entry.full_name };
      if (ref === undefined) return Object.freeze(verified);

      const qualifiedRef = ref.slice("refs/".length).split("/").map(encodeURIComponent).join("/");
      const lookup = await read(`/repos/${path}/git/ref/${qualifiedRef}`, access.token, requestSignal);
      const observedAt = clock();
      if (lookup?.ref !== ref || lookup.object?.type !== "commit" || !matches(commitId, lookup.object.sha) ||
          lookup.object.sha === "0".repeat(40) || requestSignal.aborted || observedAt < startedAt ||
          observedAt >= validUntil) return unavailable;
      if (approvedSource) {
        if (lookup.object.sha !== approvedSource.commit) return ineligible;
        const remaining = Math.min(buildSourceTimeoutMs, expiresAt - clock());
        if (remaining <= 0 || signal?.aborted) return unavailable;
        const sourceSignal = AbortSignal.any([AbortSignal.timeout(remaining), ...(signal ? [signal] : [])]);
        const readJson = async (endpoint, activeSignal) => {
          const response = await sendGitHub(fetcher, `/repos/${path}${endpoint}`, access.token, activeSignal);
          const bytes = await readBoundedBody(response, 1024 * 1024);
          return bytes && JSON.parse(bytes.toString("utf8"));
        };
        const readBlob = async (endpoint, size, activeSignal) => {
          const response = await fetcher(api + `/repos/${path}${endpoint}`, {
            method: "GET", signal: activeSignal, redirect: "error", headers: {
              accept: "application/vnd.github.raw+json", authorization: "Bearer " + access.token,
              "x-github-api-version": "2026-03-10",
            },
          });
          return await readBoundedBody(response, size);
        };
        const archive = await readGitHubBuildSourceArchive({ approvedCommit: approvedSource.commit,
          lockfileSha256: approvedSource.lockfileSha256, excludedGitlink: approvedSource.excludedGitlink,
          readJson, readBlob, signal: sourceSignal });
        if (!archive || sourceSignal.aborted || clock() >= expiresAt) return unavailable;
        return Object.freeze({ ...verified, ref, commit: approvedSource.commit, archive });
      }
      return Object.freeze({ ...verified, ref, commit: lookup.object.sha, providerValidUntil: new Date(validUntil).toISOString() });
    } catch {
      return unavailable;
    }
  }

  return Object.assign(
    (binding, signal) => readCurrentInstallationRepository(binding, signal),
    { readApprovedSource: (binding, source, signal) => source
      ? readCurrentInstallationRepository(binding, signal, Object.freeze({
          commit: source.commit, lockfileSha256: source.lockfileSha256,
          excludedGitlink: source.excludedGitlink && Object.freeze({
            path: source.excludedGitlink.path, sha: source.excludedGitlink.sha,
          }),
        }))
      : Promise.resolve(unavailable) },
  );
}

// Opens a scoped read token from the protected production decision. A single
// customer installation can supply both source and release evidence reads.
export function createGitHubAppProductionEvidenceReader({ appId, sourceAppId, clientId, privateKey,
  fetcher = fetch, clock = Date.now }) {
  if (!matches(providerId, appId) || !matches(providerId, sourceAppId) ||
      !matches(clientIdentifier, clientId)) throw new Error("Exact GitHub production evidence App required");
  const unifiedApp = sourceAppId === appId;
  const makeJwt = jwtSigner(clientId, privateKey);
  return async function openEvidenceReader(policy, signal) {
    const { evidenceInstallationId, installationId, repositoryId, repository, pullNumber, runId, workflowPath, commit,
      runAttempt, artifacts } = policy ?? {};
    const phase = policy?.phase;
    const preMerge = phase === "head_review";
    const artifactLookup = phase === "website_artifact_lookup";
    const mergeLookup = phase === "website_merge_lookup";
    const lookup = artifactLookup || mergeLookup;
    const listing = artifactLookup ? websiteArtifactList(policy) : null;
    const selectedCommit = preMerge ? policy.reviewedHead : commit;
    if (!signal || signal.aborted || ![undefined, "head_review", "website_artifact_lookup", "website_merge_lookup"].includes(phase) ||
        ![installationId, evidenceInstallationId, repositoryId, ...(lookup ? [] : [pullNumber])]
        .every(id => matches(providerId, id) && exactNumber(Number(id)) === id) ||
        ![undefined, "unified"].includes(policy.connectionMode) || unifiedApp !== (policy.connectionMode === "unified") ||
        unifiedApp !== (evidenceInstallationId === installationId) ||
        !matches(repositoryName, repository) || /\/(?:\.|\.\.)$/.test(repository) ||
        !matches(commitId, selectedCommit) || selectedCommit === "0".repeat(40)) return null;
    if (((preMerge || lookup) && artifacts !== undefined) || (preMerge && runId !== undefined)) return null;
    if (artifactLookup && (!listing || exactNumber(Number(runId)) !== runId ||
        exactNumber(Number(runAttempt)) !== runAttempt || !matches(deliveryId, policy.operationId))) return null;
    if (phase === undefined && (!matches(providerId, runId) || exactNumber(Number(runId)) !== runId ||
        !matches(workflowFile, workflowPath))) return null;
    const approvedArtifacts = new Map();
    const reviewExpiresAt = phase !== undefined || artifacts !== undefined ? Date.parse(policy.validUntil) : Infinity;
    if (phase !== undefined && (policy.status !== "current" || policy.scope?.environment !== "production" ||
        !Number.isFinite(reviewExpiresAt) || reviewExpiresAt <= clock())) return null;
    if (artifacts !== undefined) {
      if (policy.status !== "current" || policy.scope?.environment !== "production" ||
          !matches(deliveryId, policy.operationId) || exactNumber(Number(runAttempt)) !== runAttempt ||
          !Number.isFinite(reviewExpiresAt) || reviewExpiresAt <= clock() || !artifacts?.site ||
          Object.keys(artifacts).some(kind => kind !== "site" && kind !== "app")) return null;
      for (const artifact of Object.values(artifacts)) {
        if (!artifact || Object.keys(artifact).length !== 2 || !matches(providerId, artifact.id) ||
            exactNumber(Number(artifact.id)) !== artifact.id || !matches(artifactDigest, artifact.digest) ||
            approvedArtifacts.has(artifact.id)) return null;
        approvedArtifacts.set(artifact.id, artifact.digest);
      }
    }
    const path = "/repos/" + repository.split("/").map(encodeURIComponent).join("/");
    const jwt = makeJwt(clock());
    const installed = await sendGitHub(fetcher, path + "/installation", jwt, signal);
    const installation = installed.status === 200 ? await installed.json() : null;
    if (exactNumber(installation?.app_id) !== appId || exactNumber(installation?.id) !== evidenceInstallationId ||
        installation.suspended_at !== null || !["selected", "all"].includes(installation.repository_selection) ||
        !readOnlyEvidence(installation.permissions) || signal.aborted || reviewExpiresAt <= clock()) return null;
    // The organization chooses the App grant. Each Work still gets a verified
    // single-repository token for its enrolled source, even on an all-repo grant.
    const permissions = artifactLookup ? artifactLookupPermissions : mergeLookup ? mergeLookupPermissions
      : preMerge ? headReviewPermissions : evidencePermissions;
    const issued = await sendGitHub(fetcher, "/app/installations/" + evidenceInstallationId + "/access_tokens", jwt, signal,
      "POST", { repository_ids: [Number(repositoryId)], permissions });
    const access = issued.status === 201 ? await issued.json() : null;
    const expiresAt = Date.parse(access?.expires_at);
    const now = clock();
    if (!matches(installationToken, access?.token) || !readOnlyEvidence(access.permissions, permissions) || !Number.isFinite(expiresAt) ||
        expiresAt <= now || expiresAt > now + maxTokenLifetimeMs || reviewExpiresAt <= now || signal.aborted) return null;
    const selected = await sendGitHub(fetcher, "/installation/repositories?per_page=2", access.token, signal);
    const repositories = selected.status === 200 ? await selected.json() : null;
    const entry = repositories?.repositories?.[0];
    const cutoff = Math.min(expiresAt, reviewExpiresAt);
    if (repositories?.total_count !== 1 || !Array.isArray(repositories.repositories) || repositories.repositories.length !== 1 ||
        exactNumber(entry?.id) !== repositoryId || typeof entry.full_name !== "string" ||
        entry.full_name.toLowerCase() !== repository.toLowerCase() ||
        entry.archived !== false || entry.disabled !== false || signal.aborted || cutoff <= clock()) return null;

    const pull = path + "/pulls/" + pullNumber;
    const allowed = new Set();
    if (artifactLookup) {
      allowed.add(path + listing.path);
    } else if (mergeLookup) {
      allowed.add(`${path}/commits/${commit}/pulls?per_page=30`);
    } else if (preMerge) {
      allowed.add(pull);
      allowed.add(path + "/git/commits/" + selectedCommit);
    } else {
      allowed.add(pull);
      allowed.add(path + "/actions/runs/" + runId);
      allowed.add(path + "/contents/" + workflowPath.split("/").map(encodeURIComponent).join("/") + "?ref=" + commit);
      if (policy.reviewMode === "agent") allowed.add(path + "/git/commits/" + commit);
      for (let page = 1; page <= 5; page++) allowed.add(pull + "/reviews?per_page=100&page=" + page);
    }
    if (approvedArtifacts.size) {
      allowed.add(path + "/actions/runs/" + runId + "/attempts/" + runAttempt);
      for (const id of approvedArtifacts.keys()) allowed.add(path + "/actions/artifacts/" + id);
    }
    const requestEvidence = async function requestEvidence(url) {
      const endpoint = typeof url === "string" && url.startsWith(api) ? url.slice(api.length) : null;
      if (!allowed.has(endpoint) || signal.aborted || cutoff <= clock()) throw new Error("GitHub evidence read unavailable");
      const response = await sendGitHub(fetcher, endpoint, access.token, signal);
      if (signal.aborted || cutoff <= clock()) throw new Error("GitHub evidence read unavailable");
      if (response.status !== 200) return response;
      const bytes = await readBoundedBody(response, 1024 * 1024);
      if (!bytes || signal.aborted || cutoff <= clock()) throw new Error("GitHub evidence read unavailable");
      const link = response.headers.get("link");
      return new Response(bytes, { status: 200, headers: link ? { link } : undefined });
    };
    if (approvedArtifacts.size) {
      requestEvidence.readArtifact = async (id, bytes) => {
        const expectedDigest = approvedArtifacts.get(id);
        if (!expectedDigest || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > maxReleaseArchiveBytes ||
            signal.aborted || cutoff <= clock()) return null;
        const archive = await fetcher(api + path + "/actions/artifacts/" + id + "/zip", {
          signal, redirect: "manual", headers: { accept: "application/vnd.github+json",
            authorization: "Bearer " + access.token, "x-github-api-version": "2026-03-10" },
        });
        if (archive.status !== 302 || signal.aborted || cutoff <= clock()) return null;
        const location = URL.parse(archive.headers.get("location") ?? "");
        if (!location || location.protocol !== "https:" || location.port || location.username || location.password ||
            location.hash || !releaseArchiveHosts.test(location.hostname)) return null;
        // The temporary storage URL authorizes this download. The GitHub App
        // token stays on api.github.com and is never forwarded to storage.
        const response = await fetcher(location.href, { signal, redirect: "error" });
        const content = await readBoundedBody(response, bytes);
        if (signal.aborted || cutoff <= clock() || content?.length !== bytes ||
            "sha256:" + createHash("sha256").update(content).digest("hex") !== expectedDigest) return null;
        return content;
      };
    }
    return requestEvidence;
  };
}

// Resolve the single installation of the enrolled App for one repository. The
// caller still mints a repository-scoped token; this only supplies the numeric
// installation identity that the protected reader verifies against GitHub.
export function createGitHubAppInstallationLookup({ appId, clientId, privateKey, fetcher = fetch, clock = Date.now }) {
  if (!matches(providerId, appId) || !matches(clientIdentifier, clientId)) {
    throw new Error("Exact GitHub App required");
  }
  const makeJwt = jwtSigner(clientId, privateKey);
  return async function lookup(repository, signal) {
    if (!signal || signal.aborted || !matches(repositoryName, repository) || /\/(?:\.|\.\.)$/.test(repository)) return null;
    try {
      const path = "/repos/" + repository.split("/").map(encodeURIComponent).join("/");
      const response = await sendGitHub(fetcher, path + "/installation", makeJwt(clock()), signal);
      const installation = response.status === 200 ? await response.json() : null;
      if (exactNumber(installation?.app_id) !== appId || !exactNumber(installation?.id) ||
          installation.suspended_at !== null || signal.aborted) return null;
      return String(installation.id);
    } catch {
      return null;
    }
  };
}

// The existing durable recovery service supplies a provider delivery reference,
// claims its GUID after checking current authority, and settles the outcome.
// A provider 202 means a delivery was requested. Only the original webhook/Work
// path can confirm that the redelivery was received and durably handled.
export function createGitHubAppDeliveryRecovery({ clientId, privateKey, webhookUrl, claim, claimIsCurrent, settle,
  allowProductionWorkflowRuns = false, fetcher = fetch, clock = Date.now }) {
  const destination = new URL(webhookUrl);
  if (!matches(clientIdentifier, clientId) || destination.protocol !== "https:" || destination.username || destination.password ||
      destination.search || destination.hash || destination.pathname !== "/api/cloud/v1/delivery/github/webhook" ||
      [claim, claimIsCurrent, settle].some(port => typeof port !== "function")) throw new Error("Protected GitHub recovery configuration is required");
  const makeJwt = jwtSigner(clientId, privateKey);

  return async function recover(input, signal = AbortSignal.timeout(4_000)) {
    const workflow = input?.type === "workflow_run";
    if (!matches(providerId, input?.providerDeliveryId) || !matches(deliveryId, input.deliveryId) ||
        !matches(providerId, input.installationId) ||
        !(recoverableEvents.has(input.type) || (workflow && allowProductionWorkflowRuns === true)) ||
        !(matches(providerId, input.repositoryId) || (input.repositoryId === null && !workflow && input.type !== "push")) ||
        signal.aborted) return unavailable;
    let sourceRun;
    if (workflow) {
      const { ref, commit, workflowId, runId, runAttempt } = input.sourceRun ?? {};
      if (!isGitHubDeploymentBranch(ref) || !matches(commitId, commit) || commit === "0".repeat(40) ||
          ![workflowId, runId, runAttempt].every(id => matches(providerId, id))) return unavailable;
      sourceRun = Object.freeze({ ref, commit, workflowId, runId, runAttempt });
    }
    const target = Object.freeze({ providerDeliveryId: input.providerDeliveryId, deliveryId: input.deliveryId.toLowerCase(),
      installationId: input.installationId, repositoryId: input.repositoryId, type: input.type, ...(workflow && { sourceRun }) });
    const path = "/app/hook/deliveries/" + target.providerDeliveryId;
    let record;
    try {
      const response = await sendGitHub(fetcher, path, makeJwt(clock()), signal);
      if (response.status !== 200) return unavailable;
      if (workflow) {
        const bytes = await readBoundedBody(response, 2_200_000);
        if (!bytes) return unavailable;
        record = JSON.parse(bytes.toString("utf8"));
      } else {
        record = await response.json();
      }
    } catch {
      return unavailable;
    }
    if (exactNumber(record?.id) !== target.providerDeliveryId || typeof record.guid !== "string" ||
        record.guid.toLowerCase() !== target.deliveryId || exactNumber(record.installation_id) !== target.installationId ||
        (record.repository_id === null ? null : exactNumber(record.repository_id) ?? undefined) !== target.repositoryId ||
        record.event !== target.type || record.url !== destination.href) return unavailable;
    if (workflow) {
      const observed = readCompletedGitHubPushWorkflow(record.request?.payload);
      if (record.action !== "completed" || observed.status !== 200 ||
          observed.run.installationId !== target.installationId || observed.run.repositoryId !== target.repositoryId ||
          Object.keys(sourceRun).some(key => observed.run[key] !== sourceRun[key])) return unavailable;
    }
    const deliveredAt = Date.parse(record.delivered_at);
    const age = clock() - deliveredAt;
    if (!Number.isFinite(age) || age < 0) return unavailable;
    if (age >= recoveryWindowMs || (record.status === "OK" && record.status_code >= 200 && record.status_code < 300)) return ineligible;
    const statusCode = record.status_code;
    if (!Number.isInteger(statusCode) || (statusCode !== 0 && statusCode !== 429 && (statusCode < 500 || statusCode > 599))) return unavailable;

    if (signal.aborted) return unavailable;
    const before = deliveredAt + recoveryWindowMs;
    const notBefore = statusCode === 429 ? retryAfterThrottle(record, deliveredAt) : deliveredAt;
    if (notBefore === null) return unavailable;
    if (notBefore >= before) return ineligible;
    if (clock() < notBefore) return { status: "deferred", retryAt: notBefore };
    const recovery = Object.freeze({ ...target, before, notBefore });
    const lease = await claim(recovery);
    const claimId = lease?.claimId;
    if (typeof claimId !== "string" || !claimId || lease.deliveryId !== target.deliveryId) return unavailable;
    let status = "not_sent";
    try {
      if (!signal.aborted && clock() < before && await claimIsCurrent(Object.freeze({ ...recovery, claimId })) === true) {
        const token = makeJwt(clock());
        const now = clock();
        if (!signal.aborted && now >= notBefore && now < before) {
          status = "outcome_unknown";
          const result = await sendGitHub(fetcher, path + "/attempts", token, signal, "POST");
          if (result.status === 202) status = "requested";
        }
      }
    } catch {
      // Keep the send ambiguous only when it entered the transport.
    }
    try {
      if (await settle({ claimId, deliveryId: target.deliveryId, status }) !== true) status = "outcome_unknown";
    } catch {
      status = "outcome_unknown";
    }
    return { status };
  };
}
