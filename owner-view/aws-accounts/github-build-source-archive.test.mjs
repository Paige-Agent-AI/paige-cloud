import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { readGitHubBuildSourceArchive } from "./github-build-source-archive.mjs";

const approvedCommit = "a".repeat(40);
const gitSha = (type, bytes) => createHash("sha1").update(`${type} ${bytes.length}\0`).update(bytes).digest("hex");
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const inputs = new Map([["package-lock.json", Buffer.from('{"lockfileVersion":3}\n')],
  ["package.json", Buffer.from('{"name":"private-test"}\n')]]);
const files = [...inputs].map(([path, bytes]) => ({ path, sha: gitSha("blob", bytes),
  mode: "100644", type: "blob", size: bytes.length }));
const root = gitSha("tree", Buffer.concat(files.flatMap(({ path, sha }) =>
  [Buffer.from(`100644 ${path}\0`), Buffer.from(sha, "hex")])));
const payloads = new Map(files.map(file => [file.sha, inputs.get(file.path)]));

function context({ change = entries => entries, blobs = payloads, truncated = false, commit = approvedCommit,
  treeId = root, entries = files } = {}) {
  const fetched = [];
  return {
    fetched,
    selection: { approvedCommit, lockfileSha256: digest(inputs.get("package-lock.json")),
      signal: new AbortController().signal,
      async readJson(path) {
        if (path === `/git/commits/${approvedCommit}`) return { sha: commit, tree: { sha: treeId } };
        assert.equal(path, `/git/trees/${treeId}?recursive=1`);
        return { sha: treeId, truncated, tree: change(entries.map(entry => ({ ...entry }))) };
      },
      async readBlob(path, size) {
        const sha = path.split("/").at(-1);
        fetched.push(sha);
        return blobs.get(sha)?.subarray(0, size);
      },
    },
  };
}

test("packs verified raw Git blobs at ZIP root with deterministic bytes and exact lockfile", async () => {
  const { selection } = context();
  const archive = await readGitHubBuildSourceArchive(selection);
  assert.equal(archive.fileCount, 2);
  assert.equal(archive.gitTree, root);
  assert.equal(archive.sha256, digest(archive.bytes));
  assert.deepEqual(archive.bytes, (await readGitHubBuildSourceArchive(selection)).bytes);
  let offset = 0;
  for (const [path, bytes] of inputs) {
    assert.equal(archive.bytes.readUInt32LE(offset), 0x04034b50);
    assert.equal(archive.bytes.readUInt16LE(offset + 8), 0);
    const size = archive.bytes.readUInt32LE(offset + 18);
    const namesize = archive.bytes.readUInt16LE(offset + 26);
    const nameEnds = offset + 30 + namesize;
    assert.equal(archive.bytes.toString("utf8", offset + 30, nameEnds), path);
    assert.deepEqual(archive.bytes.subarray(nameEnds, nameEnds + size), bytes);
    offset = nameEnds + size;
  }
  assert.equal(archive.bytes.readUInt32LE(offset), 0x02014b50);
  assert.equal(archive.bytes.readUInt32LE(archive.bytes.length - 22), 0x06054b50);
});

test("refuses mismatched or incomplete commit trees before fetching any blobs", async () => {
  for (const setup of [
    { commit: "b".repeat(40) }, { truncated: true },
    { change: entries => entries.slice(1) },
    { change: entries => [{ ...entries[0], path: "../package-lock.json" }, entries[1]] },
    { change: entries => [{ ...entries[0], mode: "120000" }, entries[1]] },
    { change: entries => [...entries, { ...entries[0], path: "PACKAGE-LOCK.json" }] },
    { change: entries => [{ ...entries[0], sha: entries[1].sha }, entries[1]] },
  ]) {
    const { selection, fetched } = context(setup);
    assert.equal(await readGitHubBuildSourceArchive(selection), null);
    assert.equal(fetched.length, 0);
  }
});

test("rejects raw blob substitution, a different lockfile, and an aborted owner request", async () => {
  const bad = new Map(payloads);
  bad.set(files[0].sha, Buffer.alloc(files[0].size, 32));
  assert.equal(await readGitHubBuildSourceArchive(context({ blobs: bad }).selection), null);
  const { selection } = context();
  assert.equal(await readGitHubBuildSourceArchive({ ...selection, lockfileSha256: "0".repeat(64) }), null);
  assert.equal(await readGitHubBuildSourceArchive({ ...selection, signal: AbortSignal.abort() }), null);
});

test("includes only a specifically pinned Gitlink in the Git tree proof and never reads it as source", async () => {
  const link = { path: "worktree", mode: "160000", type: "commit", sha: "b".repeat(40) };
  const entries = [...files, link];
  const treeId = gitSha("tree", Buffer.concat(entries.flatMap(({ path, mode, sha }) =>
    [Buffer.from(`${mode} ${path}\0`), Buffer.from(sha, "hex")])));
  const { selection, fetched } = context({ treeId, entries });
  assert.equal(await readGitHubBuildSourceArchive(selection), null);
  assert.equal(await readGitHubBuildSourceArchive({ ...selection, excludedGitlink: { ...link, sha: "c".repeat(40) } }), null);
  assert.deepEqual(fetched, []);
  const verified = await readGitHubBuildSourceArchive({ ...selection, excludedGitlink: link });
  assert.equal(verified.gitTree, treeId);
  assert.equal(verified.fileCount, files.length);
  assert.deepEqual(fetched, files.map(file => file.sha));
});
