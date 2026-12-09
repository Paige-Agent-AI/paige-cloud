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
          typeof response.ContentLength !== "number" || response.ContentLength > maxStateBytes) {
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
    const existing = await readRelease(scope, op.operationId);
    if (existing) {
      const same = existing.repositoryId === op.repositoryId && existing.ref === op.ref &&
        existing.revision === op.revision && existing.manifestDigest === op.manifestDigest &&
        existing.action === op.action && existing.verifiedBuildRef === op.verifiedBuildRef;
      return same ? { status: 200, replay: true } : { status: 409 };
    }
    const current = await readJson(prefix(scope) + "serving.json");
    if ((checkedPin(current?.value, scope)?.operationId ?? null) !== (op.expectedOperation ?? null)) {
      return { status: 409 };
    }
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
      const same = winner && winner.revision === op.revision &&
        winner.manifestDigest === op.manifestDigest && winner.verifiedBuildRef === op.verifiedBuildRef;
      return same ? { status: 200, replay: true } : { status: 409 };
    }
    const pin = {
      scope, operationId: op.operationId, repositoryId: op.repositoryId,
      revision: op.revision, manifestDigest: op.manifestDigest,
    };
    try {
      await put(prefix(scope) + "serving.json", Buffer.from(JSON.stringify(pin)), "application/json",
        current?.tag ? { IfMatch: current.tag } : { IfNoneMatch: "*" });
    } catch (error) {
      if (conflict(error)) return { status: 409 };
      throw error;
    }
    return { status: 200, operationId: op.operationId };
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
      if (typeof response.ContentLength !== "number" || response.ContentLength > maxStateBytes) return null;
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
