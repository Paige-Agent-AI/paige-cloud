import assert from "node:assert/strict";
import { test } from "node:test";
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand } from "@aws-sdk/client-s3";
import { createHostedReleaseStore, createHostedBuildEvidenceReader, hostedReleasePrefix } from "./hosted-release-store.mjs";

const bucket = "fixture-bucket";
const scopeA = { organization: "10000000-0000-4000-8000-000000000001", project: "ask-paige", application: "ask-paige", environment: "preview" };
const scopeB = { organization: "20000000-0000-4000-8000-000000000002", project: "storefront", application: "web", environment: "qa" };

function httpError(statusCode, name) {
  return Object.assign(new Error(name), { name, $metadata: { httpStatusCode: statusCode } });
}

// In-memory object store honouring the versioning, ETag and conditional
// write semantics the real store depends on.
function fakeClient() {
  const objects = new Map();
  let counter = 0;
  const bodyOf = bytes => ({
    transformToString: async () => Buffer.from(bytes).toString("utf8"),
    transformToByteArray: async () => new Uint8Array(bytes),
  });
  return {
    objects,
    async send(command) {
      const input = command.input;
      if (command instanceof GetObjectCommand) {
        const found = objects.get(input.Key);
        if (!found || (input.VersionId && input.VersionId !== found.versionId)) throw httpError(404, "NoSuchKey");
        return {
          Body: bodyOf(found.body), ContentLength: found.body.length,
          VersionId: found.versionId, ETag: found.etag,
        };
      }
      if (command instanceof PutObjectCommand) {
        const found = objects.get(input.Key);
        if (input.IfNoneMatch === "*" && found) throw httpError(412, "PreconditionFailed");
        if (input.IfMatch && (!found || found.etag !== input.IfMatch)) throw httpError(412, "PreconditionFailed");
        counter += 1;
        const record = {
          body: Buffer.from(input.Body), versionId: `v${counter}`, etag: `"e${counter}"`,
        };
        objects.set(input.Key, record);
        return { VersionId: record.versionId, ETag: record.etag };
      }
      if (command instanceof ListObjectsV2Command) {
        const Contents = [...objects.keys()].filter(key => key.startsWith(input.Prefix)).map(Key => ({ Key }));
        return { Contents };
      }
      throw new Error("unexpected command");
    },
  };
}

function commitOp(scope, operationId, expectedOperation, revisionChar) {
  return {
    scope, operationId, expectedOperation,
    repositoryId: "9001", ref: "refs/heads/main",
    revision: revisionChar.repeat(40), manifestDigest: revisionChar.repeat(64),
    action: "deploy", verifiedBuildRef: "fixture-build-ref",
    actorId: "ci-actor", authorityRef: "fixture-authority",
  };
}

test("serving pins commit with compare-and-swap, exact replay and rollback history per scope", async () => {
  const store = createHostedReleaseStore(fakeClient(), bucket);
  const one = "30000000-0000-4000-8000-000000000003";
  const two = "40000000-0000-4000-8000-000000000004";

  assert.equal(await store.readServingPin(scopeA), null);
  assert.deepEqual(await store.commitCurrentRelease(commitOp(scopeA, one, null, "a")), { status: 200, operationId: one });
  assert.deepEqual(await store.commitCurrentRelease(commitOp(scopeA, one, null, "a")), { status: 200, replay: true });
  assert.equal((await store.commitCurrentRelease(commitOp(scopeA, two, null, "b"))).status, 409, "stale expected operation is rejected");

  const pin = await store.readServingPin(scopeA);
  assert.equal(pin.operationId, one);
  assert.equal(pin.revision, "a".repeat(40));

  assert.deepEqual(await store.commitCurrentRelease(commitOp(scopeA, two, one, "b")), { status: 200, operationId: two });
  assert.equal((await store.readServingPin(scopeA)).operationId, two);

  const historical = await store.readVerifiedHistoricalRelease({ scope: scopeA }, one);
  assert.equal(historical.revision, "a".repeat(40));
  assert.equal(historical.verifiedBuildRef, "fixture-build-ref");
  assert.equal(await store.readVerifiedHistoricalRelease({ scope: scopeB }, one), null, "history is scope-bound");
});

