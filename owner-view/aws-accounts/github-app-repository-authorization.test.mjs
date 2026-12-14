import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import test from "node:test";
import { createGitHubAppDeliveryRecovery, createGitHubAppInstallationLookup, createGitHubAppRepositoryAuthorization } from "./github-app-repository-authorization.mjs";

const id = "6153464";
const clientId = "Iv1.fixture-client";
const time = Date.parse("2026-12-10T16:30:00Z");
const binding = { installationId: "42", repositoryId: "291", repository: "Example/Project" };
const accessToken = "ghs_6153464_fixture.token.signature";
const permissions = { contents: "read", metadata: "read" };
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const privateKey = keys.privateKey.export({ format: "pem", type: "pkcs8" });

function fixture({ installation = {}, token = {}, repository = {}, total = 1, installedStatus = 200,
  branch = {}, branchStatus = 200, branchDelay = 0, repositoryDelay = 0, readSource } = {}) {
  const paths = [];
  let now = time;
  const read = createGitHubAppRepositoryAuthorization({ appId: id, clientId, privateKey, clock: () => now,
    async fetcher(url, options) {
      const path = new URL(url);
      assert.equal(path.origin, "https://api.github.com");
      paths.push(path.pathname);
      assert.equal(options.redirect, "error");
      assert.equal(options.headers["x-github-api-version"], "2026-03-10");
      if (path.pathname === "/installation/repositories") {
        assert.equal(options.headers.authorization, "Bearer " + accessToken);
        now += repositoryDelay;
        return Response.json({ total_count: total,
          repositories: [{ id: 291, full_name: "example/project", archived: false, disabled: false, ...repository }] });
      }
      if (path.pathname === "/repos/Example/Project/git/ref/heads/release/preview") {
        assert.equal(options.method, "GET");
        assert.equal(options.headers.authorization, "Bearer " + accessToken);
        now += branchDelay;
        return Response.json({ ref: "refs/heads/release/preview",
          object: { type: "commit", sha: "a".repeat(40) }, ...branch }, { status: branchStatus });
      }
      if (readSource && /^\/repos\/Example\/Project\/git\/(?:commits|trees|blobs)\//.test(path.pathname)) {
        assert.equal(options.method, "GET");
        assert.equal(options.headers.authorization, "Bearer " + accessToken);
        return readSource(path, options);
      }
      const jwt = options.headers.authorization.slice("Bearer ".length);
      const [header, claims, signature] = jwt.split(".");
      assert.deepEqual(JSON.parse(Buffer.from(header, "base64url").toString()), { alg: "RS256", typ: "JWT" });
      assert.deepEqual(JSON.parse(Buffer.from(claims, "base64url").toString()), {
        iat: time / 1000 - 60, exp: time / 1000 + 480, iss: clientId,
      });
      assert.ok(verify("RSA-SHA256", Buffer.from(header + "." + claims), keys.publicKey, Buffer.from(signature, "base64url")));
      if (path.pathname === "/repos/Example/Project/installation") {
        return Response.json({ id: 42, app_id: Number(id), suspended_at: null, repository_selection: "selected",
          permissions, ...installation }, { status: installedStatus });
      }
      assert.equal(path.pathname, "/app/installations/42/access_tokens");
      assert.equal(options.method, "POST");
      assert.deepEqual(JSON.parse(options.body), { repository_ids: [291], permissions });
      return Response.json({ token: accessToken, expires_at: new Date(time + 3_600_000).toISOString(), permissions, ...token }, { status: 201 });
    },
  });
  return { paths, read };
}

test("App provider read mints only an exact repository Contents-read token and returns no credential", async () => {
  const { read, paths } = fixture();
  assert.deepEqual(await read(binding), { status: "authorized", installationId: "42", repositoryId: "291", repository: "example/project" });
  assert.deepEqual(paths, ["/repos/Example/Project/installation", "/app/installations/42/access_tokens", "/installation/repositories"]);
});

test("Connect branch reads only the selected branch under the exact repository installation credential", async () => {
  const { read, paths } = fixture();
  assert.deepEqual(await read({ ...binding, ref: "refs/heads/release/preview" }), {
    status: "authorized", installationId: "42", repositoryId: "291", repository: "example/project",
    ref: "refs/heads/release/preview", commit: "a".repeat(40), providerValidUntil: new Date(time + 4_000).toISOString(),
  });
  assert.equal(paths.at(-1), "/repos/Example/Project/git/ref/heads/release/preview");
});

