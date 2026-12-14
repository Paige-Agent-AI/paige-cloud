import { copyFile, mkdir, readdir, writeFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";

const [output] = process.argv.slice(2);
if (!output || process.argv.length !== 3) {
  throw new Error("Provide an empty staging directory for the source preparation worker");
}
const target = resolve(output);
await mkdir(target, { recursive: true });
if ((await readdir(target)).length !== 0) throw new Error("Source preparation staging directory must be empty");

const files = [
  "infra/aws/customer-zero/source-admission-worker.mjs",
  "infra/aws/customer-zero/source-admission-worker-runtime.mjs",
  "infra/aws/customer-zero/source-admission-preparation.mjs",
  "infra/aws/customer-zero/verify-protected-source.mjs",
  "owner-view/aws-accounts/source-admission-preparation-client.mjs",
  ["owner-view/aws-accounts/package.json", "package.json"],
  ["owner-view/aws-accounts/package-lock.json", "package-lock.json"],
];
for (const file of files) {
  const [source, path] = Array.isArray(file) ? file : [file, file];
  const destination = resolve(target, path);
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(new URL("../../../" + source, import.meta.url), destination);
}
await writeFile(resolve(target, "index.mjs"),
  'export { handler } from "./infra/aws/customer-zero/source-admission-worker-runtime.mjs";\n', { flag: "wx" });
