import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { createGitHubWebsitePackageReader } from "./github-website-package.mjs";
import { createGitHubWebsiteOidcVerifier, githubWebsiteReleaseAudience } from "./github-website-oidc.mjs";

const now = Date.parse("2026-12-13T00:00:02.000Z");
const archive = Buffer.from("fixture archive");
const checksum = createHash("sha256").update(archive).digest("hex");
const files = [{ path: "index.html", bytes: Buffer.from("<h1>Fixture</h1>") }];
const issuer = "https://token.actions.githubusercontent.com";
const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...pair.publicKey.export({ format: "jwk" }), kid: "fixture-key", alg: "RS256", use: "sig" };

function fixture({ repo, repoId, ownerId, branch, path, app, org }) {
  const scope = { organization: org, project: "web", application: app, environment: "production" };
  const source = { repositoryId: repoId, ref: `refs/heads/${branch}`, commit: "b".repeat(40), workflowId: "79", runId: "41", runAttempt: "2" };
  const artifact = { id: "182", sha256: checksum };
  const policy = { ...source, status: "current", repository: repo, repositoryOwnerId: ownerId, workflowPath: path,
    scope, bindingId: "f2b32db7-e331-4681-9181-476e76ff70c5", validUntil: "2026-12-13T00:02:00.000Z",
    limits: { archiveBytes: 4096, bytes: 4096, files: 2 }, artifacts: { site: { id: artifact.id, digest: "sha256:" + checksum } },
    subject: `repo:${repo}:ref:${source.ref}`,
    signer: { repository: "ServiceOwner/Publishing", path: ".github/workflows/record.yml", commit: "a".repeat(40) },
    artifactId: artifact.id, artifactSha256: checksum,
  };
  const before = Math.floor(now / 1000) - 2;
  const claims = { iss: issuer, aud: githubWebsiteReleaseAudience(policy), sub: policy.subject, iat: before, nbf: before,
    exp: before + 300, jti: "fixture-token", repository: repo, repository_id: repoId, repository_owner_id: ownerId,
    ref: source.ref, ref_type: "branch", sha: source.commit, event_name: "push", run_id: source.runId, run_attempt: "2",
    workflow_sha: source.commit, workflow_ref: `${repo}/${path}@${source.ref}`, repository_visibility: "private",
    job_workflow_sha: policy.signer.commit, job_workflow_ref: `${policy.signer.repository}/${policy.signer.path}@${policy.signer.commit}`,
  };
  const run = { id: 41, run_attempt: 2, workflow_id: 79, path, head_sha: source.commit, head_branch: branch,
    event: "push", status: "completed", conclusion: "success", repository: { id: Number(repoId) }, head_repository: { id: Number(repoId) } };
  const metadata = { id: 182, expired: false, digest: "sha256:" + checksum, size_in_bytes: archive.byteLength,
    workflow_run: { id: 41, head_sha: source.commit, head_branch: branch, repository_id: Number(repoId), head_repository_id: Number(repoId) } };
  return { policy, source, artifact, claims, run, metadata };
}

function jwt(claims) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const message = `${encode({ typ: "JWT", alg: "RS256", kid: jwk.kid })}.${encode(claims)}`;
  return `${message}.${sign("RSA-SHA256", Buffer.from(message), pair.privateKey).toString("base64url")}`;
}

const fixtures = [
  fixture({ repo: "Cedar-Labs/customer-web", repoId: "1861", ownerId: "781", branch: "live", path: ".github/workflows/web.yml",
    app: "cedar", org: "ae4cce9f-7272-4d86-86e7-ed55f048134e" }),
  fixture({ repo: "independent-maker/portfolio", repoId: "9413", ownerId: "7328", branch: "release/live", path: ".github/workflows/build.yaml",
    app: "portfolio", org: "df042e08-2a91-4fa0-a9ed-39d334235e67" }),
];

