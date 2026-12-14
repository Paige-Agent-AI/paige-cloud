import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createHostedApplicationReader } from "./production-hosted-application.mjs";

const hash = value => createHash("sha256").update(value).digest("hex");
const origin = "https://shop.customer.com";
const revision = "a".repeat(64);
const key = "protected/releases/" + revision + "/";
const document = Buffer.from("<!doctype html><main>Retail app</main>");
const index = Buffer.from(JSON.stringify({ revision, files: {
  "index.html": { bytes: document.length, sha256: hash(document), version: "web-object-version" },
} }));

function fixture() {
  const reads = [];
  const files = new Map([[key + "manifest.json", index], [key + "index.html", document]]);
  const handle = createHostedApplicationReader({
    releases: { [origin]: { bucket: "customer-production", revision, manifestVersion: "manifest-version", manifestSha256: hash(index) } },
    async readObject({ signal, ...request }) {
      assert.equal(signal.aborted, false);
      reads.push(request);
      return files.get(request.key);
    }
  });
  return { files, reads, release: (path, method = "GET", requestedOrigin = origin) => handle({ origin: requestedOrigin, path, method }) };
}

test("hosted app serves the selected revision using exact storage object versions", async () => {
  const f = fixture();
  const body = await f.release("/app/index.html");
  assert.equal(Buffer.from(body.body, "base64").toString(), document.toString());
  assert.equal(body.headers["cache-control"], "private, no-store");
  assert.equal((await f.release("/app/index.html", "HEAD")).body, "");
  assert.deepEqual(f.reads.map(({ bucket, key, version }) => [bucket, key, version]), [
    ["customer-production", key + "manifest.json", "manifest-version"],
    ["customer-production", key + "index.html", "web-object-version"],
    ["customer-production", key + "manifest.json", "manifest-version"],
    ["customer-production", key + "index.html", "web-object-version"],
  ]);
});

test("foreign scope and invalid paths cannot access release storage", async () => {
  const f = fixture();
  assert.equal(await f.release("/app/index.html", "GET", "https://other.customer.com"), null);
  assert.equal(await f.release("/app/index.html", "POST"), null);
  assert.equal(await f.release("/app/assets/../manifest.json"), null);
  assert.equal(await f.release("/app/assets/another.html"), null);
  assert.deepEqual(f.reads, []);
});

test("changed manifest or asset bytes fail closed", async () => {
  const f = fixture();
  f.files.set(key + "index.html", Buffer.from("modified"));
  await assert.rejects(f.release("/app/index.html"), /file differs/);
  f.files.set(key + "manifest.json", Buffer.from("{}"));
  await assert.rejects(f.release("/app/index.html"), /manifest differs/);
});
