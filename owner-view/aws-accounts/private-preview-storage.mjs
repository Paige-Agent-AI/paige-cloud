import { createHash } from "node:crypto";
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand } from "@aws-sdk/client-s3";

const checksum = body => createHash("sha256").update(body).digest("base64");
const prefix = ({ organization, project, application, environment }) =>
  `private-previews/${organization}/${project}/${application}/${environment}/`;

function versionId(response) {
  if (!response.VersionId || response.VersionId === "null") throw new Error("Private preview bucket versioning is required");
  return response.VersionId;
}

export function privatePreviewStorage(client, bucket) {
  async function get(Key, VersionId) {
    return client.send(new GetObjectCommand({ Bucket: bucket, Key, VersionId }));
  }

  async function put(Key, Body, ContentType, condition) {
    return client.send(new PutObjectCommand({
      Bucket: bucket, Key, Body, ContentType, ChecksumSHA256: checksum(Body), ...condition
    }));
  }

  return {
    async readState(scope) {
      const key = prefix(scope) + "release.json";
      try {
        const response = await get(key);
        if (!response.ETag || response.ContentLength > 64 * 1024) throw new Error("Invalid private preview history");
        versionId(response);
        const state = JSON.parse(await response.Body.transformToString());
        if (!Array.isArray(state.operations) || (state.serving === null ? state.operations.length !== 0 : !state.serving) ||
            (state.submissions !== undefined && !Array.isArray(state.submissions))) throw new Error("Invalid private preview history");
        return { state, tag: response.ETag };
      } catch (error) {
        if (error.name === "NoSuchKey") return null;
        if (error.name !== "AccessDenied") throw error;
        // S3 can return AccessDenied for a missing key. Check only this target's history key.
        const result = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: key, MaxKeys: 1 }));
        if (result.Contents?.some(object => object.Key === key)) throw error;
        return null;
      }
    },
    async putArtifact(scope, digest, content) {
      const key = prefix(scope) + `artifacts/${digest}.html`;
      try {
        return versionId(await put(key, content, "text/html; charset=utf-8", { IfNoneMatch: "*" }));
      } catch (error) {
        if (error.$metadata?.httpStatusCode !== 412) throw error;
        const response = await get(key);
        if (response.ContentLength !== content.length ||
            !content.equals(Buffer.from(await response.Body.transformToByteArray()))) {
          throw new Error("Stored artifact differs from the approved artifact");
        }
        return versionId(response);
      }
    },
    async readArtifact(scope, digest, version) {
      const response = await get(prefix(scope) + `artifacts/${digest}.html`, version);
      if (versionId(response) !== version || response.ContentLength > 256 * 1024) throw new Error("Invalid private preview artifact");
      return Buffer.from(await response.Body.transformToByteArray());
    },
    async compareAndSetState(scope, tag, state) {
      try {
        const response = await put(prefix(scope) + "release.json", Buffer.from(JSON.stringify(state)),
          "application/json", tag ? { IfMatch: tag } : { IfNoneMatch: "*" });
        versionId(response);
        return true;
      } catch (error) {
        if ([409, 412].includes(error.$metadata?.httpStatusCode)) return false;
        throw error;
      }
    }
  };
}