const verifier = createGitHubWebsiteOidcVerifier({
  clock: () => now,
  async readKeys(url) {
    assert.equal(url, issuer + "/.well-known/jwks");
    return { keys: [jwk] };
  },
});

test("two independent GitHub accounts can verify site-only production uploads with their own branches and workflows", async () => {
  for (const f of fixtures) {
    const observed = [];
    const read = createGitHubWebsitePackageReader({ clock: () => now,
      async readPolicy() { return f.policy; },
      async openEvidenceReader(policy) {
        assert.equal(policy, f.policy);
        return Object.assign(async url => {
          assert.ok(url.startsWith(`https://api.github.com/repos/${f.policy.repository}/`));
          observed.push(url);
          return Response.json(url.endsWith("/attempts/2") ? f.run : f.metadata);
        }, { async readArtifact(id, size) { assert.deepEqual([id, size], [f.artifact.id, archive.length]); return archive; } });
      },
      verifyAttemptUpload: (policy, signal) => verifier(jwt(f.claims), policy, signal),
      async unpackWebsite(input, limits) {
        assert.deepEqual(input, archive);
        assert.equal(limits.commit, f.source.commit);
        return files;
      },
    });
    assert.deepEqual(await read(f.source, f.artifact, AbortSignal.timeout(1000)), { source: f.source, artifact: f.artifact, files });
    assert.equal(observed.length, 2);
  }
});

test("a private upload's token cannot be reused for another workspace, digest, repository, attempt or reusable workflow", async () => {
  const [first, second] = fixtures;
  const signal = AbortSignal.timeout(3000);
  const token = jwt(first.claims);
  assert.equal((await verifier(token, first.policy, signal)).status, "verified");
  for (const policy of [second.policy, { ...first.policy, artifactId: "184" }, { ...first.policy, artifactSha256: "2".repeat(64) },
    { ...first.policy, scope: second.policy.scope }, { ...first.policy, runAttempt: "3" }, { ...first.policy, validUntil: new Date(now).toISOString() }]) {
    assert.equal(await verifier(token, policy, signal), null);
  }
  for (const claims of [{ ...first.claims, event_name: "pull_request" }, { ...first.claims, iat: first.claims.exp },
    { ...first.claims, exp: Math.floor(now / 1000) }, { ...first.claims, job_workflow_sha: "f".repeat(40) },
    { ...first.claims, job_workflow_ref: "Another/Publisher/.github/workflows/record.yml@refs/heads/main" }]) {
    assert.equal(await verifier(jwt(claims), first.policy, signal), null);
  }
  const tampered = token.split(".");
  tampered[1] = Buffer.from(JSON.stringify({ ...first.claims, repository: "Bad/Modified" })).toString("base64url");
  assert.equal(await verifier(tampered.join("."), first.policy, signal), null);
});

test("only the approved attempt, scope and previously signed content may reach archive interpretation", async () => {
  const [f, foreign] = fixtures;
  const signal = AbortSignal.timeout(3000);
  let run = f.run;
  let attested = await verifier(jwt(f.claims), f.policy, signal);
  let downloads = 0;
  const read = createGitHubWebsitePackageReader({ clock: () => now,
    async readPolicy() { return f.policy; },
    async openEvidenceReader() {
      return Object.assign(async url => Response.json(url.endsWith("/attempts/2") ? run : f.metadata), {
        async readArtifact() { downloads++; return Buffer.alloc(archive.length); },
      });
    },
    async verifyAttemptUpload() { return attested; },
    async unpackWebsite() { assert.fail("Unverified content reached the archive reader"); },
  });
  run = { ...f.run, run_attempt: 1 };
  assert.equal(await read(f.source, f.artifact, signal), null);
  run = f.run;
  attested = { ...attested, scope: foreign.policy.scope };
  assert.equal(await read(f.source, f.artifact, signal), null);
  assert.equal(downloads, 0);
  attested = { ...attested, scope: f.policy.scope };
  assert.equal(await read(f.source, f.artifact, signal), null);
  assert.equal(downloads, 1);
});