test("approved build source uses the same repository-scoped token and retains no bearer", async () => {
  const gitHash = (type, bytes) => createHash("sha1").update(`${type} ${bytes.length}\0`).update(bytes).digest("hex");
  const lock = Buffer.from("lock fixture");
  const files = [["package-lock.json", lock], ["package.json", Buffer.from("{}")]];
  const tree = files.map(([path, body]) => ({ path, mode: "100644", type: "blob",
    sha: gitHash("blob", body), size: body.length }));
  const treeSha = gitHash("tree", Buffer.concat(tree.flatMap(entry =>
    [Buffer.from(`100644 ${entry.path}\0`), Buffer.from(entry.sha, "hex")])));
  const approved = { commit: "a".repeat(40), lockfileSha256: createHash("sha256").update(lock).digest("hex") };
  const selected = { ...binding, ref: "refs/heads/release/preview" };
  const { read, paths } = fixture({
    readSource(path, opts) {
      if (path.pathname.endsWith("/commits/" + approved.commit)) return Response.json({ sha: approved.commit, tree: { sha: treeSha } });
      if (path.pathname.endsWith("/trees/" + treeSha)) return Response.json({ sha: treeSha, truncated: false, tree });
      const index = tree.findIndex(entry => path.pathname.endsWith("/blobs/" + entry.sha));
      assert.ok(index >= 0);
      assert.equal(opts.headers.accept, "application/vnd.github.raw+json");
      return new Response(files[index][1]);
    },
  });
  const result = await read.readApprovedSource(selected, approved);
  assert.equal(result.status, "authorized");
  assert.equal(result.archive.fileCount, 2);
  assert.equal(result.archive.gitTree, treeSha);
  assert.equal(paths.filter(path => path.includes("/access_tokens")).length, 1);
  assert.equal(Object.values(result).includes(accessToken), false);
  const drift = fixture({ readSource: () => assert.fail("Unapproved commit reached the archive reader") });
  assert.deepEqual(await drift.read.readApprovedSource(selected, { ...approved, commit: "b".repeat(40) }), { status: "ineligible" });
});

test("Connect branch proof is bounded by the existing request window and the narrower credential expiry", async () => {
  const ref = "refs/heads/release/preview";
  const before = fixture({ branchDelay: 3_999 });
  assert.equal((await before.read({ ...binding, ref })).providerValidUntil, new Date(time + 4_000).toISOString());
  const atDeadline = fixture({ branchDelay: 4_000 });
  assert.deepEqual(await atDeadline.read({ ...binding, ref }, new AbortController().signal), { status: "unavailable" });
  const spentOnRepositoryCheck = fixture({ repositoryDelay: 4_000 });
  assert.deepEqual(await spentOnRepositoryCheck.read({ ...binding, ref }), { status: "unavailable" });
  assert.equal(spentOnRepositoryCheck.paths.length, 3);
  const shortCredential = fixture({ token: { expires_at: new Date(time + 2_500).toISOString() } });
  assert.equal((await shortCredential.read({ ...binding, ref })).providerValidUntil, new Date(time + 2_500).toISOString());
});

test("Connect branch withholds wrong ref, non-commit, deleted and expired replies", async () => {
  const ref = "refs/heads/release/preview";
  for (const config of [
    { branch: { ref: "refs/heads/main" } },
    { branch: { object: { type: "tag", sha: "a".repeat(40) } } },
    { branch: { object: { type: "commit", sha: "0".repeat(40) } } },
    { branchStatus: 404 },
    { branchDelay: 3_600_000 },
  ]) {
    const { read, paths } = fixture(config);
    assert.deepEqual(await read({ ...binding, ref }), { status: "unavailable" });
    assert.equal(paths.length, 4);
  }
  const { read, paths } = fixture();
  for (const invalid of ["refs/tags/release", "refs/heads/feature/../release", "refs/heads/release/-other", "refs/heads/release//preview"]) {
    assert.deepEqual(await read({ ...binding, ref: invalid }), { status: "unavailable" });
  }
  assert.deepEqual(paths, []);
});

