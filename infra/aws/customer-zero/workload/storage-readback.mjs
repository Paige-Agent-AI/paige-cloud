const scopePatterns = {
  organization: /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/,
  project: /^[a-z0-9][a-z0-9-]{0,47}$/,
  application: /^[a-z0-9][a-z0-9-]{0,47}$/,
  environment: /^(development|preview)$/,
};
const bucketPattern = /^paige-cloud-customer-zero-artifacts-[a-z0-9-]+$/;
const ownerPattern = /^\d{12}$/;
const objectVersionPattern = /^(?!null$)[A-Za-z0-9._~+/-]{1,226}$/;
const acceptedEncryption = new Set(["AES256", "aws:kms", "aws:kms:dsse"]);

function matches(pattern, value) {
  return typeof value === "string" && pattern.test(value) && value === value.trim();
}

export function isWorkloadStoragePin(pin) {
  return matches(bucketPattern, pin?.bucket) && matches(objectVersionPattern, pin?.dataVersion);
}

// The caller supplies scope from current authority and registration from the
// deployment control plane. The provider adapter must be owned by the caller.
export async function readRegisteredWorkloadStorage(scope, registration, headObject) {
  const scopeMatches = Object.entries(scopePatterns).every(([name, pattern]) => (
    matches(pattern, scope?.[name]) && scope[name] === registration?.scope?.[name]
  ));
  if (!scopeMatches) return { state: "unverified", reason: "scope_mismatch" };

  const { bucket, bucketOwner, dataVersion } = registration;
  if (!isWorkloadStoragePin(registration) || !matches(ownerPattern, bucketOwner)) {
    return { state: "unverified", reason: "invalid_registration" };
  }

  const { organization, project, application, environment } = scope;
  const request = {
    Bucket: bucket,
    ExpectedBucketOwner: bucketOwner,
    Key: `workloads/${organization}/${project}/${application}/${environment}/config.json`,
    VersionId: dataVersion,
  };

  let metadata;
  try {
    metadata = await headObject(request);
  } catch {
    return { state: "unverified", reason: "object_metadata_unavailable" };
  }

  if (metadata?.VersionId !== dataVersion || metadata.DeleteMarker ||
      !acceptedEncryption.has(metadata.ServerSideEncryption) ||
      !Number.isSafeInteger(metadata.ContentLength) || metadata.ContentLength < 0) {
    return { state: "unverified", reason: "object_metadata_mismatch" };
  }

  // This confirms the registered object version. Runtime consumption has its own proof.
  return { state: "object_metadata_verified", encryption: metadata.ServerSideEncryption, bytes: metadata.ContentLength };
}
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";


// Operator command. Install the locked Accounts dependencies with
// npm ci --prefix owner-view/aws-accounts --omit=dev --ignore-scripts.
// Pass private JSON on stdin with scope from current authority and registration
// from the control plane. Keep the input and provider operation receipt together
// in restricted custody. The redacted stdout by itself is not a source of authority.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const requireAccountsDependency = createRequire(new URL("../../../../owner-view/aws-accounts/package.json", import.meta.url));
  let result;
  try {
    const { scope, registration } = JSON.parse(readFileSync(0, "utf8"));
    result = await readRegisteredWorkloadStorage(scope, registration, async (request) => {
      const { S3Client, HeadObjectCommand } = requireAccountsDependency("@aws-sdk/client-s3");
      const s3 = new S3Client({
        region: "us-east-2",
        endpoint: "https://s3.us-east-2.amazonaws.com",
        maxAttempts: 2,
      });
      try {
        return await s3.send(new HeadObjectCommand(request), { abortSignal: AbortSignal.timeout(10_000) });
      } finally {
        s3.destroy();
      }
    });
  } catch {
    result = { state: "unverified", reason: "invalid_input" };
  }
  process.stdout.write(JSON.stringify(result) + "\n");
  if (result.state !== "object_metadata_verified") process.exitCode = 1;
}
