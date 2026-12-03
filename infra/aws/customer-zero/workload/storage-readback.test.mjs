import assert from "node:assert/strict";
import test from "node:test";
import { readRegisteredWorkloadStorage } from "./storage-readback.mjs";

const scope = {
  organization: "a0a0a0a0-b1b1-c2c2-d3d3-e4e4e4e4e4e4",
  project: "customer-zero",
  application: "synthetic",
  environment: "preview",
};
const registration = {
  scope: { ...scope },
  bucket: "paige-cloud-customer-zero-artifacts-example",
  bucketOwner: "123456789012",
  dataVersion: "synthetic-object-version",
};

test("reads metadata for the exact private version and only returns verification evidence", async () => {
  const result = await readRegisteredWorkloadStorage(scope, registration, async (request) => {
    assert.deepEqual(request, {
      Bucket: registration.bucket,
      ExpectedBucketOwner: registration.bucketOwner,
      Key: "workloads/a0a0a0a0-b1b1-c2c2-d3d3-e4e4e4e4e4e4/customer-zero/synthetic/preview/config.json",
      VersionId: registration.dataVersion,
    });
    return {
      VersionId: registration.dataVersion,
      ServerSideEncryption: "AES256",
      ContentLength: 73,
      Metadata: { arbitrary: "discarded" },
    };
  });
  assert.deepEqual(result, { state: "object_metadata_verified", encryption: "AES256", bytes: 73 });
});

test("different tenants or environments fail before any provider request", async () => {
  for (const foreign of [{ organization: "0a0a0a0a-b1b1-c2c2-d3d3-e4e4e4e4e4e4" }, { environment: "development" }]) {
    let requests = 0;
    const result = await readRegisteredWorkloadStorage({ ...scope, ...foreign }, registration, async () => {
      requests++;
    });
    assert.deepEqual(result, { state: "unverified", reason: "scope_mismatch" });
    assert.equal(requests, 0);
  }
});

test("invalid or mutable registrations fail before any provider request", async () => {
  for (const invalid of [{ dataVersion: "null" }, { dataVersion: "" }, { bucketOwner: "" }, { bucket: "unrelated-bucket" }]) {
    let requests = 0;
    const result = await readRegisteredWorkloadStorage(scope, { ...registration, ...invalid }, async () => { requests++; });
    assert.deepEqual(result, { state: "unverified", reason: "invalid_registration" });
    assert.equal(requests, 0);
  }
});

test("provider responses for a wrong version, delete marker, or incomplete evidence fail closed", async () => {
  for (const different of [{ VersionId: "wrong" }, { DeleteMarker: true }, { ServerSideEncryption: undefined }, { ContentLength: -1 }]) {
    const result = await readRegisteredWorkloadStorage(scope, registration, async () => ({
      VersionId: registration.dataVersion,
      ServerSideEncryption: "AES256",
      ContentLength: 73,
      ...different,
    }));
    assert.deepEqual(result, { state: "unverified", reason: "object_metadata_mismatch" });
  }
});

test("provider errors do not expose resource names or permission details", async () => {
  for (const name of ["AccessDenied", "NoSuchVersion", "TimeoutError"]) {
    const result = await readRegisteredWorkloadStorage(scope, registration, async () => {
      throw Object.assign(new Error("private provider detail"), { name });
    });
    assert.deepEqual(result, { state: "unverified", reason: "object_metadata_unavailable" });
  }
});