test("suspension, wrong installation, API denial and permission drift never mint a token", async () => {
  for (const [options, expected] of [[{ installation: { suspended_at: new Date(time).toISOString() } }, "ineligible"],
    [{ installation: { id: 43 } }, "unavailable"], [{ installation: { app_id: 6153465 } }, "unavailable"],
    [{ installation: { repository_selection: "all" } }, "ineligible"],
    [{ installation: { repository_selection: undefined } }, "unavailable"],
    [{ installedStatus: 403 }, "unavailable"], [{ installedStatus: 404 }, "unavailable"],
    [{ installation: { permissions: { ...permissions, administration: "read" } } }, "unavailable"]]) {
    const { read, paths } = fixture(options);
    assert.equal((await read(binding)).status, expected);
    assert.equal(paths.length, 1);
  }
});

test("expired, broad, foreign and archived access never produce a current repository proof", async () => {
  const cases = [[{ token: { expires_at: new Date(time).toISOString() } }, "unavailable", 2],
    [{ token: { permissions: { ...permissions, contents: "write" } } }, "unavailable", 2],
    [{ total: 2 }, "unavailable", 3], [{ repository: { id: 292 } }, "unavailable", 3],
    [{ repository: { full_name: "other/project" } }, "unavailable", 3], [{ repository: { archived: true } }, "ineligible", 3]];
  for (const [options, expected, count] of cases) {
    const { read, paths } = fixture(options);
    assert.deepEqual(await read(binding), { status: expected });
    assert.equal(paths.length, count);
  }
  const { read, paths } = fixture();
  assert.deepEqual(await read({ ...binding, repositoryId: "9007199254740992" }), { status: "unavailable" });
  assert.deepEqual(await read(binding, AbortSignal.abort()), { status: "unavailable" });
  assert.equal(paths.length, 0);
});

const webhookUrl = "https://cloud.example.test/api/cloud/v1/delivery/github/webhook";
const deliveryId = "30000000-0000-4000-8000-000000000003";
const recoveryInput = { providerDeliveryId: "981", deliveryId, installationId: "42", repositoryId: "291", type: "push" };

function recoveryFixture({ provider = {}, submitStatus = 202, loseResponse = false, allowClaim = true, allowSettle = true,
  allowProductionWorkflowRuns = false,
  allowCurrent = true, advanceAfterClaim = 0, advanceOnRecheck = 0 } = {}) {
  const calls = [];
  let claimed = false;
  let now = time;
  const recover = createGitHubAppDeliveryRecovery({ clientId, privateKey, webhookUrl, clock: () => now, allowProductionWorkflowRuns,
    async claim(input) {
      calls.push(["claim", input]);
      if (claimed || !allowClaim) return null;
      claimed = true;
      now += advanceAfterClaim;
      return { claimId: "original-recovery-receipt", deliveryId: input.deliveryId };
    },
    async claimIsCurrent(input) {
      calls.push(["recheck", input]);
      now += advanceOnRecheck;
      return allowCurrent;
    },
    async settle(input) { calls.push(["settle", input]); return allowSettle; },
    async fetcher(url, options) {
      assert.match(options.headers.authorization, /^Bearer [^.]+\.[^.]+\.[^.]+$/);
      calls.push([options.method, url]);
      if (url.endsWith("/attempts")) {
        if (loseResponse) throw new Error("lost provider response");
        return new Response(null, { status: submitStatus });
      }
      return Response.json({ id: 981, guid: deliveryId, installation_id: 42, repository_id: 291, event: "push",
        url: webhookUrl, delivered_at: new Date(time - 1000).toISOString(), status_code: 503, status: "Service Unavailable", ...provider });
    },
  });
  return { recover, calls };
}

test("missed delivery uses an original durable claim and requests only the matching provider redelivery", async () => {
  const { recover, calls } = recoveryFixture();
  assert.deepEqual(await recover({ ...recoveryInput, ignoredUntrustedInput: "not forwarded" }), { status: "requested" });
  assert.deepEqual(calls, [
    ["GET", "https://api.github.com/app/hook/deliveries/981"],
    ["claim", { ...recoveryInput, before: time - 1000 + 3 * 24 * 3600_000, notBefore: time - 1000 }],
    ["recheck", { ...recoveryInput, before: time - 1000 + 3 * 24 * 3600_000, notBefore: time - 1000, claimId: "original-recovery-receipt" }],
    ["POST", "https://api.github.com/app/hook/deliveries/981/attempts"],
    ["settle", { claimId: "original-recovery-receipt", deliveryId, status: "requested" }],
  ]);
  assert.deepEqual(await recover(recoveryInput), { status: "unavailable" });
  assert.equal(calls.filter(([kind]) => kind === "POST").length, 1);
});

