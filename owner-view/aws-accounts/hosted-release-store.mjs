import { createHash } from "node:crypto";
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand } from "@aws-sdk/client-s3";
import { hostedAppScopeMatches, parseHostedAppScope } from "./hosted-app-config.mjs";

// Versioned-object release store for hosted applications, following the
// established private-preview storage pattern: scope-derived prefixes,
// checksum-verified immutable writes, and compare-and-swap serving pins.
// The same store shape serves every application; only the scope in the
// key prefix differs. Bucket and client are deployment bindings supplied
// by the host, never literals in platform code.
//
// Layout per scope:
//   serving.json                                  current serving pin (CAS)
//   releases/<operationId>/release.json           immutable commit record
//   releases/<operationId>/manifest.json          immutable Vite manifest
//   releases/<operationId>/objects/<path>         immutable release objects
//   builds/<revision>/evidence.json               verified-build evidence

const checksum = body => createHash("sha256").update(body).digest("base64");
const maxStateBytes = 64 * 1024;
const maxManifestBytes = 1024 * 1024;
const maxUndeclaredObjectBytes = 16 * 1024 * 1024;
// ContentLength is untrusted routing metadata before any body is buffered:
// NaN, infinities, fractions and negatives must withhold, never pass a cap
// merely because numeric comparisons against them are false.
const validContentLength = value => Number.isSafeInteger(value) && value >= 0;

export function hostedReleasePrefix(scopeInput) {
  const scope = parseHostedAppScope(scopeInput);
  return `hosted-apps/${scope.organization}/${scope.project}/${scope.application}/${scope.environment}/`;
}

function versionId(response) {
  if (!response.VersionId || response.VersionId === "null") {
    throw new Error("Hosted release bucket versioning is required");
  }
  return response.VersionId;
}

function conflict(error) {
  return [409, 412].includes(error?.$metadata?.httpStatusCode);
}