test("identical operation identifiers in another scope stay independent", async () => {
  const client = fakeClient();
  const store = createHostedReleaseStore(client, bucket);
  const one = "30000000-0000-4000-8000-000000000003";
  assert.equal((await store.commitCurrentRelease(commitOp(scopeA, one, null, "a"))).status, 200);
  assert.equal(await store.readServingPin(scopeB), null);
  assert.equal((await store.commitCurrentRelease(commitOp(scopeB, one, null, "c"))).status, 200);
  assert.equal((await store.readServingPin(scopeA)).revision, "a".repeat(40));
  assert.equal((await store.readServingPin(scopeB)).revision, "c".repeat(40));
});

test("manifest and object reads resolve only inside the pinned release prefix", async () => {
  const client = fakeClient();
  const store = createHostedReleaseStore(client, bucket);
  const one = "30000000-0000-4000-8000-000000000003";
  await store.commitCurrentRelease(commitOp(scopeA, one, null, "a"));

  const manifestBytes = Buffer.from(JSON.stringify({ fixture: true }));
  await client.send(new PutObjectCommand({
    Bucket: bucket, Key: hostedReleasePrefix(scopeA) + `releases/${one}/manifest.json`,
    Body: manifestBytes, ContentType: "application/json",
  }));
  const objectBytes = Buffer.from("<title>fixture</title>");
  const put = await client.send(new PutObjectCommand({
    Bucket: bucket, Key: hostedReleasePrefix(scopeA) + `releases/${one}/objects/index.html`,
    Body: objectBytes, ContentType: "text/html",
  }));

  const release = { scope: scopeA, operationId: one };
  assert.deepEqual(Buffer.from(await store.readManifest(release)), manifestBytes);
  const entry = { path: "/index.html", version: put.VersionId };
  assert.deepEqual(Buffer.from(await store.readObject(release, entry)), objectBytes);
  assert.equal(await store.readObject({ scope: scopeB, operationId: one }, entry), null);
  assert.equal(await store.readManifest({ scope: scopeB, operationId: one }), null);
});

test("manifest and object bounds use preview-declared length and withhold without reading an unbounded body", async () => {
  const inner = fakeClient();
  const one = "30000000-0000-4000-8000-000000000003";
  const manifestBytes = Buffer.from(JSON.stringify({ fixture: true }));
  await inner.send(new PutObjectCommand({
    Bucket: bucket, Key: hostedReleasePrefix(scopeA) + `releases/${one}/manifest.json`,
    Body: manifestBytes, ContentType: "application/json",
  }));
  const objectBytes = Buffer.from("<title>fixture</title>");
  const put = await inner.send(new PutObjectCommand({
    Bucket: bucket, Key: hostedReleasePrefix(scopeA) + `releases/${one}/objects/index.html`,
    Body: objectBytes, ContentType: "text/html",
  }));

  async function readWithContentLength(contentLength, read) {
    let bodyReads = 0;
    const client = {
      objects: inner.objects,
      async send(command) {
        const response = await inner.send(command);
        if (!(command instanceof GetObjectCommand)) return response;
        return {
          ...response,
          ContentLength: contentLength,
          Body: {
            transformToString: response.Body.transformToString,
            transformToByteArray: async () => {
              bodyReads += 1;
              return response.Body.transformToByteArray();
            },
          },
        };
      },
    };
    const store = createHostedReleaseStore(client, bucket);
    const result = await read(store);
    return { result, bodyReads };
  }

  const release = { scope: scopeA, operationId: one };
  const exactEntry = { path: "/index.html", version: put.VersionId, length: objectBytes.length };
  const exact = await readWithContentLength(objectBytes.length, store => store.readObject(release, exactEntry));
  assert.deepEqual(Buffer.from(exact.result), objectBytes);
  assert.equal(exact.bodyReads, 1);

  const mismatched = await readWithContentLength(objectBytes.length, store => store.readObject(release, {
    ...exactEntry, length: objectBytes.length + 1,
  }));
  assert.equal(mismatched.result, null, "preview-shaped declared length must match ContentLength exactly");
  assert.equal(mismatched.bodyReads, 0);

  const missingObjectLength = await readWithContentLength(undefined, store => store.readObject(release, exactEntry));
  assert.equal(missingObjectLength.result, null);
  assert.equal(missingObjectLength.bodyReads, 0);

  const missingManifestLength = await readWithContentLength(undefined, store => store.readManifest(release));
  assert.equal(missingManifestLength.result, null);
  assert.equal(missingManifestLength.bodyReads, 0);

  const oversizedManifest = await readWithContentLength(1024 * 1024 + 1, store => store.readManifest(release));
  assert.equal(oversizedManifest.result, null);
  assert.equal(oversizedManifest.bodyReads, 0);

  for (const invalidLength of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
    const invalidManifest = await readWithContentLength(invalidLength, store => store.readManifest(release));
    assert.equal(invalidManifest.result, null, `invalid manifest ContentLength ${invalidLength} withholds`);
    assert.equal(invalidManifest.bodyReads, 0);

    const invalidUndeclared = await readWithContentLength(invalidLength, store => store.readObject(release, {
      path: "/index.html", version: put.VersionId,
    }));
    assert.equal(invalidUndeclared.result, null, `invalid undeclared object ContentLength ${invalidLength} withholds`);
    assert.equal(invalidUndeclared.bodyReads, 0);
  }
});

