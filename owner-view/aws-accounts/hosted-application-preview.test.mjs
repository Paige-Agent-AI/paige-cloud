import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createHostedApplicationPreview } from "./hosted-application-preview.mjs";

const origin = "https://ask.test";
const accountsOrigin = "https://accounts.test";
const scope = { organization: "fixture", project: "ask-paige", application: "ask-paige", environment: "preview" };
const repositoryId = "1474828190";
const revision = "f14149be588ea451b500c62e6769804713b283f0";
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const request = (path, method = "GET") => new Request(origin + path, { method });

function fixture(objects, options = {}) {
  const files = Array.from(objects, ([path, bytes], index) => ({
    path, bytes: bytes.length, sha256: hash(bytes), version: "fixture-version-" + index,
  }));
  const manifest = Buffer.from(JSON.stringify({ scope, repositoryId, revision, routes: ["/explicit"], files }));
  const release = { scope, sessionId: "session", operationId: "release", repositoryId, revision, manifestDigest: hash(manifest) };
  let reads = 0;
  let auth = 0;
  const serve = createHostedApplicationPreview({
    origin, accountsOrigin, scope,
    resolveServing: () => {
      auth += 1;
      return options.resolve ? options.resolve(release, auth) : release;
    },
    readManifest(pin) {
      assert.equal(pin.manifestDigest, release.manifestDigest);
      return options.manifest ?? manifest;
    },
    readObject(pin, entry) {
      reads += 1;
      assert.equal(pin.operationId, release.operationId);
      assert.equal(entry.version, files.find(f => f.path === entry.path).version);
      return options.object?.(objects.get(entry.path)) ?? objects.get(entry.path);
    },
  });
  return { serve, count: () => reads };
}

const minimal = new Map([["/index.html", Buffer.from("<title>Ask</title>")], ["/assets/index.js", Buffer.from("console.log('fixture')")]]);

test("signed-in entry, declared route and binary assets use exact immutable bytes", async () => {
  const { serve } = fixture(minimal);
  for (const path of ["/", "/explicit", "/assets/index.js"]) {
    const r = await serve(request(path));
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), minimal.get(path.startsWith("/assets") ? path : "/index.html"));
  }
  const head = await serve(request("/", "HEAD"));
  assert.equal(head.body, null);
  assert.equal(await head.headers.get("content-length"), String(minimal.get("/index.html").length));
});

test("anonymous, wrong origin, wrong scope and unknown route do not read an asset", async () => {
  for (const options of [{ resolve: () => null }, { resolve: release => ({ ...release, scope: { ...scope, environment: "production" } }) }]) {
    const { serve, count } = fixture(minimal, options);
    assert.equal((await serve(request("/"))).status, 404);
    assert.equal(count(), 0);
  }
  const { serve, count } = fixture(minimal);
  assert.equal((await serve(new Request("https://accounts.test/"))).status, 404);
  assert.equal((await serve(request("/unknown"))).status, 404);
  assert.equal((await serve(request("/assets/%2findex.js"))).status, 404);
  assert.equal((await serve(request("/" + "a".repeat(1900) + "!"))).status, 404);
  assert.equal((await serve(request("/" + Array(17).fill("x").join("/")))).status, 404);
  assert.equal(count(), 0);
});

test("changed manifest, changed immutable bytes and withdrawal after read withhold content", async () => {
  const wrongManifest = fixture(minimal, { manifest: Buffer.from("{}") });
  assert.equal((await wrongManifest.serve(request("/"))).status, 503);
  assert.equal(wrongManifest.count(), 0);
  const wrongObject = fixture(minimal, { object: bytes => Buffer.alloc(bytes.length, 90) });
  assert.equal((await wrongObject.serve(request("/"))).status, 503);
  const withdrawn = fixture(minimal, { resolve: (release, read) => read === 1 ? release : null });
  const result = await withdrawn.serve(request("/"));
  assert.equal(result.status, 404);
  assert.equal(result.body, null);
  assert.equal(withdrawn.count(), 1);
});

test("protected app hosting refuses the Accounts hostname even on a distinct port", () => {
  assert.throws(() => createHostedApplicationPreview({
    origin: "https://accounts.test:8443", accountsOrigin, scope, resolveServing() {}, readManifest() {}, readObject() {},
  }), TypeError);
});

test("exact staged Ask Vite build file set fits and resolves through the same boundary", { skip: !process.env.ASK_BUILD_FIXTURE }, async () => {
  const root = process.env.ASK_BUILD_FIXTURE;
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const objects = new Map();
  for (const item of entries) {
    if (!item.isFile()) continue;
    const path = join(item.parentPath, item.name);
    const relative = "/" + path.slice(root.length + 1).replaceAll("\\", "/");
    objects.set(relative, await readFile(path));
  }
  assert.equal(objects.size, 8);
  const { serve } = fixture(objects);
  for (const [path, bytes] of objects) {
    const result = await serve(request(path));
    assert.equal(result.status, 200, path);
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), bytes, path);
  }
});