export function createHostedReleaseStore(client, bucket) {
  if (!client || typeof client.send !== "function" || typeof bucket !== "string" || !bucket) {
    throw new TypeError("Expected an object-store client and bucket binding");
  }
  const prefix = scope => hostedReleasePrefix(scope);

  async function get(Key, VersionId) {
    return client.send(new GetObjectCommand({ Bucket: bucket, Key, ...(VersionId && { VersionId }) }));
  }

  async function put(Key, Body, ContentType, condition) {
    return client.send(new PutObjectCommand({
      Bucket: bucket, Key, Body, ContentType, ChecksumSHA256: checksum(Body), ...condition,
    }));
  }

  async function readJson(Key) {
    try {
      const response = await get(Key);
      if (!response.VersionId || response.VersionId === "null" ||
          !validContentLength(response.ContentLength) || response.ContentLength > maxStateBytes) {
        throw new Error("Invalid hosted release state");
      }
      return { value: JSON.parse(await response.Body.transformToString()), tag: response.ETag, versionId: response.VersionId };
    } catch (error) {
      if (error.name === "NoSuchKey") return null;
      if (error.name !== "AccessDenied") throw error;
      // Object stores can report AccessDenied for a missing key. Probe only
      // this exact key, mirroring the private-preview store.
      const probe = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: Key, MaxKeys: 1 }));
      if (probe.Contents?.some(object => object.Key === Key)) throw error;
      return null;
    }
  }

  function checkedPin(value, scope) {
    if (!value || typeof value !== "object" || !hostedAppScopeMatches(value.scope, scope) ||
        typeof value.operationId !== "string" || !value.operationId ||
        typeof value.repositoryId !== "string" || !value.repositoryId ||
        typeof value.revision !== "string" || !value.revision ||
        typeof value.manifestDigest !== "string" || !value.manifestDigest) return null;
    return {
      scope: parseHostedAppScope(value.scope), operationId: value.operationId,
      repositoryId: value.repositoryId, revision: value.revision, manifestDigest: value.manifestDigest,
    };
  }

  async function readServingPin(scopeInput) {
    const scope = parseHostedAppScope(scopeInput);
    const current = await readJson(prefix(scope) + "serving.json");
    return current ? checkedPin(current.value, scope) : null;
  }

  async function readManifest(release) {
    const scope = parseHostedAppScope(release.scope);
    try {
      const response = await get(prefix(scope) + `releases/${release.operationId}/manifest.json`);
      versionId(response);
      // Bound before buffering the body: an oversized/corrupt manifest must
      // withhold content (null), not exhaust memory loading first. A missing
      // ContentLength is itself a withhold signal, never a pass.
      if (!validContentLength(response.ContentLength) || response.ContentLength > maxManifestBytes) return null;
      return new Uint8Array(await response.Body.transformToByteArray());
    } catch (error) {
      if (error.name === "NoSuchKey") return null;
      throw error;
    }
  }

  async function readObject(release, entry) {
    const scope = parseHostedAppScope(release.scope);
    try {
      const response = await get(prefix(scope) + `releases/${release.operationId}/objects${entry.path}`, entry.version);
      if (versionId(response) !== entry.version) throw new Error("Stored object version differs");
      // Preview entries carry the declared size as `length` (manifest field
      // `bytes`); accept either spelling, but the bound always applies and
      // a missing ContentLength withholds rather than passing.
      const declaredRaw = entry?.length ?? entry?.bytes;
      const declared = Number.isInteger(declaredRaw) && declaredRaw >= 0 ? declaredRaw : null;
      if (!validContentLength(response.ContentLength) ||
          (declared !== null ? response.ContentLength !== declared : response.ContentLength > maxUndeclaredObjectBytes)) {
        return null;
      }
      return new Uint8Array(await response.Body.transformToByteArray());
    } catch (error) {
      if (error.name === "NoSuchKey") return null;
      throw error;
    }
  }

  async function readRelease(scopeInput, operationId) {
    const scope = parseHostedAppScope(scopeInput);
    const current = await readJson(prefix(scope) + `releases/${operationId}/release.json`);
    if (!current) return null;
    const record = current.value;
    if (!record || typeof record !== "object" || record.operationId !== operationId ||
        !hostedAppScopeMatches(record.scope, scope) ||
        typeof record.revision !== "string" || !record.revision ||
        typeof record.manifestDigest !== "string" || !record.manifestDigest ||
        typeof record.verifiedBuildRef !== "string" || !record.verifiedBuildRef) return null;
    return record;
  }

  async function readVerifiedHistoricalRelease(actor, operationId) {
    const record = await readRelease(actor.scope, operationId);
    if (!record) return null;
    return {
      scope: parseHostedAppScope(record.scope), operationId: record.operationId,
      revision: record.revision, manifestDigest: record.manifestDigest,
      verifiedBuildRef: record.verifiedBuildRef,
    };
  }

  async function commitCurrentRelease(op) {
    const scope = parseHostedAppScope(op.scope);
    const recordKey = prefix(scope) + `releases/${op.operationId}/release.json`;
    const pinKey = prefix(scope) + "serving.json";
    // One equality predicate for sequential replay and the race-winner path.
    const sameRecord = record => Boolean(record) && record.repositoryId === op.repositoryId &&
      record.ref === op.ref && record.revision === op.revision &&
      record.manifestDigest === op.manifestDigest && record.action === op.action &&
      record.verifiedBuildRef === op.verifiedBuildRef;
    const expectedMatches = current =>
      (checkedPin(current?.value, scope)?.operationId ?? null) === (op.expectedOperation ?? null);
    async function tryAdvancePin(current) {
      const pin = {
        scope, operationId: op.operationId, repositoryId: op.repositoryId,
        revision: op.revision, manifestDigest: op.manifestDigest,
      };
      try {
        await put(pinKey, Buffer.from(JSON.stringify(pin)), "application/json",
          current?.tag ? { IfMatch: current.tag } : { IfNoneMatch: "*" });
        return true;
      } catch (error) {
        if (conflict(error)) return false;
        throw error;
      }
    }
    // A committed record is only "replayed" successfully once the serving
    // pin actually points at this operation. If a prior attempt committed
    // the record but its pin CAS lost, an exact retry re-attempts the pin
    // while the expected operation still matches; it must never fabricate
    // serving success the pin does not reflect.
    async function finishCommittedRecord() {
      const serving = checkedPin((await readJson(pinKey))?.value, scope);
      if (serving?.operationId === op.operationId) return { status: 200, replay: true };
      const current = await readJson(pinKey);
      if (!expectedMatches(current)) return { status: 409 };
      return (await tryAdvancePin(current)) ? { status: 200, operationId: op.operationId } : { status: 409 };
    }
    const existing = await readRelease(scope, op.operationId);
    if (existing) {
      if (!sameRecord(existing)) return { status: 409 };
      return finishCommittedRecord();
    }
    const current = await readJson(pinKey);
    if (!expectedMatches(current)) return { status: 409 };
    const record = {
      scope, operationId: op.operationId, repositoryId: op.repositoryId, ref: op.ref,
      revision: op.revision, manifestDigest: op.manifestDigest, action: op.action,
      verifiedBuildRef: op.verifiedBuildRef, actorId: op.actorId, authorityRef: op.authorityRef,
      expectedOperation: op.expectedOperation ?? null,
      ...(op.targetOperationId && { targetOperationId: op.targetOperationId }),
      committedAt: new Date().toISOString(),
    };
    try {
      await put(recordKey, Buffer.from(JSON.stringify(record)), "application/json", { IfNoneMatch: "*" });
    } catch (error) {
      if (!conflict(error)) throw error;
      const winner = await readRelease(scope, op.operationId);
      if (!sameRecord(winner)) return { status: 409 };
      return finishCommittedRecord();
    }
    return (await tryAdvancePin(current)) ? { status: 200, operationId: op.operationId } : { status: 409 };
  }

  return {
    readServingPin, readManifest, readObject,
    readVerifiedHistoricalRelease, commitCurrentRelease,
  };
}

