import { createHash } from "node:crypto";
import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand } from "@aws-sdk/client-s3";

const unitId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const maxEntryBytes = 64 * 1024;
const checksum = body => createHash("sha256").update(body).digest("base64");

// Durable, customer-scoped preview unit registry in the existing private
// preview bucket. One immutable object per unit with conditional writes.
export function privatePreviewUnitRegistry(client, bucket) {
  if (typeof client?.send !== "function" || typeof bucket !== "string" || !bucket) {
    throw new TypeError("Existing private preview bucket client required");
  }
  const key = id => `private-previews/units/${id}.json`;

  function parse(body) {
    const text = body.toString("utf8");
    if (Buffer.byteLength(text) > maxEntryBytes) throw new Error("Invalid preview unit entry");
    const entry = JSON.parse(text);
    if (!unitId.test(entry?.id ?? "") || !entry.scope || !Array.isArray(entry.grants)) {
      throw new Error("Invalid preview unit entry");
    }
    return entry;
  }

  async function read(id) {
    if (!unitId.test(id ?? "")) return null;
    try {
      const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key(id) }));
      if (!response.ETag || response.ContentLength > maxEntryBytes) throw new Error("Invalid preview unit readback");
      return { entry: parse(Buffer.from(await response.Body.transformToByteArray())), tag: response.ETag };
    } catch (error) {
      if (error.name === "NoSuchKey") return null;
      throw error;
    }
  }

  return {
    read,
    async write(id, entry, tag) {
      if (!unitId.test(id ?? "") || entry?.id !== id) return false;
      const body = Buffer.from(JSON.stringify(entry));
      if (body.length > maxEntryBytes) return false;
      try {
        await client.send(new PutObjectCommand({ Bucket: bucket, Key: key(id), Body: body,
          ContentType: "application/json", ChecksumSHA256: checksum(body),
          ...(tag ? { IfMatch: tag } : { IfNoneMatch: "*" }) }));
        return true;
      } catch (error) {
        if ([409, 412].includes(error.$metadata?.httpStatusCode)) return false;
        throw error;
      }
    },
    async list() {
      const found = [];
      let token;
      do {
        const page = await client.send(new ListObjectsV2Command({ Bucket: bucket,
          Prefix: "private-previews/units/", MaxKeys: 1000, ContinuationToken: token }));
        for (const object of page.Contents ?? []) {
          const id = /^private-previews\/units\/([a-f0-9-]{36})\.json$/.exec(object.Key ?? "")?.[1];
          if (!id) continue;
          const saved = await read(id);
          if (saved) found.push(saved);
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
      return found;
    },
    async remove(id, tag) {
      const saved = await read(id);
      if (!saved || (tag ?? null) !== saved.tag) return false;
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key(id) }));
      return true;
    },
  };
}
