import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as preview from "./prepare-pages-preview.mjs";
import * as live from "./verify-pages-preview.mjs";

const frontend = "1".repeat(40);
const cloud = "2".repeat(40);
const nonce = "3".repeat(64);
const run = { pullRequest: "3401", project: "paige-preview", runId: "123456", runAttempt: "2" };
function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "paige-pages-bundle-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, "index.html"), "<!doctype html><p>Preview</p>");
  writeFileSync(join(directory, "auth.html"), "<!doctype html><p>Preview only</p>");
  writeFileSync(join(directory, "release.json"), JSON.stringify({ frontendCommit: frontend, cloudCommit: cloud }));
  return directory;
}

test("creates Pages headers and health marker for the exact static bundle", (t) => {
  const directory = fixture(t);
  const scope = preview.pagesPreviewScope(run);
  preview.preparePagesPreview(directory, frontend, cloud, scope, nonce);
  assert.equal(readFileSync(join(directory, "healthz"), "utf8"), "ok\n");
  assert.match(readFileSync(join(directory, "_headers"), "utf8"), /connect-src 'self';.*form-action 'none'/);
  const manifest = JSON.parse(readFileSync(join(directory, "release.json"), "utf8"));
  assert.deepEqual(manifest.pagesPreview, { scopeSha256: preview.pagesPreviewScopeSha256(scope, nonce) });
  assert.notEqual(manifest.pagesPreview.scopeSha256, preview.pagesPreviewScopeSha256({ ...scope, runAttempt: "3" }, nonce));
  assert.notEqual(manifest.pagesPreview.scopeSha256, preview.pagesPreviewScopeSha256(scope, "4".repeat(64)));
});

test("rejects a branch-supplied Worker or a manifest from another commit", (t) => {
  const directory = fixture(t);
  const scope = preview.pagesPreviewScope(run);
  assert.throws(() => preview.preparePagesPreview(directory, "3".repeat(40), cloud, scope));
  writeFileSync(join(directory, "_worker.js"), "export default {}");
  assert.throws(() => preview.preparePagesPreview(directory, frontend, cloud, scope), /reserved Pages path/);
});

test("binds the downloaded tree to the build output before staging any file", (t) => {
  const exported = fixture(t);
  const downloaded = fixture(t);
  const scope = preview.pagesPreviewScope(run);
  mkdirSync(join(exported, ".ignored"));
  writeFileSync(join(exported, ".ignored", "object"), "not collected by Actions");
  const expected = preview.hashPagesPreviewTree(exported, { ignoreHidden: true });
  assert.deepEqual(preview.hashPagesPreviewTree(downloaded), expected);
  writeFileSync(join(downloaded, "index.html"), "<!doctype html><p>changed</p>");
  assert.throws(() => preview.stagePagesPreview(downloaded, frontend, cloud, scope, expected.sha256, nonce), /build tree digest/);
  assert.throws(() => readFileSync(join(downloaded, "_headers")), /ENOENT/);
});

test("the tree digest binds sorted paths and exact file bytes", (t) => {
  const left = fixture(t);
  const right = fixture(t);
  writeFileSync(join(left, "z.js"), Buffer.from([0, 255]));
  writeFileSync(join(left, "a.js"), "bytes");
  writeFileSync(join(right, "a.js"), "bytes");
  writeFileSync(join(right, "z.js"), Buffer.from([0, 255]));
  assert.deepEqual(preview.hashPagesPreviewTree(left), preview.hashPagesPreviewTree(right));
  writeFileSync(join(right, "z.js"), Buffer.from([0, 254]));
  assert.notEqual(preview.hashPagesPreviewTree(left).sha256, preview.hashPagesPreviewTree(right).sha256);
  assert.throws(() => preview.pagesPreviewScope({ ...run, runAttempt: "02" }), /run identity/);
  assert.throws(() => preview.currentPagesPreviewScope({ GITHUB_REPOSITORY: "fork/paige-cloud" }), /canonical Pages workflow/);
});

function liveFixture(t) {
  const directory = fixture(t);
  const scope = preview.pagesPreviewScope(run);
  const original = preview.hashPagesPreviewTree(directory);
  const staged = preview.stagePagesPreview(directory, frontend, cloud, scope, original.sha256, nonce);
  const selected = live.pagesPreviewReadbackPlan(directory, staged.sha256, scope, nonce);
  const bodies = new Map(selected.routes.map(({ path, asset }) => [path, readFileSync(join(directory, asset))]));
  const url = "https://pr-3401.paige-preview.pages.dev";
  const read = async (address, init) => {
    assert.equal(new URL(address).origin, url);
    if (init?.method === "POST") return new Response(null, { status: 405 });
    assert.equal(init.headers["Cache-Control"], "no-cache");
    const path = address.slice(url.length) || "/";
    return new Response(bodies.get(path), {
      headers: { "content-security-policy": "connect-src 'self'; form-action 'none'", "x-robots-tag": "noindex" },
    });
  };
  return { directory, scope, staged, selected, bodies, url, read };
}

test("matches only fixed served bodies to the current run and attempt", async (t) => {
  const { directory, scope, staged, selected, bodies, url, read } = liveFixture(t);
  const result = await live.verifyPagesResponses({ url, scope, frontendCommit: frontend, cloudCommit: cloud, selected, read });
  assert.deepEqual(result.map(({ path }) => path),
    ["/release.json", "/healthz", "/", "/auth?mode=login", "/solo/preview/command-center"]);
  assert.ok(result.every(({ sha256 }) => /^[a-f0-9]{64}$/.test(sha256)));
  assert.throws(() => live.pagesPreviewReadbackPlan(directory, staged.sha256, { ...scope, runAttempt: "3" }, nonce), /scope/);
  bodies.set("/release.json", Buffer.from(bodies.get("/release.json").toString().replace(
    preview.pagesPreviewScopeSha256(scope, nonce), preview.pagesPreviewScopeSha256({ ...scope, runAttempt: "1" }, nonce),
  )));
  await assert.rejects(live.verifyPagesResponses({ url, scope, frontendCommit: frontend, cloudCommit: cloud, selected, read }), /scope|digest/);
});

test("same commit and valid HTML cannot hide changed served bytes", async (t) => {
  const { scope, selected, bodies, url, read } = liveFixture(t);
  const changed = Buffer.from(bodies.get("/auth?mode=login").toString().replace("Preview only", "Modified now"));
  assert.equal(changed.length, bodies.get("/auth?mode=login").length);
  bodies.set("/auth?mode=login", changed);
  await assert.rejects(live.verifyPagesResponses({ url, scope, frontendCommit: frontend, cloudCommit: cloud, selected, read }),
    /digest.*auth/);
});
