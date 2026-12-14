import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createAskPreviewSourcePublisher } from "./ask-preview-source-publication.mjs";

const work = { workId: "00000000-0000-4000-8000-000000000001", operationId: "00000000-0000-4000-8000-000000000002",
  workVersion: "6", attempt: 1 };
const artifactOperationId = "00000000-0000-4000-8000-000000000003";
const bindingId = "00000000-0000-4000-8000-000000000004";
const source = { organization: "e5e8967a-215f-4716-8daa-3b6346e08c0d", project: "ask-paige",
  application: "ask-paige", environment: "preview", repositoryId: "1491701857",
  repository: "paige-agent-ai/ask-paige-preview-private", ref: "refs/heads/ask-preview-reviewed",
  commit: "306728536cb8c53a321f43b7172e8042846c7453",
  lockfileSha256: "df4e1bce95cddbce6bce68669a04562ac988a6818115192b4ca8c0b57e5cb105" };
const zip = Buffer.from("archive fixture");
const archive = { bytes: zip, bytesLength: zip.length, sha256: createHash("sha256").update(zip).digest("hex"),
  gitTree: "a".repeat(40), lockfileSha256: source.lockfileSha256 };

class HeadObjectCommand { constructor(input) { this.input = input; } }
class PutObjectCommand { constructor(input) { this.input = input; } }
const control = () => new AbortController().signal;

function fixture({ revalidate = async () => true, sourceOverride = {},
  grantOverride = {}, headOverride = {}, published = false, verifyRetainedSource = false, recordAllowed = true } = {}) {
  const calls = [];
  const captures = [];
  const object = { VersionId: "verified-version", ChecksumSHA256: Buffer.from(archive.sha256, "hex").toString("base64"),
    ContentLength: zip.length, ContentType: "application/zip", ServerSideEncryption: "AES256",
    Metadata: { "paige-archive-operation": artifactOperationId, "paige-source-commit": source.commit,
      "paige-git-tree": archive.gitTree }, $metadata: { attempts: 1 }, ...headOverride };
  let current = published;
  let now = Date.parse("2026-12-11T06:00:00Z");
  const expire = () => { now += 60_000; };
  const publish = createAskPreviewSourcePublisher({
    async claimPublication() {
      return { status: "claimed", work, artifactOperationId, bindingId, installationId: "42", source,
        publishNotAfter: new Date(now + 60_000).toISOString(), ...grantOverride };
    },
    async canPublish(authority) { return await revalidate(authority, expire); },
    async recordPublication(receipt) { captures.push(receipt); return recordAllowed; },
    async readApprovedSource(binding) {
      assert.equal(binding.repositoryId, source.repositoryId);
      return { status: "authorized", ...source, installationId: "42", archive, ...sourceOverride };
    },
    readCurrentRepository: verifyRetainedSource ? async () => ({ status: "authorized", ...source,
      installationId: "42", providerValidUntil: new Date(now + 60_000).toISOString() }) : undefined,
    s3: { async send(command) {
      calls.push(command);
      if (command instanceof PutObjectCommand) {
        assert.equal(command.input.IfNoneMatch, "*");
        assert.equal(command.input.ExpectedBucketOwner, "915087794461");
        assert.deepEqual(command.input.Body, zip);
        current = true;
        return { VersionId: "verified-version", $metadata: { attempts: 1 } };
      }
      if (!current) throw Object.assign(new Error("missing"), { $metadata: { httpStatusCode: 404, attempts: 1 } });
      return object;
    } },
    HeadObjectCommand, PutObjectCommand, clock: () => now,
  });
  return { publish, calls, captures };
}

test("publishes one verified archive and attributes the receipt to the original pre-mark Work version", async () => {
  const f = fixture();
  const receipt = await f.publish(work, control());
  assert.equal(receipt.status, "published");
  assert.deepEqual(f.captures, [{ work, bindingId, publication: receipt.publication }]);
  assert.equal(receipt.publication.sourceArchive.versionId, "verified-version");
  assert.deepEqual(f.calls.map(call => call.constructor.name), ["HeadObjectCommand", "PutObjectCommand", "HeadObjectCommand"]);
  assert.equal(f.calls[1].input.Key, `managed-builds/ask-paige/preview/source/${source.commit}.zip`);
});

test("blocks a source mismatch or withdrawn or expired Work before the S3 write", async () => {
  for (const options of [
    { grantOverride: { source: { ...source, repositoryId: "42" } } },
    { sourceOverride: { commit: "b".repeat(40) } },
    { sourceOverride: { archive: { ...archive, bytes: Buffer.alloc(zip.length) } } },
    { revalidate: async () => false },
    { revalidate: async (_authority, expire) => { expire(); return true; } },
  ]) {
    const f = fixture(options);
    assert.deepEqual(await f.publish(work, control()), { status: "unavailable" });
    assert.ok(f.calls.every(call => call instanceof HeadObjectCommand));
    assert.equal(f.captures.length, 0);
  }
});

test("reuses only the exact current checksum and original operation without a second upload", async () => {
  const same = fixture({ published: true });
  assert.equal((await same.publish(work, control())).status, "published");
  assert.equal(same.calls.length, 1);
  const displaced = fixture({ published: true, headOverride: { Metadata: { "paige-archive-operation": bindingId } } });
  assert.deepEqual(await displaced.publish(work, control()), { status: "unavailable" });
  assert.equal(displaced.captures.length, 0);
  assert.equal(displaced.calls.length, 1);
});

test("a new Work publication verifies the retained archive against its original publication metadata", async () => {
  const newPublicationId = "00000000-0000-4000-8000-000000000005";
  const retainedArchive = { bucket: "paige-cloud-customer-zero-artifacts-artifacts-ncciq1oiqdup",
    key: `managed-builds/ask-paige/preview/source/${source.commit}.zip`,
    versionId: "verified-version", sha256: archive.sha256, bytes: archive.bytesLength };
  const grantOverride = { artifactOperationId: newPublicationId, retainedPublicationId: artifactOperationId,
    retainedArchive };
  const f = fixture({ published: true, verifyRetainedSource: true, grantOverride });
  const receipt = await f.publish(work, control());
  assert.equal(receipt.status, "published");
  assert.equal(receipt.publication.artifactOperationId, newPublicationId);
  assert.deepEqual(receipt.publication.sourceArchive, retainedArchive);
  assert.deepEqual(f.captures, [{ work, bindingId, publication: receipt.publication }]);
  assert.deepEqual(f.calls.map(call => call.constructor.name), ["HeadObjectCommand"]);

  for (const override of [{ retainedArchive: undefined }, { retainedPublicationId: newPublicationId }]) {
    const denied = fixture({ published: true, verifyRetainedSource: true, grantOverride: { ...grantOverride, ...override } });
    assert.deepEqual(await denied.publish(work, control()), { status: "unavailable" });
    assert.equal(denied.captures.length, 0);
    assert.ok(denied.calls.every(call => call instanceof HeadObjectCommand));
  }

  const unrecorded = fixture({ published: true, verifyRetainedSource: true, grantOverride, recordAllowed: false });
  assert.deepEqual(await unrecorded.publish(work, control()), { status: "unavailable" });
  assert.equal(unrecorded.captures.length, 1);
  assert.deepEqual(unrecorded.calls.map(call => call.constructor.name), ["HeadObjectCommand"]);
});
