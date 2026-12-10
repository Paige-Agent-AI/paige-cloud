import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { prepareViteReleaseManifest } from "./prepare-vite-release-manifest.mjs";
import { createHostedApplicationPreview } from "./hosted-application-preview.mjs";

const scope = { organization: "org", project: "ask-paige", application: "ask-paige", environment: "preview" };
const expected = { scope, repositoryId: "1474828190", ref: "refs/heads/main",
  sourceCommit: "f14149be588ea451b500c62e6769804713b283f0", routes: ["/"] };
const pin = { repositoryId: expected.repositoryId, ref: expected.ref, sourceCommit: expected.sourceCommit,
  workflowRunId: "22", runAttempt: "1", sha256: "a".repeat(64) };
const evidence = { state: "provider_evidence_verified", sourceProof: pin };
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const fixture = [ { path: "/index.html", bytes: 12, sha256: "b".repeat(64), versionId: "object-1" } ];
const build = { repositoryId: pin.repositoryId, revision: pin.sourceCommit, ref: pin.ref,
  sourceArchiveSha256: pin.sha256, workflowRunId: pin.workflowRunId, runAttempt: pin.runAttempt, objects: fixture };

test("exact source and build provenance prepare an immutable manifest without advancing a release", () => {
  const m = prepareViteReleaseManifest(expected, evidence, build);
  assert.equal(hash(m.bytes), m.manifestDigest);
  assert.deepEqual(JSON.parse(m.bytes).files, [{ path: "/index.html", bytes: 12, sha256: "b".repeat(64), version: "object-1" }]);
});

test("unauthorized source selection, artifact substitution, duplicated key and missing version never produce a manifest", () => {
  assert.equal(prepareViteReleaseManifest(expected, { ...evidence, state: "pending" }, build), null);
  for (const modification of [
    { ref: "refs/heads/foreign" }, { revision: "0".repeat(40) }, { runAttempt: "2" },
    { sourceArchiveSha256: "0".repeat(64) }, { objects: [...fixture, ...fixture] },
    { objects: [{ ...fixture[0], versionId: "" }] }, { objects: [{ ...fixture[0], path: "/api/ask" }] },
  ]) assert.equal(prepareViteReleaseManifest(expected, evidence, { ...build, ...modification }), null);
});

test("eight pinned real Vite outputs compose through the existing artifact receiver", { skip: !process.env.ASK_BUILD_FIXTURE }, async () => {
  const root = process.env.ASK_BUILD_FIXTURE;
  const files = new Map();
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set("/" + path.slice(root.length + 1).replaceAll("\\", "/"), await readFile(path));
  }
  assert.equal(files.size, 8);
  const objects = Array.from(files, ([path, bytes], index) => ({
    path, bytes: bytes.length, sha256: hash(bytes), versionId: "fixture-version-" + index,
  }));
  const manifest = prepareViteReleaseManifest(expected, evidence, { ...build, objects });
  assert.ok(manifest);
  const serve = createHostedApplicationPreview({
    origin: "https://ask.test", accountsOrigin: "https://accounts.test", scope,
    resolveServing: () => ({ scope, repositoryId: pin.repositoryId, revision: build.revision,
      manifestDigest: manifest.manifestDigest, operationId: "test-operation", sessionId: "test-session" }),
    readManifest: () => manifest.bytes,
    readObject: (release, item) => files.get(item.path),
  });
  for (const [path, bytes] of files) {
    const r = await serve(new Request("https://ask.test" + path));
    assert.equal(r.status, 200);
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), bytes);
  }
});
