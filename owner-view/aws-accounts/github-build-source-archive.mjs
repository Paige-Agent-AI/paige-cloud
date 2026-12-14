import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";

const gitId = /^[a-f0-9]{40}$/;
const maxSourceBytes = 64 * 1024 * 1024;
const maxFileBytes = 16 * 1024 * 1024;
const maxEntries = 1024;
const syntax = /^[A-Za-z0-9_.+@() -]+$/;

function safeName(path) {
  return typeof path === "string" && Buffer.byteLength(path) <= 512 &&
    path.split("/").every(part => syntax.test(part) && part !== "." && part !== ".." &&
      part.toLowerCase() !== ".git" && !/[ .]$/.test(part) &&
      !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}

function sha(algorithm, bytes) {
  return createHash(algorithm).update(bytes).digest("hex");
}

function gitBlobSha(bytes) {
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

function verifiedTree(rootSha, entries) {
  const directories = new Map([["", { sha: rootSha, children: [] }]]);
  for (const { path, type, sha } of entries) {
    if (type === "tree") directories.set(path, { sha, children: [] });
  }
  for (const { path, mode, type, sha } of entries) {
    const delimiter = path.lastIndexOf("/");
    const parent = directories.get(delimiter < 0 ? "" : path.slice(0, delimiter));
    if (!parent) return false;
    const name = path.slice(delimiter + 1);
    parent.children.push({ name, mode, sha, sortKey: Buffer.from(type === "tree" ? name + "/" : name) });
  }
  for (const { sha, children } of directories.values()) {
    const tree = Buffer.concat(children.sort((a, b) => Buffer.compare(a.sortKey, b.sortKey)).flatMap(
      ({ mode, name, sha }) => [Buffer.from(`${mode === "040000" ? "40000" : mode} ${name}\0`), Buffer.from(sha, "hex")],
    ));
    if (createHash("sha1").update(`tree ${tree.length}\0`).update(tree).digest("hex") !== sha) return false;
  }
  return true;
}

function zipStored(files) {
  const body = [];
  const central = [];
  let offset = 0;
  let centralLength = 0;
  for (const { path, mode, buffer } of files) {
    const name = Buffer.from(path);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0x0021, 12);
    local.writeUInt32LE(crc32(buffer), 14);
    local.writeUInt32LE(buffer.length, 18);
    local.writeUInt32LE(buffer.length, 22);
    local.writeUInt16LE(name.length, 26);

    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50, 0);
    directory.writeUInt16LE(0x0314, 4);
    local.copy(directory, 6, 4, 30);
    directory.writeUInt32LE((parseInt(mode, 8) << 16) >>> 0, 38);
    directory.writeUInt32LE(offset, 42);
    body.push(local, name, buffer);
    central.push(directory, name);
    offset += local.length + name.length + buffer.length;
    centralLength += directory.length + name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralLength, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...body, ...central, end]);
}

// readJson and readBlob are fixed-origin GitHub methods. The installation
// bearer stays in the authorizer that supplied those methods.
export async function readGitHubBuildSourceArchive({ approvedCommit, lockfileSha256, excludedGitlink = null, readJson, readBlob, signal }) {
  if (typeof approvedCommit !== "string" || !gitId.test(approvedCommit) ||
      typeof lockfileSha256 !== "string" || !/^[a-f0-9]{64}$/.test(lockfileSha256) || signal.aborted) return null;
  const commit = await readJson(`/git/commits/${approvedCommit}`, signal);
  if (commit?.sha !== approvedCommit || typeof commit.tree?.sha !== "string" || !gitId.test(commit.tree.sha)) return null;
  const tree = await readJson(`/git/trees/${commit.tree.sha}?recursive=1`, signal);
  if (tree?.sha !== commit.tree.sha || tree.truncated !== false || !Array.isArray(tree.tree) ||
      tree.tree.length < 1 || tree.tree.length > maxEntries) return null;

  const paths = new Set();
  const files = [];
  let excluded = false;
  let total = 0;
  for (const entry of tree.tree) {
    if (!entry || !safeName(entry.path) || typeof entry.sha !== "string" || !gitId.test(entry.sha)) return null;
    const key = entry.path.toLowerCase();
    if (paths.has(key)) return null;
    paths.add(key);
    if (entry.type === "tree" && entry.mode === "040000") continue;
    if (entry.mode === "160000" && entry.type === "commit" && entry.path === excludedGitlink?.path &&
        entry.sha === excludedGitlink.sha) {
      excluded = true;
      continue;
    }
    if (entry.type !== "blob" || !["100644", "100755"].includes(entry.mode) ||
        !Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > maxFileBytes) return null;
    total += entry.size;
    if (total > maxSourceBytes) return null;
    files.push({ path: entry.path, mode: entry.mode, size: entry.size, sha: entry.sha });
  }
  if ((excludedGitlink !== null && !excluded) ||
      !files.some(file => file.path === "package-lock.json") || !files.some(file => file.path === "package.json") ||
      !verifiedTree(commit.tree.sha, tree.tree)) return null;
  files.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
  for (let i = 0; i < files.length; i += 6) {
    if (signal.aborted) return null;
    const batch = files.slice(i, i + 6);
    const payloads = await Promise.all(batch.map(file => readBlob(`/git/blobs/${file.sha}`, file.size, signal)));
    for (const [index, file] of batch.entries()) {
      const buffer = payloads[index];
      if (!Buffer.isBuffer(buffer) || buffer.length !== file.size || gitBlobSha(buffer) !== file.sha) return null;
      file.buffer = buffer;
    }
  }
  const lockfile = files.find(file => file.path === "package-lock.json");
  if (signal.aborted || sha("sha256", lockfile.buffer) !== lockfileSha256) return null;
  const bytes = zipStored(files);
  return { bytes, sha256: sha("sha256", bytes), bytesLength: bytes.length,
    gitTree: commit.tree.sha, lockfileSha256, fileCount: files.length };
}
