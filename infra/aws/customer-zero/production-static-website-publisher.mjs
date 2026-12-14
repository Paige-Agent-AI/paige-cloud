import { createHash } from "node:crypto";
import { isGitHubDeploymentBranch } from "../../../owner-view/aws-accounts/github-deployment-events.mjs";
import { validProductionCommit } from "../../../owner-view/aws-accounts/production-deployments.mjs";
import { createProductionStaticReleaseExecutor, prepareProductionStaticRelease } from "./production-static-release.mjs";

const digestPattern = /^[a-f0-9]{64}$/;
const idPattern = /^[1-9][0-9]{0,15}$/;
const workIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sourceKeys = ["repositoryId", "ref", "commit", "workflowId", "runId", "runAttempt"];
const scopeKeys = ["organization", "project", "application", "environment"];
const releaseKeys = ["operationId", "workId", "attempt", "fromRevision", "toRevision"];
const pathPattern = /^(?:[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\/)*[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/;
const accountsPath = /^(?:api|app|auth|account|sign-in|signup|sign-up|verify-email|recover|reset-password)(?:[/.-]|$)/i;
const objectVersion = /^[^\x00-\x1f\x7f]{1,1024}$/;
const mimeTypes = new Map(Object.entries({
  html: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8", json: "application/json; charset=utf-8", txt: "text/plain; charset=utf-8",
  xml: "application/xml; charset=utf-8", webmanifest: "application/manifest+json", svg: "image/svg+xml",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", avif: "image/avif",
  gif: "image/gif", ico: "image/x-icon", woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf",
}));

const equals = (left, right, keys) => Boolean(left && right && keys.every(key => left[key] === right[key]));
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const releaseBucket = origin => /^([a-z0-9][a-z0-9.-]{1,61}[a-z0-9])\.s3\.us-east-2\.amazonaws\.com$/.exec(origin)?.[1];

function matches(pattern, value) {
  return typeof value === "string" && pattern.exec(value)?.[0] === value;
}

function validObjectVersion(value) {
  return value !== "null" && matches(objectVersion, value);
}

export function inspectProductionWebsitePackage(selection, bundle, staticOnly) {
  if (!equals(bundle?.source, selection.source, sourceKeys) ||
      !equals(bundle?.artifact, selection.artifact, ["id", "sha256"]) || !Array.isArray(bundle?.files) ||
      bundle.files.length === 0 || bundle.files.length > selection.limits?.files ||
      !Number.isSafeInteger(selection.limits?.files) || selection.limits.files < 1 ||
      !Number.isSafeInteger(selection.limits.bytes) || selection.limits.bytes < 1) return null;

  const byPath = new Map();
  let size = 0;
  for (const file of bundle.files) {
    const { path, bytes } = file ?? {};
    const contentType = typeof path === "string" && mimeTypes.get(path.split(".").at(-1));
    const normalized = typeof path === "string" && path.toLowerCase();
    // Static projects can have an informational account.html. Managed
    // account routes and enrollment files are never supplied by this publisher.
    const publicAccountPage = path === "account.html" && staticOnly;
    if (!matches(pathPattern, path) || path.length > 512 || path.endsWith(".") || byPath.has(normalized) ||
        (accountsPath.test(path) && !publicAccountPage) || !contentType || !(bytes instanceof Uint8Array)) return null;
    size += bytes.byteLength;
    if (size > selection.limits.bytes) return null;
    const body = Buffer.from(bytes);
    byPath.set(normalized, { path, contentType, sha256: sha256(body), body });
  }
  if (byPath.get("index.html")?.path !== "index.html") return null;

  const files = [...byPath.values()].sort((a, b) => a.path < b.path ? -1 : Number(a.path > b.path));
  const inventory = files.map(({ path, sha256, body }) => ({ path, bytes: body.length, sha256 }));
  const revision = sha256(JSON.stringify(inventory));
  const objects = files.map(file => Object.freeze({ ...file, key: `releases/${revision}/${file.path}` }));
  return { revision, inventory, objects };
}

function planObjects(selection, bundle, staticOnly) {
  const inspected = inspectProductionWebsitePackage(selection, bundle, staticOnly);
  return inspected?.revision === selection.toRevision ? inspected.objects : null;
}

function sameRelease(record, selection) {
  return equals(record, selection, releaseKeys) && equals(record.scope, selection.scope, scopeKeys);
}

function hasStagedVersions(record, revision) {
  if (!Array.isArray(record?.inventory) || !record.inventory.length ||
      !Array.isArray(record.versions) || record.versions.length !== record.inventory.length) return false;
  const inventory = record.inventory.map(file => ({ path: file?.path, bytes: file?.bytes, sha256: file?.sha256 }));
  return sha256(JSON.stringify(inventory)) === revision && record.versions.every((entry, index) =>
    entry?.path === inventory[index].path && validObjectVersion(entry.versionId));
}

// Only current, protected checks for the staged production build can move the
// customer domain. An explicit GitHub promotion can resume auto-assignment.
function promotionFor(selection, gate) {
  if (gate?.status !== "current" || !sameRelease(gate, selection) ||
      !matches(workIdPattern, gate.policyRevision) || !["automatic", "manual"].includes(gate.mode) ||
      typeof gate.paused !== "boolean" || !Array.isArray(gate.requiredChecks) || !Array.isArray(gate.checks)) {
    return { status: "unavailable" };
  }
  const name = /^[^\x00-\x1f\x7f]{1,160}$/;
  const required = new Set(gate.requiredChecks);
  const observed = new Map(gate.checks.map(check => [check?.name, check?.status]));
  if (required.size !== gate.requiredChecks.length || [...required].some(check => !matches(name, check)) ||
      observed.size !== gate.checks.length || gate.checks.some(check => !required.has(check?.name) ||
        !["pending", "passed", "failed"].includes(check?.status))) return { status: "unavailable" };

  if ([...observed.values()].includes("failed")) return { status: "checks_failed" };
  if ([...required].some(check => observed.get(check) !== "passed")) return { status: "waiting_for_checks" };

  const approval = gate.githubPromotion;
  // The approval is issued by the protected GitHub revision and Work carrier.
  // Receipt identity is included in the original journal's atomic claim.
  const manual = sameRelease(approval, selection) && matches(workIdPattern, approval.id) &&
    approval.policyRevision === gate.policyRevision && approval.commit === selection.source.commit;
  if (!manual && gate.paused) return { status: "promotion_paused" };
  if (!manual && gate.mode === "manual") return { status: "awaiting_promotion" };
  return { status: "ready", policyRevision: gate.policyRevision, approvalId: manual ? approval.id : null,
    resumeAutomatic: manual && gate.paused && gate.mode === "automatic" };
}

// A conflicting or unconfirmed object cannot be overwritten. The exact
// version and provider checksum are checked before the edge can point at it.
export function createProductionStaticWebsiteStager({ headObject, putObject, requireCurrentRelease, clock = Date.now }) {
  if ([headObject, putObject, requireCurrentRelease].some(port => typeof port !== "function")) {
    throw new TypeError("Protected website object storage ports required");
  }
  return async function stageObjects(selection, objects, signal, cutoff) {
    const bucket = releaseBucket(selection.target.origin);
    if (!bucket || !Number.isFinite(cutoff)) return { status: "unavailable" };
    const eligible = () => !signal.aborted && clock() < cutoff;
    const current = async () => eligible() && await requireCurrentRelease(selection, signal) === true && eligible();
    const versions = [];
    for (const object of objects) {
      if (!await current()) return { status: "unavailable" };
      const address = { Bucket: bucket, Key: object.key };
      const checksum = Buffer.from(object.sha256, "hex").toString("base64");
      const inspect = () => headObject({ ...address, ChecksumMode: "ENABLED" }, signal);
      let version = await inspect();
      if (version === null) {
        if (!await current()) return { status: "unavailable" };
        try {
          await putObject({ ...address, IfNoneMatch: "*", Body: object.body, ContentType: object.contentType,
            ChecksumSHA256: checksum, ServerSideEncryption: "AES256" }, signal);
        } catch {
          // An interrupted upload or a concurrent writer requires readback.
        }
        if (!await current()) return { status: "reconcile" };
        version = await inspect();
      }
      if (!eligible() || !validObjectVersion(version?.VersionId) ||
          version.ContentType !== object.contentType || version.ContentLength !== object.body.length ||
          version.ChecksumSHA256 !== checksum) return { status: "reconcile" };
      versions.push({ path: object.path, versionId: version.VersionId });
    }
    return { status: "ready", versions };
  };
}

// Only the protected Work runner calls this entry point. A GitHub event can
// select existing Work but cannot supply the target, artifact, limits or revision.
export function createProductionStaticWebsitePublisher({ readAdmittedWork, readVerifiedPackage, stageObjects, reserveStage,
  readStagedRelease, recordStagedRelease, readPromotionGate, ensureChangeSet, requireCurrentRelease, clock = Date.now, ...provider }) {
  if ([readAdmittedWork, readVerifiedPackage, stageObjects, readStagedRelease, recordStagedRelease,
    readPromotionGate, ensureChangeSet, requireCurrentRelease, reserveStage]
    .some(port => typeof port !== "function")) throw new TypeError("Protected production website publishing ports required");
  const executeRelease = createProductionStaticReleaseExecutor(provider);

  return async function publish({ workId, attempt }, signal) {
    if (!matches(workIdPattern, workId) || !Number.isSafeInteger(attempt) || attempt < 1 || signal.aborted) {
      return { status: "unavailable" };
    }
    try {
      const admitted = await readAdmittedWork(Object.freeze({ workId, attempt }), signal);
      if (admitted?.status === "reconcile") return { status: "reconcile" };
      if (admitted?.status !== "current" || !matches(workIdPattern, admitted.policyRevision)) return { status: "unavailable" };
      const policyRevision = admitted.policyRevision;
      const selection = structuredClone(admitted.selection);
      const { source, artifact } = selection;
      if (selection.action !== "publish" || selection.workId !== workId || selection.attempt !== attempt ||
          !equals(selection.scope, selection.target?.scope, scopeKeys) ||
          !validProductionCommit(source?.commit) || !isGitHubDeploymentBranch(source.ref) ||
          ![source.repositoryId, source.workflowId, source.runId, source.runAttempt, artifact?.id]
            .every(value => matches(idPattern, value)) || !matches(digestPattern, artifact.sha256) ||
          signal.aborted) return { status: "unavailable" };

      const snapshot = await provider.readCurrent(selection, signal);
      const plan = prepareProductionStaticRelease(selection, snapshot ?? {});
      if (!plan || !plan.edgeMatches(snapshot.distribution, selection.fromRevision)) return { status: "stale" };

      const reservation = await reserveStage(selection, signal);
      const cutoff = Date.parse(reservation?.cutoff);
      const eligible = () => !signal.aborted && Number.isFinite(cutoff) && cutoff > clock();
      const current = async () => eligible() && await requireCurrentRelease(selection, signal) === true && eligible();
      if (reservation?.status !== "stage_reserved" || !await current()) return { status: "unavailable" };

      const prior = await readStagedRelease(selection, signal);
      if (prior?.status === "absent") {
        const bundle = await readVerifiedPackage({ ...source }, { ...artifact }, signal);
        const objects = planObjects(selection, bundle, plan.staticOnly);
        if (!objects || !await current()) return { status: "unavailable" };
        // The stage port's native admission covers this exact Work and target.
        const staged = await stageObjects(selection, objects, signal, cutoff);
        if (staged?.status !== "ready") return { status: staged?.status === "unavailable" ? "unavailable" : "reconcile" };
        const inventory = objects.map(({ path, sha256, body }) => ({ path, bytes: body.length, sha256 }));
        const receipt = { inventory, versions: staged.versions };
        if (!eligible() || !hasStagedVersions(receipt, selection.toRevision) ||
            await recordStagedRelease(selection, receipt, signal) !== true) return { status: "reconcile" };
      } else if (prior?.status !== "staged" || !sameRelease(prior, selection) ||
          !equals(prior.artifact, artifact, ["id", "sha256"]) || !hasStagedVersions(prior, selection.toRevision)) {
        return { status: "reconcile" };
      }

      if (!eligible()) return { status: "unavailable" };
      const gate = await readPromotionGate(selection, signal);
      if (gate?.policyRevision !== policyRevision) return { status: "unavailable" };
      const promotion = promotionFor(selection, gate);
      if (promotion.status !== "ready") return { status: promotion.status };
      if (!await current()) return { status: "unavailable" };

      // The existing executor inspects the exact change set and claims its
      // execution on the original journal before the sole provider send.
      const changeSetId = await ensureChangeSet(selection, plan.request, signal, async () => {
        if (!eligible()) return false;
        const latest = promotionFor(selection, await readPromotionGate(selection, signal));
        return eligible() && equals(latest, promotion, ["status", "policyRevision", "approvalId", "resumeAutomatic"]);
      });
      if (!changeSetId) return { status: "reconcile" };
      return await executeRelease({ selection, changeSetId, promotion }, signal);
    } catch {
      return { status: "reconcile" };
    }
  };
}

// The restore points at already-staged bytes. Verify their retained inventory
// and the current versioned objects before making a provider change set.
export function createProductionStaticWebsiteRetainedCheck({ readRelease, headObject, requireCurrentRelease, clock = Date.now }) {
  if ([readRelease, headObject, requireCurrentRelease].some(port => typeof port !== "function")) {
    throw new TypeError("Protected retained website and object read ports required");
  }
  return async function verifyRetainedWebsite(selection, signal, cutoff) {
    const { target, releaseId, toRevision, source, limits } = selection;
    const bucket = releaseBucket(target.origin);
    const eligible = () => !signal.aborted && Number.isFinite(cutoff) && clock() < cutoff;
    if (!bucket || !eligible() || !Number.isSafeInteger(limits?.files) || limits.files < 1 ||
        !Number.isSafeInteger(limits.bytes) || limits.bytes < 1) return false;
    const retained = await readRelease(selection, signal);
    if (!eligible() || retained?.releaseId !== releaseId || retained.revision !== toRevision ||
        retained.commit !== source?.commit || !Array.isArray(retained.inventory) || !retained.inventory.length ||
        retained.inventory.length > limits.files) return false;
    const inventory = retained.inventory.map(file => ({ path: file?.path, bytes: file?.bytes, sha256: file?.sha256 }));
    let size = 0;
    const names = new Set();
    for (const file of inventory) {
      if (!matches(pathPattern, file.path) || file.path.length > 512 || file.path.endsWith(".") ||
          !Number.isSafeInteger(file.bytes) || file.bytes < 0 || file.bytes > limits.bytes - size || !matches(digestPattern, file.sha256) ||
          names.has(file.path.toLowerCase())) return false;
      size += file.bytes;
      names.add(file.path.toLowerCase());
    }
    if (sha256(JSON.stringify(inventory)) !== toRevision || !inventory.some(file => file.path === "index.html")) return false;

    for (const file of inventory) {
      if (!eligible() || await requireCurrentRelease(selection, signal) !== true || !eligible()) return false;
      const object = await headObject({ Bucket: bucket, Key: `releases/${toRevision}/${file.path}`, ChecksumMode: "ENABLED" }, signal);
      if (!eligible() || typeof object?.VersionId !== "string" || !object.VersionId || object.VersionId === "null" ||
          object.ContentLength !== file.bytes || object.ChecksumSHA256 !== Buffer.from(file.sha256, "hex").toString("base64")) return false;
    }
    return true;
  };
}

export function createProductionStaticWebsiteRollback({ readAdmittedRollback, reserveRollback, verifyRetainedWebsite, ensureChangeSet,
  requireCurrentRelease, clock = Date.now, ...provider }) {
  if ([readAdmittedRollback, reserveRollback, verifyRetainedWebsite, ensureChangeSet, requireCurrentRelease]
    .some(port => typeof port !== "function")) {
    throw new TypeError("Protected production website rollback ports required");
  }
  const executeRelease = createProductionStaticReleaseExecutor(provider);
  return async function rollback({ workId, attempt }, signal) {
    if (!matches(workIdPattern, workId) || !Number.isSafeInteger(attempt) || attempt < 1 || signal.aborted) {
      return { status: "unavailable" };
    }
    try {
      const record = await readAdmittedRollback({ workId, attempt }, signal);
      if (record?.status === "reconcile") return { status: "reconcile" };
      if (record?.status !== "current" || record.selection?.action !== "rollback" ||
          record.selection.workId !== workId || record.selection.attempt !== attempt ||
          !matches(workIdPattern, record.selection.releaseId) ||
          !matches(workIdPattern, record.policyRevision)) return { status: "unavailable" };
      const { selection, policyRevision } = structuredClone(record);
      if (signal.aborted) return { status: "unavailable" };
      const reservation = await reserveRollback(selection, signal);
      if (reservation?.status === "reconcile") return { status: "reconcile" };
      const cutoff = Date.parse(reservation?.cutoff);
      const eligible = () => !signal.aborted && Number.isFinite(cutoff) && clock() < cutoff;
      const current = async () => eligible() && await requireCurrentRelease(selection, signal) === true && eligible();
      if (reservation?.status !== "rollback_reserved" || !await current()) return { status: "unavailable" };
      const snapshot = await provider.readCurrent(selection, signal);
      const plan = prepareProductionStaticRelease(selection, snapshot ?? {});
      if (!plan?.edgeMatches(snapshot.distribution, selection.fromRevision)) return { status: "stale" };
      if (!eligible() || await verifyRetainedWebsite(selection, signal, cutoff) !== true || !await current()) {
        return { status: "unavailable" };
      }
      const changeSetId = await ensureChangeSet(selection, plan.request, signal, eligible);
      if (!changeSetId) return { status: "reconcile" };
      if (!eligible()) return { status: "unavailable" };
      // The Work claim pauses automatic domain updates in the same transaction
      // as the rollback reservation, including an uncertain provider outcome.
      return await executeRelease({ selection, changeSetId, promotion: { policyRevision, pauseAutomatic: true } }, signal);
    } catch {
      return { status: "reconcile" };
    }
  };
}

// A provider acknowledgement is not a serving receipt. Reconciliation uses
// the retained, versioned inventory and an independent public HTTPS observer.
export function createProductionStaticWebsiteServingCheck({ readRetainedRelease, readCurrent, observeExecution, observePublicFiles,
  recordServing }) {
  if ([readRetainedRelease, readCurrent, observeExecution, observePublicFiles, recordServing].some(port => typeof port !== "function")) {
    throw new TypeError("Protected release evidence and independent serving observation required");
  }
  return async function confirm({ workId, attempt }, signal) {
    if (!matches(workIdPattern, workId) || !Number.isSafeInteger(attempt) || attempt < 1 || signal.aborted) {
      return { status: "unconfirmed" };
    }
    try {
      const retained = await readRetainedRelease({ workId, attempt }, signal);
      if (retained?.status !== "claimed" || signal.aborted || typeof retained.changeSetId !== "string" ||
          retained.selection?.workId !== workId || retained.selection.attempt !== attempt ||
          !Array.isArray(retained.inventory) || retained.inventory.length === 0) return { status: "unconfirmed" };
      const { selection, inventory } = structuredClone(retained);
      const { fromRevision, toRevision, target } = selection;
      const releaseId = selection.action === "rollback" ? selection.releaseId : selection.operationId;
      if (!matches(workIdPattern, releaseId)) return { status: "unconfirmed" };
      const current = await readCurrent(selection, signal);
      // Construct the reverse plan from the actual postimage. This only reads
      // the template and distribution and does not run the rollback.
      const postimage = prepareProductionStaticRelease({ ...selection, action: "rollback", fromRevision: toRevision,
        toRevision: fromRevision }, current ?? {});
      if (!postimage?.edgeMatches(current.distribution, toRevision) || signal.aborted ||
          sha256(JSON.stringify(inventory)) !== toRevision || inventory.some(file => !matches(pathPattern, file.path) ||
            !Number.isSafeInteger(file.bytes) || file.bytes < 0 || !matches(digestPattern, file.sha256))) {
        return { status: "unconfirmed" };
      }
      if (await observeExecution(selection, retained.changeSetId, signal) !== true || signal.aborted) {
        return { status: "unconfirmed" };
      }
      const publicFiles = inventory.map(({ path, bytes }) => ({ path: path === "index.html" ? "/" : `/${path}`, bytes }));
      const seen = await observePublicFiles({ hostname: target.hostname,
        distributionHostname: current.distribution.DomainName, files: publicFiles }, signal);
      if (signal.aborted || seen?.hostname !== target.hostname || !Array.isArray(seen.files) || seen.files.length !== inventory.length ||
          !inventory.every((file, index) => seen.files[index]?.status === 200 &&
            seen.files[index].url === `https://${target.hostname}${publicFiles[index].path}` &&
            equals(seen.files[index], file, ["bytes", "sha256"]))) return { status: "unconfirmed" };
      if (await observeExecution(selection, retained.changeSetId, signal) !== true || signal.aborted) {
        return { status: "unconfirmed" };
      }
      const receipt = { workId, attempt, operationId: selection.operationId, releaseId, commit: selection.source.commit,
        githubRunId: selection.source.runId, githubRunAttempt: selection.source.runAttempt,
        artifactId: selection.artifact.id, artifactSha256: selection.artifact.sha256,
        servingRevision: toRevision, rollbackRevision: fromRevision, hostname: target.hostname };
      return await recordServing(selection, receipt, signal) === true ? { status: "live", receipt } : { status: "unconfirmed" };
    } catch {
      return { status: "unconfirmed" };
    }
  };
}
