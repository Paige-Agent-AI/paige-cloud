import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { pagesPreviewUrl } from "../owner-view/pr-previews.mjs";

const sha = /^[a-f0-9]{40}$/;
const sha256 = /^[a-f0-9]{64}$/;
const positiveDecimal = /^[1-9][0-9]{0,19}$/;
const treeAlgorithm = "paige-pages-file-tree-sha256-v1";
const workflowRepository = "Paige-Agent-AI/paige-cloud";
const reserved = new Set(["_worker.js", "_routes.json", "_headers", "_redirects", "functions", ".assetsignore",
  "wrangler.toml", "wrangler.json", "wrangler.jsonc", "cloudflare.config.ts", "404.html", "healthz"]);
const maxFileBytes = 25 * 1024 * 1024;
const maxFiles = 20_000;
const csp = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self'; " +
  "frame-src 'none'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'none'";

export function pagesPreviewScope({ pullRequest, project, runId, runAttempt }) {
  assert.ok(typeof pullRequest === "string" && positiveDecimal.test(pullRequest), "Invalid preview pull request number.");
  const pr = Number(pullRequest);
  pagesPreviewUrl(pr, project);
  assert.ok([runId, runAttempt].every(value => typeof value === "string" && positiveDecimal.test(value)),
    "The exact GitHub workflow run identity is required.");
  return {
    repository: "Paige-Agent-AI/Paige-Agent-AI", pullRequest: pr, project, branch: `pr-${pr}`,
    workflowRepository, runId, runAttempt,
  };
}

export function currentPagesPreviewScope(env) {
  assert.equal(env.GITHUB_REPOSITORY, workflowRepository, "The canonical Pages workflow repository is required.");
  return pagesPreviewScope({
    pullRequest: env.PAIGE_PREVIEW_PULL_REQUEST,
    project: env.PAIGE_PREVIEW_PAGES_PROJECT,
    runId: env.GITHUB_RUN_ID,
    runAttempt: env.GITHUB_RUN_ATTEMPT,
  });
}

function inspectFiles(directory, { ignoreHidden = false, preparing = false } = {}) {
  assert.ok(lstatSync(directory).isDirectory(), "A regular static preview directory is required.");
  const files = [];
  function inspect(folder, prefix) {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      const entry = lstatSync(path);
      assert.ok(entry.isDirectory() || entry.isFile(), "The preview bundle must contain regular files and directories.");
      if (ignoreHidden && name.startsWith(".")) continue;
      assert.ok(!name.startsWith(".") && (!preparing || !reserved.has(name.toLowerCase())),
        "The preview contains a reserved Pages path.");
      const relative = prefix + name;
      if (entry.isDirectory()) {
        inspect(path, relative + "/");
      } else {
        assert.ok(entry.size <= maxFileBytes, `The preview asset ${name} exceeds 25 MiB.`);
        files.push({ relative, path });
        assert.ok(files.length <= (preparing ? maxFiles - 2 : maxFiles),
          "The preview bundle exceeds Cloudflare Pages Free's file limit.");
      }
    }
  }
  inspect(directory, "");
  return files;
}

export function pagesAssetSha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function pagesPreviewScopeSha256(scope, nonce) {
  assert.match(nonce ?? "", sha256, "The Pages verification nonce is required.");
  const { repository, pullRequest, project, branch, workflowRepository, runId, runAttempt } = scope;
  return pagesAssetSha256(JSON.stringify([
    "paige-pages-preview-scope-v1", nonce, repository, pullRequest, project, branch, workflowRepository, runId, runAttempt,
  ]));
}

export function hashPagesPreviewTree(directory, options) {
  const files = inspectFiles(directory, options);
  const hash = createHash("sha256").update(treeAlgorithm + "\n");
  files.sort((left, right) => Buffer.compare(Buffer.from(left.relative), Buffer.from(right.relative)));
  for (const { relative, path } of files) {
    hash.update(JSON.stringify([relative, pagesAssetSha256(readFileSync(path))]) + "\n");
  }
  return { algorithm: treeAlgorithm, sha256: hash.digest("hex"), fileCount: files.length };
}

export function preparePagesPreview(directory, frontendCommit, cloudCommit, scope, nonce) {
  assert.match(frontendCommit ?? "", sha);
  assert.match(cloudCommit ?? "", sha);
  inspectFiles(directory, { preparing: true });
  const manifest = JSON.parse(readFileSync(join(directory, "release.json"), "utf8"));
  assert.equal(manifest.frontendCommit, frontendCommit);
  assert.equal(manifest.cloudCommit, cloudCommit);
  assert.ok(!Object.hasOwn(manifest, "pagesPreview"), "The input release manifest already declares a Pages scope.");
  const scopeSha256 = pagesPreviewScopeSha256(scope, nonce);
  for (const entry of ["index.html", "auth.html"]) {
    assert.match(readFileSync(join(directory, entry), "utf8"), /^<!doctype html/i);
  }
  writeFileSync(join(directory, "_headers"), `/*\n  Cache-Control: no-store\n  X-Robots-Tag: noindex, nofollow\n  X-Content-Type-Options: nosniff\n  Content-Security-Policy: ${csp}\n`, { flag: "wx" });
  writeFileSync(join(directory, "healthz"), "ok\n", { flag: "wx" });
  writeFileSync(join(directory, "release.json"),
    JSON.stringify({ ...manifest, pagesPreview: { scopeSha256 } }) + "\n");
}

export function stagePagesPreview(directory, frontendCommit, cloudCommit, scope, expectedExportSha256, nonce) {
  assert.match(expectedExportSha256 ?? "", sha256, "The build tree digest is required.");
  assert.equal(hashPagesPreviewTree(directory).sha256, expectedExportSha256,
    "Downloaded assets do not match the build tree digest.");
  preparePagesPreview(directory, frontendCommit, cloudCommit, scope, nonce);
  return hashPagesPreviewTree(directory);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , mode, directory] = process.argv;
  if (mode === "hash") {
    console.log(hashPagesPreviewTree(directory, { ignoreHidden: true }).sha256);
  } else if (mode === "stage") {
    const env = process.env;
    console.log(stagePagesPreview(directory, env.PAIGE_PREVIEW_HEAD, env.GITHUB_SHA,
      currentPagesPreviewScope(env), env.PAIGE_PREVIEW_EXPORT_SHA256, env.PAIGE_PREVIEW_SCOPE_NONCE).sha256);
  } else {
    throw new Error("Use hash or stage to prepare a Pages preview.");
  }
}