test("lifecycle withdrawal can recover a missed provider notification without triggering a build", async () => {
  const { recover, calls } = recoveryFixture({ provider: { event: "installation", repository_id: null, status_code: 0 } });
  const withdrawal = { ...recoveryInput, type: "installation", repositoryId: null };
  assert.deepEqual(await recover(withdrawal), { status: "requested" });
  assert.deepEqual(calls[1], ["claim", { ...withdrawal, before: time - 1000 + 3 * 24 * 3600_000, notBefore: time - 1000 }]);
  assert.equal(calls.filter(([kind]) => kind === "POST").length, 1);
});

test("a throttled lifecycle delivery respects cooldown or Retry-After before it can claim and retry", async () => {
  const withdrawal = { ...recoveryInput, type: "installation", repositoryId: null };
  const throttled = { event: "installation", repository_id: null, status_code: 429, status: "Too Many Requests" };
  const defaultWait = recoveryFixture({ provider: throttled });
  assert.deepEqual(await defaultWait.recover(withdrawal), { status: "deferred", retryAt: time + 59_000 });
  assert.deepEqual(defaultWait.calls.map(([kind]) => kind), ["GET"]);
  const relative = { ...throttled, response: { headers: { "Retry-After": "120" } } };
  const providerWait = recoveryFixture({ provider: { ...relative, duration: 2.4 } });
  assert.deepEqual(await providerWait.recover(withdrawal), { status: "deferred", retryAt: time + 122_400 });
  assert.deepEqual(providerWait.calls.map(([kind]) => kind), ["GET"]);
  const oldBoundary = recoveryFixture({ provider: { ...relative, duration: 2.4, delivered_at: new Date(time - 120_000).toISOString() } });
  assert.deepEqual(await oldBoundary.recover(withdrawal), { status: "deferred", retryAt: time + 3400 });
  assert.deepEqual(oldBoundary.calls.map(([kind]) => kind), ["GET"]);
  for (const duration of [undefined, -1, "2.4"]) {
    const unknown = recoveryFixture({ provider: { ...relative, duration } });
    assert.deepEqual(await unknown.recover(withdrawal), { status: "unavailable" });
    assert.deepEqual(unknown.calls.map(([kind]) => kind), ["GET"]);
  }
  const absoluteAt = time + 75_000;
  const absolute = recoveryFixture({ provider: { ...throttled, response: { headers: { "Retry-After": new Date(absoluteAt).toUTCString() } } } });
  assert.deepEqual(await absolute.recover(withdrawal), { status: "deferred", retryAt: absoluteAt });
  assert.deepEqual(absolute.calls.map(([kind]) => kind), ["GET"]);
  const ready = recoveryFixture({ provider: { ...throttled, delivered_at: new Date(time - 70_000).toISOString() } });
  assert.deepEqual(await ready.recover(withdrawal), { status: "requested" });
  assert.equal(ready.calls.filter(([kind]) => kind === "POST").length, 1);
  assert.equal(ready.calls[1][1].notBefore, time - 10_000);
});

test("deadline crossing and withdrawal after a durable claim settle as known unsent without provider POST", async () => {
  const provider = { delivered_at: new Date(time - 3 * 24 * 3600_000 + 1).toISOString() };
  for (const options of [{ advanceAfterClaim: 2 }, { advanceOnRecheck: 2 }, { allowCurrent: false }]) {
    const { recover, calls } = recoveryFixture({ provider, ...options });
    assert.deepEqual(await recover(recoveryInput), { status: "not_sent" });
    assert.equal(calls.some(([kind]) => kind === "POST"), false);
    assert.deepEqual(calls.at(-1), ["settle", { claimId: "original-recovery-receipt", deliveryId, status: "not_sent" }]);
  }
});