test("verified build evidence must match scope, repository, ref, revision and manifest exactly", async () => {
  const client = fakeClient();
  const readVerifiedBuild = createHostedBuildEvidenceReader(client, bucket);
  const selected = {
    repositoryId: "9001", ref: "refs/heads/main",
    revision: "d".repeat(40), manifestDigest: "e".repeat(64),
  };
  const key = hostedReleasePrefix(scopeA) + `builds/${selected.revision}/evidence.json`;
  const evidence = { scope: scopeA, ...selected, verifiedBuildRef: "build-ref-1" };
  await client.send(new PutObjectCommand({
    Bucket: bucket, Key: key, Body: Buffer.from(JSON.stringify(evidence)), ContentType: "application/json",
  }));
  const actor = { scope: scopeA };
  assert.deepEqual(await readVerifiedBuild(actor, selected), { scope: scopeA, ...selected, verifiedBuildRef: "build-ref-1" });
  assert.equal(await readVerifiedBuild(actor, { ...selected, manifestDigest: "f".repeat(64) }), null);
  assert.equal(await readVerifiedBuild({ scope: scopeB }, selected), null);

  let evidenceBodyReads = 0;
  const invalidLengthClient = {
    objects: client.objects,
    async send(command) {
      const response = await client.send(command);
      if (!(command instanceof GetObjectCommand)) return response;
      return {
        ...response,
        ContentLength: Number.NaN,
        Body: {
          transformToString: async () => {
            evidenceBodyReads += 1;
            return response.Body.transformToString();
          },
          transformToByteArray: response.Body.transformToByteArray,
        },
      };
    },
  };
  assert.equal(await createHostedBuildEvidenceReader(invalidLengthClient, bucket)(actor, selected), null);
  assert.equal(evidenceBodyReads, 0, "NaN evidence ContentLength withholds before body read");
});

test("pin CAS failure after record commit never fabricates replay success; exact retry re-advances the pin", async () => {
  const inner = fakeClient();
  let pinFailuresLeft = 1;
  const flaky = {
    objects: inner.objects,
    async send(command) {
      if (command instanceof PutObjectCommand && command.input.Key.endsWith("serving.json") && pinFailuresLeft > 0) {
        pinFailuresLeft -= 1;
        throw httpError(412, "PreconditionFailed");
      }
      return inner.send(command);
    },
  };
  const store = createHostedReleaseStore(flaky, bucket);
  const one = "30000000-0000-4000-8000-000000000003";
  const first = await store.commitCurrentRelease(commitOp(scopeA, one, null, "a"));
  assert.equal(first.status, 409, "first attempt reports the lost pin CAS, not success");
  assert.equal(await store.readServingPin(scopeA), null, "pin was not advanced by the failed attempt");
  const retry = await store.commitCurrentRelease(commitOp(scopeA, one, null, "a"));
  assert.equal(retry.status, 200, "exact retry re-attempts the pin while expected still matches");
  assert.equal((await store.readServingPin(scopeA))?.operationId, one, "retry actually advanced the serving pin");
  const replay = await store.commitCurrentRelease(commitOp(scopeA, one, null, "a"));
  assert.deepEqual(replay, { status: 200, replay: true }, "replay only after the pin points at this operation");
});
