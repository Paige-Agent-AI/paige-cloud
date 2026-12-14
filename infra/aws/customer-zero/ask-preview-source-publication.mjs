import { createHash } from "node:crypto";

const source = Object.freeze({
  organization: "e5e8967a-215f-4716-8daa-3b6346e08c0d",
  project: "ask-paige",
  application: "ask-paige",
  environment: "preview",
  repositoryId: "1491701857",
  repository: "paige-agent-ai/ask-paige-preview-private",
  ref: "refs/heads/ask-preview-reviewed",
  commit: "306728536cb8c53a321f43b7172e8042846c7453",
  lockfileSha256: "df4e1bce95cddbce6bce68669a04562ac988a6818115192b4ca8c0b57e5cb105",
});
const bucket = "paige-cloud-customer-zero-artifacts-artifacts-ncciq1oiqdup";
// This pinned Gitlink has no corresponding .gitmodules entry or build input.
// Verify it in the Git tree without fetching another repository's bytes.
const excludedGitlink = Object.freeze({ path: "worktrees/1f-pige-improvement",
  sha: "6afe8fa12601e969b7e0001dc6c299b1aec428fc" });
const key = `managed-builds/ask-paige/preview/source/${source.commit}.zip`;
const location = Object.freeze({ Bucket: bucket, Key: key, ExpectedBucketOwner: "915087794461" });
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha256 = /^[a-f0-9]{64}$/;
const gitId = /^[a-f0-9]{40}$/;
const numId = /^[1-9][0-9]{0,19}$/;
const versionId = /^(?!null$)[A-Za-z0-9][A-Za-z0-9_./+=:@-]{0,1023}$/;
const matches = (pattern, v) => typeof v === "string" && pattern.test(v);
const unavailable = Object.freeze({ status: "unavailable" });

