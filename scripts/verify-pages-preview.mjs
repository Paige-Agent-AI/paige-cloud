import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { pagesPreviewUrl } from "../owner-view/pr-previews.mjs";
import {
  currentPagesPreviewScope, hashPagesPreviewTree, pagesAssetSha256, pagesPreviewScopeSha256,
} from "./prepare-pages-preview.mjs";

const selectedRoutes = [
  ["/release.json", "release.json"],
  ["/healthz", "healthz"],
  ["/", "index.html"],
  ["/auth?mode=login", "auth.html"],
  ["/solo/preview/command-center", "index.html"],
];

export function pagesPreviewReadbackPlan(directory, stagedSha256, scope, nonce) {
  const stagedTree = hashPagesPreviewTree(directory);
  assert.equal(stagedTree.sha256, stagedSha256, "The upload files no longer match the staged tree digest.");
  const manifest = JSON.parse(readFileSync(join(directory, "release.json"), "utf8"));
  const scopeSha256 = pagesPreviewScopeSha256(scope, nonce);
  assert.equal(manifest.pagesPreview?.scopeSha256, scopeSha256,
    "The staged Pages scope does not match this run.");
  const routes = selectedRoutes.map(([path, asset]) => {
    const body = readFileSync(join(directory, asset));
    return { path, asset, bytes: body.length, sha256: pagesAssetSha256(body) };
  });
  return { stagedTree, scopeSha256, routes };
}

function read(url, init) {
  return fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(8000) });
}

async function verifyOpenHead({ repository, pullRequest }, frontendCommit) {
  const response = await read(`https://api.github.com/repos/${repository}/pulls/${pullRequest}`);
  assert.equal(response.status, 200);
  const source = await response.json();
  assert.equal(source.state, "open");
  assert.equal(source.base.ref, "main");
  assert.equal(source.base.repo.full_name, repository);
  assert.equal(source.head.repo.full_name, repository);
  assert.equal(source.head.sha, frontendCommit);
}

async function exactBody(response, expected) {
  assert.equal(response.status, 200);
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    assert.ok(total <= expected.bytes, `Preview body exceeds staged size at ${expected.path}.`);
    chunks.push(chunk);
  }
  assert.equal(total, expected.bytes, `Preview body size at ${expected.path}.`);
  return Buffer.concat(chunks, total);
}

export async function verifyPagesResponses({ url, scope, frontendCommit, cloudCommit, selected, read: fetchFrom = read }) {
  assert.equal(url, pagesPreviewUrl(scope.pullRequest, scope.project));
  const requests = selected.routes.map(({ path }) => fetchFrom(`${url}${path === "/" ? "" : path}`,
    { headers: { "Cache-Control": "no-cache" } }));
  requests.push(fetchFrom(`${url}/auth`, { method: "POST" }));
  const results = await Promise.allSettled(requests);
  const responses = results.filter(result => result.status === "fulfilled").map(result => result.value);
  try {
    const failed = results.find(result => result.status === "rejected");
    if (failed) throw failed.reason;
    const home = responses[2];
    assert.match(home.headers.get("content-security-policy") ?? "", /connect-src 'self';.*form-action 'none'/);
    assert.match(home.headers.get("x-robots-tag") ?? "", /\bnoindex\b/i);
    const authWrite = responses.at(-1);
    assert.ok([404, 405].includes(authWrite.status), `Preview auth writes returned HTTP ${authWrite.status}.`);
    const bodies = [];
    for (const [index, route] of selected.routes.entries()) {
      bodies.push(await exactBody(responses[index], route));
    }
    const [version, health, shell, authPage, deep] = bodies.map(body => body.toString("utf8"));
    const manifest = JSON.parse(version);
    assert.equal(manifest.frontendCommit, frontendCommit);
    assert.equal(manifest.cloudCommit, cloudCommit);
    assert.equal(manifest.pagesPreview?.scopeSha256, selected.scopeSha256,
      "The served Pages scope does not match this run.");
    assert.equal(health.trim(), "ok");
    assert.match(shell, /^<!doctype html/i);
    assert.match(authPage, /^<!doctype html/i);
    assert.notEqual(authPage, shell, "The preview sign-in route must serve the inert sign-in page.");
    assert.equal(deep, shell, "A deep preview route must serve the verified app shell.");

    return selected.routes.map(({ path, sha256 }, index) => {
      const servedSha256 = pagesAssetSha256(bodies[index]);
      assert.equal(servedSha256, sha256, `Preview body digest mismatch at ${path}.`);
      return { path, sha256: servedSha256 };
    });
  } finally {
    await Promise.all(responses.filter(response => !response.bodyUsed).map(response => response.body?.cancel()));
  }
}

async function main() {
  const env = process.env;
  const scope = currentPagesPreviewScope(env);
  const { pullRequest: pr } = scope;
  const url = pagesPreviewUrl(pr, scope.project);
  const frontendCommit = env.PAIGE_PREVIEW_HEAD;
  const cloudCommit = env.GITHUB_SHA;
  for (const commit of [frontendCommit, cloudCommit]) assert.match(commit ?? "", /^[a-f0-9]{40}$/);
  assert.match(env.PAIGE_PREVIEW_EXPORT_SHA256 ?? "", /^[a-f0-9]{64}$/);

  if (process.argv[2] === "before") {
    pagesPreviewReadbackPlan(process.argv[3], env.PAIGE_PREVIEW_STAGED_SHA256, scope, env.PAIGE_PREVIEW_SCOPE_NONCE);
    await verifyOpenHead(scope, frontendCommit);
  } else if (process.argv[2] === "live") {
    const selected = pagesPreviewReadbackPlan(
      process.argv[3], env.PAIGE_PREVIEW_STAGED_SHA256, scope, env.PAIGE_PREVIEW_SCOPE_NONCE,
    );
    let routes, observedAt;
    for (let attempt = 1; ; attempt++) {
      try {
        routes = await verifyPagesResponses({ url, scope, frontendCommit, cloudCommit, selected });
        observedAt = new Date().toISOString();
        break;
      } catch (error) {
        if (attempt === 24) throw error;
        await setTimeout(5000);
      }
    }
    await verifyOpenHead(scope, frontendCommit);
    console.log(JSON.stringify({
      schema: "paige.pages-preview-evidence.v1", pr, url, frontendCommit, cloudCommit,
      provider: "cloudflare-pages", result: "verified", scope, observedAt,
      exportedTree: { algorithm: selected.stagedTree.algorithm, sha256: env.PAIGE_PREVIEW_EXPORT_SHA256 },
      stagedTree: selected.stagedTree,
      http: { coverage: "selected-fixed-get-response-bodies", representation: "decoded-http-body-bytes", routes },
    }));
  } else {
    throw new Error("Use before or live to verify a Pages preview.");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
