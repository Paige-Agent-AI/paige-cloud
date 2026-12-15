import assert from "node:assert/strict";
import test from "node:test";
import { privatePreviewUnitRegistry } from "./private-preview-unit-registry.mjs";
import { createPreviewUnits } from "./private-preview-units.mjs";

const id = "c3bbf7af-eb25-55c3-9944-78dfd8189595";
const scope = { organization: "00000000-0000-4000-8000-000000000001", project: "design",
  application: "design", environment: "preview" };

function conditional(status) {
  const error = new Error("conditional");
  error.$metadata = { httpStatusCode: status };
  return error;
}

function fakeS3() {
  const objects = new Map();
  let versions = 0;
  return { objects,
    async send(command) {
      const name = command.constructor.name;
      const { Key, Body, IfMatch, IfNoneMatch, Prefix } = command.input ?? {};
      if (name === "GetObjectCommand") {
        const object = objects.get(Key);
        if (!object) { const error = new Error("missing"); error.name = "NoSuchKey"; throw error; }
        return { ETag: object.etag, ContentLength: object.body.length,
          Body: { transformToByteArray: async () => object.body } };
      }
      if (name === "PutObjectCommand") {
        const current = objects.get(Key);
        if ((IfNoneMatch === "*" && current) || (IfMatch && current?.etag !== IfMatch)) throw conditional(412);
        const etag = `"${++versions}"`;
        objects.set(Key, { body: Buffer.from(Body), etag });
        return { VersionId: String(versions) };
      }
      if (name === "ListObjectsV2Command") {
        return { Contents: [...objects.keys()].filter(key => key.startsWith(Prefix)).sort().map(key => ({ Key: key })),
          IsTruncated: false };
      }
      if (name === "DeleteObjectCommand") { objects.delete(Key); return {}; }
      throw new Error("unexpected " + name);
    } };
}

const entry = overrides => ({ id, scope, grants: [], expiresAt: "2026-12-08T00:00:00Z",
  revokedAt: null, repositoryId: "1474828190", pullNumber: "7", ref: null, commit: "a".repeat(40), ...overrides });

test("the durable registry uses conditional writes and exact readback", async () => {
  const client = fakeS3();
  const registry = privatePreviewUnitRegistry(client, "preview-bucket");
  assert.equal(await registry.read(id), null);
  assert.equal(await registry.write(id, entry(), null), true);
  assert.equal(await registry.write(id, entry(), null), false);
  const first = await registry.read(id);
  assert.equal(first.entry.id, id);
  assert.equal(await registry.write(id, entry({ pullNumber: "8" }), "wrong"), false);
  assert.equal(await registry.write(id, entry({ pullNumber: "8" }), first.tag), true);
  assert.equal((await registry.read(id)).entry.pullNumber, "8");
  assert.deepEqual((await registry.list()).map(saved => saved.entry.id), [id]);
  assert.equal(await registry.remove(id, first.tag), false);
  assert.equal(await registry.remove(id, (await registry.read(id)).tag), true);
  assert.equal(await registry.read(id), null);
});

test("preview units run unchanged over the durable registry", async () => {
  const states = new Map();
  const store = {
    async readState(key) { return states.get(JSON.stringify(key)) ?? null; },
    async putArtifact(key, digest) { return digest; },
    async readArtifact() { return null; },
    async compareAndSetState(key, tag, state) {
      const current = states.get(JSON.stringify(key));
      if ((current?.tag ?? undefined) !== (tag ?? undefined)) return false;
      states.set(JSON.stringify(key), { state, tag: (current?.tag ?? 0) + 1 });
      return true;
    },
  };
  const units = createPreviewUnits({ store, registry: privatePreviewUnitRegistry(fakeS3(), "preview-bucket"),
    clock: () => new Date("2026-12-01T00:00:00Z") });
  const account = "00000000-0000-4000-8000-000000000002";
  const opened = await units.open({ scope, repositoryId: "1474828190", pullNumber: 7, commit: "a".repeat(40),
    grants: [{ account, actions: ["metadata"], expiresAt: "2026-12-02T00:00:00Z" }] });
  assert.ok(opened);
  const applications = async () => [{ id: "design", environments: ["preview"],
    privatePreview: { blueprint: "hosted-private-preview-v1", environment: "preview" } }];
  assert.equal((await units.execute(opened.id, { actor: account, scope, kind: "account", action: "metadata",
    registeredApplications: applications }))?.status, 200);
  assert.deepEqual((await units.list()).map(unit => unit.id), [opened.id]);
});