test("foreign, delivered, unclaimed and ambiguous recovery attempts never get a second provider request", async () => {
  for (const provider of [{ repository_id: 292 }, { url: "https://other.example.test/api/cloud/v1/delivery/github/webhook" },
    { status_code: 202, status: "OK" }, { status_code: 403 }, { delivered_at: new Date(time - 4 * 24 * 3600_000).toISOString() }]) {
    const { recover, calls } = recoveryFixture({ provider });
    await recover(recoveryInput);
    assert.equal(calls.length, 1);
  }
  const denied = recoveryFixture({ allowClaim: false });
  assert.deepEqual(await denied.recover(recoveryInput), { status: "unavailable" });
  assert.deepEqual(denied.calls.map(([kind]) => kind), ["GET", "claim"]);
  for (const options of [{ loseResponse: true }, { allowSettle: false }, { submitStatus: 503 }]) {
    const { recover, calls } = recoveryFixture(options);
    assert.deepEqual(await recover(recoveryInput), { status: "outcome_unknown" });
    assert.deepEqual(await recover(recoveryInput), { status: "unavailable" });
    assert.equal(calls.filter(([kind]) => kind === "POST").length, 1);
  }
});

test("production CI recovery uses the original one-use claim for the exact provider run", async () => {
  const sourceRun = { ref: "refs/heads/release", commit: "a".repeat(40), workflowId: "13", runId: "15", runAttempt: "2" };
  const request = { ...recoveryInput, type: "workflow_run", sourceRun };
  const payload = { action: "completed", installation: { id: 42 }, repository: { id: 291 }, workflow: { id: 13 },
    workflow_run: { id: 15, workflow_id: 13, run_attempt: 2, head_branch: "release", head_sha: sourceRun.commit,
      event: "push", status: "completed", conclusion: "success", repository: { id: 291 }, head_repository: { id: 291 } } };
  const provider = { event: "workflow_run", action: "completed", request: { payload } };
  const dormant = recoveryFixture({ provider });
  assert.deepEqual(await dormant.recover(request), { status: "unavailable" });
  assert.deepEqual(dormant.calls, []);
  const allowed = recoveryFixture({ provider, allowProductionWorkflowRuns: true });
  assert.deepEqual(await allowed.recover(request), { status: "requested" });
  assert.deepEqual(allowed.calls[1][1].sourceRun, sourceRun);
  assert.deepEqual(await allowed.recover(request), { status: "unavailable" });
  assert.equal(allowed.calls.filter(([kind]) => kind === "POST").length, 1);
  for (const replacement of [{ run_attempt: 3 }, { workflow_id: 18 }, { head_sha: "b".repeat(40) },
    { head_branch: "old" }, { head_repository: { id: 292 } }, { conclusion: "failure" }]) {
    const altered = { ...provider, request: { payload: { ...payload, workflow_run: { ...payload.workflow_run, ...replacement } } } };
    const denied = recoveryFixture({ provider: altered, allowProductionWorkflowRuns: true });
    assert.deepEqual(await denied.recover(request), { status: "unavailable" });
    assert.deepEqual(denied.calls.map(([kind]) => kind), ["GET"]);
  }
});

test("installation lookup returns only the enrolled App installation for one repository", async () => {
  const requests = [];
  const lookup = createGitHubAppInstallationLookup({ appId: id, clientId, privateKey, clock: () => time,
    async fetcher(url, options) {
      const parsed = new URL(url);
      requests.push(parsed.pathname);
      assert.equal(parsed.origin, "https://api.github.com");
      assert.equal(options.method, "GET");
      assert.match(options.headers.authorization, /^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
      return Response.json({ id: 42, app_id: Number(id), suspended_at: null });
    } });
  assert.equal(await lookup("Example/Project", AbortSignal.timeout(1_000)), "42");
  assert.deepEqual(requests, ["/repos/Example/Project/installation"]);
  for (const denied of [null, AbortSignal.aborted]) {
    assert.equal(await lookup("Example/Project", denied), null);
  }
  assert.equal(await lookup("Example/../Project", AbortSignal.timeout(1_000)), null);
  const foreign = createGitHubAppInstallationLookup({ appId: id, clientId, privateKey,
    async fetcher() { return Response.json({ id: 42, app_id: 1, suspended_at: null }); } });
  assert.equal(await foreign("Example/Project", AbortSignal.timeout(1_000)), null);
  const suspended = createGitHubAppInstallationLookup({ appId: id, clientId, privateKey,
    async fetcher() { return Response.json({ id: 42, app_id: Number(id), suspended_at: "2026-12-14T00:00:00Z" }); } });
  assert.equal(await suspended("Example/Project", AbortSignal.timeout(1_000)), null);
});