// Verified-build evidence reader for the hosted-delivery deploy port.
// Evidence is written by the protected release pipeline beside the
// immutable objects; this reader only admits evidence whose scope,
// repository, ref, revision and manifest digest exactly match the
// requested build. The pipeline's write authority is a deployment
// binding (bucket policy), not application code.
export function createHostedBuildEvidenceReader(client, bucket) {
  if (!client || typeof client.send !== "function" || typeof bucket !== "string" || !bucket) {
    throw new TypeError("Expected an object-store client and bucket binding");
  }
  return async function readVerifiedBuild(actor, selected) {
    const scope = parseHostedAppScope(actor.scope);
    let evidence;
    try {
      const response = await client.send(new GetObjectCommand({
        Bucket: bucket, Key: hostedReleasePrefix(scope) + `builds/${selected.revision}/evidence.json`,
      }));
      versionId(response);
      if (!validContentLength(response.ContentLength) || response.ContentLength > maxStateBytes) return null;
      evidence = JSON.parse(await response.Body.transformToString());
    } catch (error) {
      if (error.name === "NoSuchKey") return null;
      throw error;
    }
    if (!evidence || typeof evidence !== "object" || !hostedAppScopeMatches(evidence.scope, scope) ||
        evidence.repositoryId !== selected.repositoryId || evidence.ref !== selected.ref ||
        evidence.revision !== selected.revision || evidence.manifestDigest !== selected.manifestDigest ||
        typeof evidence.verifiedBuildRef !== "string" || !evidence.verifiedBuildRef) return null;
    return {
      scope, repositoryId: selected.repositoryId, ref: selected.ref,
      revision: selected.revision, manifestDigest: selected.manifestDigest,
      verifiedBuildRef: evidence.verifiedBuildRef,
    };
  };
}
