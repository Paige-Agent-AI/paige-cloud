import { isGitHubDeploymentBranch } from "../../../owner-view/aws-accounts/github-deployment-events.mjs";

const api = "https://api.github.com";
const issuer = "https://token.actions.githubusercontent.com";
const bundleHost = /^[a-z0-9][a-z0-9.-]*\.blob\.core\.windows\.net$/;
const maxBundleBytes = 2 * 1024 * 1024;
const githubId = /^[1-9][0-9]{0,15}$/;
const commitId = /^[a-f0-9]{40}$/;
const sha256 = /^[a-f0-9]{64}$/;
const repositoryName = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function readUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.port ? url : null;
  } catch {
    return null;
  }
}

// Verifies GitHub's signed artifact attestation with the published Sigstore
// trust root. The caller supplies the exact workflow run; nothing from the
// bundle is trusted before the certificate identity and transparency log
// entries are verified.
export function createGitHubAttestationVerifier({ verifyBundle, uncompress, fetcher = fetch, clock = Date.now }) {
  if ([verifyBundle, uncompress, fetcher].some(port => typeof port !== "function")) {
    throw new TypeError("Sigstore verification, bundle decoding and HTTPS transport required");
  }
  return async function verifyAttestation({ repository, repositoryId, source, artifact, workflowPath, signal }) {
    if (!signal || signal.aborted || !repositoryName.test(repository ?? "") || !githubId.test(repositoryId ?? "") ||
        !githubId.test(source?.runId ?? "") || !githubId.test(source?.runAttempt ?? "") ||
        !commitSource(source) || !sha256.test(artifact?.sha256 ?? "")) return null;
    const listingUrl = `${api}/repos/${repository.split("/").map(encodeURIComponent).join("/")}` +
      `/attestations/sha256:${artifact.sha256}`;
    const listing = await readJson(fetcher, listingUrl, signal);
    const entries = listing?.attestations;
    if (!Array.isArray(entries) || entries.length !== 1 || entries[0]?.repository_id !== Number(repositoryId)) return null;
    const bundleUrl = readUrl(entries[0].bundle_url);
    if (!bundleUrl || !bundleHost.test(bundleUrl.hostname) || !bundleUrl.pathname.startsWith("/attestations/")) return null;

    const raw = await readBytes(fetcher, bundleUrl.href, signal);
    if (!raw || raw.byteLength > maxBundleBytes) return null;
    let bundle;
    try {
      bundle = JSON.parse(Buffer.from(uncompress(raw)).toString("utf8"));
    } catch {
      return null;
    }
    const envelope = bundle?.dsseEnvelope;
    if (bundle?.mediaType !== "application/vnd.dev.sigstore.bundle.v0.3+json" ||
        typeof envelope?.payload !== "string" || envelope.payloadType !== "application/vnd.in-toto+json" ||
        !Array.isArray(envelope.signatures) || envelope.signatures.length !== 1) return null;
    let statement;
    try {
      statement = JSON.parse(Buffer.from(envelope.payload, "base64").toString("utf8"));
    } catch {
      return null;
    }
    const workflow = statement?.predicate?.buildDefinition?.externalParameters?.workflow;
    const github = statement?.predicate?.buildDefinition?.internalParameters?.github;
    const dependency = statement?.predicate?.buildDefinition?.resolvedDependencies;
    const runDetails = statement?.predicate?.runDetails;
    if (statement?._type !== "https://in-toto.io/Statement/v1" ||
        !Array.isArray(statement.subject) || statement.subject.length !== 1 ||
        statement.subject[0]?.digest?.sha256 !== artifact.sha256 ||
        statement.predicateType !== "https://slsa.dev/provenance/v1" ||
        typeof workflow?.repository !== "string" || !workflow.repository.startsWith("https://github.com/") ||
        workflow.repository.slice("https://github.com/".length).toLowerCase() !== repository.toLowerCase() ||
        workflow.ref !== source.ref || workflow.path !== workflowPath ||
        github?.repository_id !== repositoryId || github.event_name !== "push" ||
        !Array.isArray(dependency) || dependency.length !== 1 ||
        dependency[0]?.digest?.gitCommit !== source.commit ||
        runDetails?.metadata?.invocationId !==
          `https://github.com/${workflow.repository.slice("https://github.com/".length)}/actions/runs/${source.runId}/attempts/${source.runAttempt}`) {
      return null;
    }

    const builder = `https://github.com/${workflow.repository.slice("https://github.com/".length)}` +
      `/.github/workflows/${workflowPath.split("/").pop()}@${source.ref}`;
    let signer;
    try {
      signer = await verifyBundle(bundle, { certificateIssuer: issuer,
        certificateIdentityURI: `^${escapeRegExp(builder)}$` });
    } catch {
      return null;
    }
    if (!signer || signal.aborted) return null;
    return Object.freeze({ status: "verified", workflowPath });
  };
}

function commitSource(source) {
  return typeof source?.commit === "string" && commitId.test(source.commit) && source.commit !== "0".repeat(40) &&
    isGitHubDeploymentBranch(source.ref) &&
    typeof source.workflowId === "string" && githubId.test(source.workflowId) &&
    typeof source.repositoryId === "string" && githubId.test(source.repositoryId);
}

async function readJson(fetcher, url, signal) {
  const response = await fetcher(url, { signal, redirect: "error",
    headers: { accept: "application/vnd.github+json", "x-github-api-version": "2026-03-10" } });
  if (response?.status !== 200) return null;
  return response.json();
}

async function readBytes(fetcher, url, signal) {
  const response = await fetcher(url, { signal, redirect: "error" });
  if (response?.status !== 200) return null;
  const length = Number(response.headers.get("content-length"));
  if (!Number.isSafeInteger(length) || length < 1 || length > maxBundleBytes) return null;
  const bytes = new Uint8Array(await response.arrayBuffer());
  return bytes.byteLength === length ? bytes : null;
}
