import { addAbortSignal } from "node:stream";
import { crc32 } from "node:zlib";
import yauzl from "yauzl";

const filePath = /^(?:[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\/)*[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/;

async function readEntry(zip, entry, signal) {
  const input = addAbortSignal(signal, await zip.openReadStreamPromise(entry));
  const chunks = [];
  let length = 0;
  for await (const chunk of input) {
    length += chunk.length;
    if (length > entry.uncompressedSize) throw new Error("Website archive entry exceeds its declared length");
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks, length);
  if (length !== entry.uncompressedSize || crc32(bytes) !== entry.crc32) throw new Error("Website archive entry checksum differs");
  return bytes;
}

// The enrolled build selects its website directory. Read only the signed
// archive's chosen static files, and never extract to the worker filesystem.
export async function readGitHubWebsiteArchive(archive, { outputPrefix = "dist/", files: maxFiles, bytes: maxBytes, commit }, signal) {
  if (!signal || signal.aborted || !(archive instanceof Uint8Array) || !Number.isSafeInteger(maxFiles) || maxFiles < 1 ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 1 || typeof outputPrefix !== "string" ||
      (outputPrefix !== "" && (!outputPrefix.endsWith("/") ||
        filePath.exec(outputPrefix.slice(0, -1))?.[0] !== outputPrefix.slice(0, -1)))) return null;
  let zip;
  try {
    zip = await yauzl.fromBufferPromise(Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength), { strictFileNames: true });
    if (zip.entryCount > maxFiles + 128) return null;
    const files = [];
    const paths = new Set();
    let bytes = 0;
    let sourceMarker = false;
    for await (const entry of zip.eachEntry()) {
      if (signal.aborted) return null;
      if (entry.fileName === "SOURCE_SHA") {
        if (sourceMarker || ![40, 41].includes(entry.uncompressedSize)) return null;
        const marker = (await readEntry(zip, entry, signal)).toString("utf8");
        if (marker !== commit && marker !== commit + "\n") return null;
        sourceMarker = true;
        continue;
      }
      if (!entry.fileName.startsWith(outputPrefix) || entry.fileName.endsWith("/")) continue;
      const path = entry.fileName.slice(outputPrefix.length);
      const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
      if (filePath.exec(path)?.[0] !== path || path.length > 512 || path.endsWith(".") || paths.has(path.toLowerCase()) ||
          (mode && mode !== 0o100000) || files.length >= maxFiles || !Number.isSafeInteger(entry.uncompressedSize) ||
          entry.uncompressedSize < 0 || entry.uncompressedSize > maxBytes - bytes) return null;
      paths.add(path.toLowerCase());
      const content = await readEntry(zip, entry, signal);
      bytes += content.length;
      files.push({ path, bytes: content });
    }
    return !signal.aborted && files.some(file => file.path === "index.html") ? files : null;
  } catch {
    return null;
  } finally {
    zip?.close();
  }
}