// The original Work port claims the source slot and revalidates its exact
// operation and build authority before egress. GitHub access comes from the
// existing first-party App. Neither browser nor provider credentials cross
// either boundary.
export function createAskPreviewSourcePublisher({
  claimPublication, canPublish, recordPublication, readApprovedSource, readCurrentRepository, proveAbsentSource,
  s3, HeadObjectCommand, PutObjectCommand, clock = Date.now,
}) {
  if (![claimPublication, canPublish, recordPublication, readApprovedSource, s3?.send,
    HeadObjectCommand, PutObjectCommand, clock]
      .every(port => typeof port === "function")) throw new TypeError("Protected source publication ports required");

  async function checkedSend(command, signal) {
    const response = await s3.send(command, { abortSignal: signal });
    if (response?.$metadata?.attempts !== 1) throw new Error("The exact S3 attempt was not verified");
    return response;
  }

  async function currentObject(signal) {
    try {
      return await checkedSend(new HeadObjectCommand({ ...location, ChecksumMode: "ENABLED" }), signal);
    } catch (error) {
      if (error?.$metadata?.httpStatusCode === 404 && error.$metadata.attempts === 1) return null;
      if (error?.$metadata?.httpStatusCode === 403 && error.$metadata.attempts === 1 &&
          typeof proveAbsentSource === "function" && await proveAbsentSource(location, signal) === true) return null;
      throw error;
    }
  }

  return async function publish(selector, signal) {
    const { workId, operationId, workVersion, attempt } = selector ?? {};
    if (!matches(uuid, workId) || !matches(uuid, operationId) || !matches(numId, workVersion) ||
        !Number.isSafeInteger(attempt) || attempt < 1 || !signal || signal.aborted) return unavailable;
    // The source receipt is an input to launch marking, so use the
    // current pre-mark Work version here.
    const work = Object.freeze({ workId, operationId, workVersion, attempt });
    try {
      const claimed = await claimPublication(work, signal);
      if (claimed?.status !== "claimed" || !matches(uuid, claimed.artifactOperationId) ||
          !matches(uuid, claimed.bindingId) || !matches(numId, claimed.installationId) ||
          !Object.entries(work).every(([k, v]) => claimed.work?.[k] === v) ||
          !Object.entries(source).every(([k, v]) => claimed.source?.[k] === v)) return unavailable;
      const { artifactOperationId, installationId, bindingId } = claimed;
      const retainedPublicationId = claimed.retainedPublicationId;
      if (retainedPublicationId != null && (!matches(uuid, retainedPublicationId) ||
          !claimed.retainedArchive || typeof readCurrentRepository !== "function")) return unavailable;
      const deadline = typeof claimed.publishNotAfter === "string" ? Date.parse(claimed.publishNotAfter) : NaN;
      const allowed = () => !signal.aborted && Number.isFinite(deadline) && clock() < deadline;
      if (!allowed()) return unavailable;

      // Launch can reuse the original verified bytes after provisioning the
      // project. Keep current GitHub eligibility and read the same S3 version.
      if (claimed.retainedArchive && typeof readCurrentRepository === "function") {
        const pinned = claimed.retainedArchive;
        if (pinned.bucket !== bucket || pinned.key !== key || !matches(versionId, pinned.versionId) ||
            !matches(sha256, pinned.sha256) || !Number.isSafeInteger(pinned.bytes) || pinned.bytes < 1 ||
            pinned.bytes > 65 * 1024 * 1024) return unavailable;
        const eligibility = await readCurrentRepository({ installationId, repositoryId: source.repositoryId,
          repository: source.repository, ref: source.ref }, signal);
        if (!allowed() || eligibility?.status !== "authorized" || eligibility.installationId !== installationId ||
            eligibility.repositoryId !== source.repositoryId || eligibility.repository?.toLowerCase() !== source.repository ||
            eligibility.ref !== source.ref || eligibility.commit !== source.commit ||
            !(Date.parse(eligibility.providerValidUntil) > clock())) return unavailable;
        const retained = await currentObject(signal);
        if (!allowed() || Date.parse(eligibility.providerValidUntil) <= clock() ||
            retained?.VersionId !== pinned.versionId ||
            retained.ChecksumSHA256 !== Buffer.from(pinned.sha256, "hex").toString("base64") ||
            retained.ContentLength !== pinned.bytes || retained.ContentType !== "application/zip" ||
            retained.ServerSideEncryption !== "AES256" ||
            retained.Metadata?.["paige-archive-operation"] !== (retainedPublicationId ?? artifactOperationId) ||
            retained.Metadata?.["paige-source-commit"] !== source.commit ||
            !matches(gitId, retained.Metadata?.["paige-git-tree"])) return unavailable;
        const publication = Object.freeze({
          ...source, artifactOperationId, sourceArchive: Object.freeze({ ...pinned }),
        });
        if (retainedPublicationId != null && (await recordPublication(Object.freeze({ work, publication, bindingId }), signal) !== true ||
            !allowed() || Date.parse(eligibility.providerValidUntil) <= clock())) return unavailable;
        return Object.freeze({ status: "published", publication });
      }

      const access = await readApprovedSource({ installationId, repositoryId: source.repositoryId,
        repository: source.repository, ref: source.ref }, Object.freeze({ ...source, excludedGitlink }), signal);
      const archive = access?.archive;
      if (!allowed() || access?.status !== "authorized" || access.installationId !== installationId ||
          access.repositoryId !== source.repositoryId || access.repository?.toLowerCase() !== source.repository ||
          access.ref !== source.ref || access.commit !== source.commit ||
          !Buffer.isBuffer(archive?.bytes) || archive.bytes.length !== archive.bytesLength ||
          archive.bytes.length < 1 || archive.bytes.length > 65 * 1024 * 1024 ||
          archive.lockfileSha256 !== source.lockfileSha256 ||
          !matches(sha256, archive.sha256) || !matches(gitId, archive.gitTree)) return unavailable;

      const payload = Buffer.from(archive.bytes);
      const archiveSha = createHash("sha256").update(payload).digest("hex");
      if (archiveSha !== archive.sha256) return unavailable;
      const checksum = Buffer.from(archiveSha, "hex").toString("base64");
      const metadata = { "paige-archive-operation": artifactOperationId, "paige-source-commit": source.commit,
        "paige-git-tree": archive.gitTree };
      const verified = response => response && matches(versionId, response.VersionId) &&
        response.ChecksumSHA256 === checksum && response.ContentLength === archive.bytesLength &&
        response.ContentType === "application/zip" && response.ServerSideEncryption === "AES256" &&
        Object.keys(metadata).every(name => response.Metadata?.[name] === metadata[name]);
      let head = await currentObject(signal);
      if (head === null) {
        const authority = Object.freeze({ work, artifactOperationId, bindingId, source });
        if (!allowed() || await canPublish(authority, signal) !== true || !allowed()) return unavailable;
        const write = await checkedSend(new PutObjectCommand({ ...location, Body: payload,
          ContentType: "application/zip", IfNoneMatch: "*", ServerSideEncryption: "AES256",
          ChecksumSHA256: checksum, Metadata: metadata }), signal);
        if (!matches(versionId, write.VersionId)) return unavailable;
        head = await currentObject(signal);
        if (head?.VersionId !== write.VersionId) return unavailable;
      }
      if (!allowed() || !verified(head)) return unavailable;
      const publication = Object.freeze({ ...source, artifactOperationId,
        sourceArchive: Object.freeze({ bucket, key, versionId: head.VersionId, sha256: archive.sha256, bytes: archive.bytesLength }) });
      if (await recordPublication(Object.freeze({ work, publication, bindingId }), signal) !== true) return unavailable;
      return Object.freeze({ status: "published", publication });
    } catch {
      return unavailable;
    }
  };
}
