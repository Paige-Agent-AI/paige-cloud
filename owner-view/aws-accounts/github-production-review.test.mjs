import assert from "node:assert/strict";
import { createHash, createHmac, generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { createGitHubProductionReview } from "./github-production-review.mjs";
import { createGitHubProductionDeploymentWorker, createProductionDeploymentClient } from "./production-deployment-worker.mjs";
import { createGitHubDeploymentEvents } from "./github-deployment-events.mjs";
import { createGitHubProductionRunIngress } from "./github-production-run-ingress.mjs";
import { createGitHubAppProductionEvidenceReader } from "./github-app-repository-authorization.mjs";
import { createManagedGitHubReleaseApp } from "./github-release-evidence-aws.mjs";
import { createGitHubCompletedRunPolicy } from "./github-production-completed-run-policy.mjs";

const commit = "a".repeat(40);
const pullHead = "b".repeat(40);
const reviewedTree = "d".repeat(40);
const now = "2026-12-13T00:00:00.000Z";
const mergedAt = "2026-12-12T23:00:00Z";
const workflowPath = ".github/workflows/ci.yml";
const workflow = Buffer.from("name: CI\non: push\n");
const repository = { id: 12, full_name: "Example/Product" };
const review = { id: 23, state: "APPROVED", user: { id: 41 }, commit_id: pullHead,
  submitted_at: "2026-12-12T22:50:00Z" };

function setup() {
  const selection = { actor: "0b09f496-2f7b-434e-b4d6-be458e8ddeeb", reviewId: "68f13fc3-e821-4d4d-8fef-8821be15a527",
    scope: { organization: "eb69536b-384c-40f1-a34e-581d64a2697b", project: "product", application: "app", environment: "production" } };
  const policy = { ...selection, status: "current", operationId: "7ffa6eaf-39c3-5dac-b3c8-af31a68c9a1b",
    bindingId: "ab4c1180-f992-4044-bcd2-74fd94fd376d", repository: repository.full_name, repositoryId: "12",
    installationId: "17", ref: "refs/heads/main", commit, validUntil: "2026-12-13T00:01:00.000Z",
    pullNumber: "20", reviewerId: "41", requesterGitHubId: "42", approvalId: "23", workflowPath,
    workflowSha256: createHash("sha256").update(workflow).digest("hex"), workflowId: "13", runId: "15", runAttempt: "2" };
  const state = { pull: { number: 20, merged: true, merge_commit_sha: commit, merged_at: mergedAt,
    base: { ref: "main", repo: { ...repository } }, head: { sha: pullHead }, user: { id: 43 } }, reviews: [{ ...review }],
    run: { id: 15, run_attempt: 2, workflow_id: 13, path: workflowPath, status: "completed", conclusion: "success",
      event: "push", head_sha: commit, head_branch: "main", repository: { ...repository }, head_repository: { ...repository },
      run_started_at: "2026-12-12T23:01:00Z" },
    workflow: { path: workflowPath, type: "file", encoding: "base64", content: workflow.toString("base64") },
    gitCommit: { sha: commit, tree: { sha: reviewedTree } }, now };
  const calls = [];
  const ports = { clock: () => Date.parse(state.now), readDecision: async () => policy,
    async requestEvidence(url, options) {
      assert.equal(options.redirect, "error");
      const { pathname, search, origin } = new URL(url);
      assert.equal(origin, "https://api.github.com");
      assert.ok(pathname.startsWith("/repos/Example/Product/"));
      const path = pathname.slice("/repos/Example/Product".length);
      calls.push(path);
      if (path === "/pulls/20") return Response.json(state.pull);
      if (path === "/actions/runs/15") return Response.json(state.run);
      if (path === `/git/commits/${commit}`) return Response.json(state.gitCommit);
      if (path === `/contents/${workflowPath}`) {
        assert.equal(search, `?ref=${commit}`);
        return Response.json(state.workflow);
      }
      assert.equal(path, "/pulls/20/reviews");
      assert.equal(search, "?per_page=100&page=1");
      return Response.json(state.reviews, { headers: state.link && { link: state.link } });
    },
  };
  return { read: createGitHubProductionReview(ports), ports, state, policy, selection, calls };
}

test("retains separate exact approval and post-merge CI evidence for the production Work", async () => {
  const f = setup();
  const result = await f.read(f.selection);
  assert.equal(result.commit, commit);
  assert.equal(result.operationId, f.policy.operationId);
  assert.match(result.reviewEvidenceSha256, /^[a-f0-9]{64}$/);
  assert.match(result.ciEvidenceSha256, /^[a-f0-9]{64}$/);
  assert.notEqual(result.reviewEvidenceSha256, result.ciEvidenceSha256);
  assert.deepEqual(await f.read(f.selection), result);
  f.policy.evidenceInstallationId = "18";
  f.policy.decisionPin = { grantId: "1e58088a-401c-4ee2-a26d-054eeb528273", generation: "2",
    fundingReservationId: "3f6c0702-fa30-4b92-8f13-844788d9853c",
    accountsMembershipRevision: "d8ff3ab0-5e6d-4ba7-a26e-b0924033f3e7",
    accountsProjectGrantRevision: "9864f01c-22b4-465e-9274-a93fbb83d464", reviewUntil: f.policy.validUntil };
  const pinned = await f.read(f.selection);
  assert.equal(pinned.verifiedDecision.grantId, f.policy.decisionPin.grantId);
  assert.equal(pinned.verifiedDecision.approval.evidence.reviewerId, f.policy.reviewerId);
  assert.equal(pinned.verifiedDecision.approval.evidence.workflowSha256, f.policy.workflowSha256);
  assert.equal(pinned.verifiedDecision.approval.fundingReservationId, f.policy.decisionPin.fundingReservationId);
});

test("a trusted independent agent review needs no GitHub approval or write seat", async () => {
  const f = setup();
  Object.assign(f.policy, { reviewMode: "agent", reviewedHead: pullHead, reviewedTree, agentReviewSha256: "c".repeat(64) });
  delete f.policy.reviewerId;
  delete f.policy.requesterGitHubId;
  delete f.policy.approvalId;
  f.state.reviews = [];
  const request = { ...f.selection, operationId: f.policy.operationId, bindingId: f.policy.bindingId,
    repositoryId: "12", ref: "refs/heads/main", pullNumber: "20", head: pullHead, commit, workflowPath,
    workflowSha256: f.policy.workflowSha256, workflowId: "13", runId: "15", runAttempt: "2" };
  const receipt = { ...request, status: "verified", sha256: f.policy.agentReviewSha256, tree: reviewedTree,
    finalReviewedAt: "2026-12-12T22:59:00Z" };
  let result = receipt;
  const read = createGitHubProductionReview({ ...f.ports, async readAgentReviewEvidence(actual) {
    assert.deepEqual(actual, request);
    assert.ok(Object.isFrozen(actual) && Object.isFrozen(actual.scope));
    return result;
  } });
  assert.equal(await f.read(f.selection), null);
  f.policy.independentReview = { head: pullHead, tree: reviewedTree, sha256: receipt.sha256,
    finalReviewedAt: receipt.finalReviewedAt };
  assert.equal((await f.read(f.selection)).reviewEvidenceSha256, receipt.sha256);
  f.policy.independentReview = { ...f.policy.independentReview, head: "e".repeat(40) };
  assert.equal(await f.read(f.selection), null);
  f.state.pull.merged_at = "2026-12-12T23:00:00.000003Z";
  for (const finalReviewedAt of ["2026-12-12T23:00:00.000003Z", "2026-12-12T23:00:00.000004Z"]) {
    f.policy.independentReview = { head: pullHead, tree: reviewedTree, sha256: receipt.sha256, finalReviewedAt };
    assert.equal(await f.read(f.selection), null);
  }
  f.policy.independentReview.finalReviewedAt = "2026-12-12T23:00:00.000002Z";
  assert.equal((await f.read(f.selection)).reviewEvidenceSha256, receipt.sha256);
  assert.equal((await read(f.selection)).reviewEvidenceSha256, f.policy.agentReviewSha256);
  assert.equal(f.calls.includes("/pulls/20/reviews"), false);
  for (const differences of [{ commit: "e".repeat(40) }, { runAttempt: "1" }, { workflowId: "14" }, { operationId: null },
    { scope: { ...request.scope, project: "other" } }, { finalReviewedAt: "2026-12-12T23:01:00Z" }, { tree: "e".repeat(40) }]) {
    result = { ...receipt, ...differences };
    assert.equal(await read(f.selection), null);
  }
  result = receipt;
  f.state.gitCommit.sha = "e".repeat(40);
  assert.equal(await read(f.selection), null);
});

test("first completed run uses the exact merged pull request and reruns the enrolled checks", async () => {
  const f = setup();
  const run = { evidenceInstallationId: "18", repositoryId: "12", ref: "refs/heads/main", commit, workflowId: "13",
    runId: "15", runAttempt: "2" };
  const initial = { ...f.policy, status: "current", evidenceInstallationId: run.evidenceInstallationId,
    projectPolicyRevision: "be56945e-a077-4bf3-a882-d2894852f95b" };
  const decision = { ...initial, decisionPin: { grantId: "1e58088a-401c-4ee2-a26d-054eeb528273", generation: "2",
    fundingReservationId: "3f6c0702-fa30-4b92-8f13-844788d9853c", accountsMembershipRevision: "d8ff3ab0-5e6d-4ba7-a26e-b0924033f3e7",
    accountsProjectGrantRevision: "9864f01c-22b4-465e-9274-a93fbb83d464", reviewUntil: initial.validUntil } };
  const closed = { ...f.state.pull, state: "closed" };
  const open = { ...closed, state: "open", number: 21, merged_at: null };
  let enrolled = initial;
  let authorized = decision;
  let result = [open, closed];
  let nextPage = false;
  let calls = 0;
  const load = createGitHubCompletedRunPolicy({ clock: f.ports.clock,
    async readEnrolledProject(selection) { assert.deepEqual(selection, run); return enrolled; },
    async openEvidenceReader(policy) {
      assert.equal(policy.phase, "website_merge_lookup");
      assert.equal(policy.repository, repository.full_name);
      return async url => {
        assert.equal(url, `https://api.github.com/repos/Example/Product/commits/${commit}/pulls?per_page=30`);
        return Response.json(result, { headers: nextPage ? { link: "<next>; rel=next" } : undefined });
      };
    },
    async readAuthorizedRun(selection) {
      assert.deepEqual(selection.run, run);
      assert.equal(selection.merge.pullNumber, "20");
      assert.equal(selection.merge.head, pullHead);
      assert.equal(selection.merge.authorGitHubId, "43");
      calls++;
      return authorized;
    },
  });
  const policy = await load(run);
  assert.equal(policy?.pullNumber, "20");
  const verified = await createGitHubProductionReview({ ...f.ports, readDecision: async () => policy })(f.selection, run);
  assert.equal(verified?.verifiedDecision.approval.evidence.approvalId, "23");
  for (const found of [[open], [closed, { ...closed, number: 22 }], [{ ...closed, merge_commit_sha: pullHead }],
    [{ ...closed, merged_at: "2026-02-30T00:00:00Z" }]]) {
    result = found;
    assert.equal(await load(run), null);
  }
  result = [closed];
  nextPage = true;
  assert.equal(await load(run), null);
  nextPage = false;
  enrolled = { ...initial, ref: "refs/heads/foreign" };
  assert.equal(await load(run), null);
  assert.equal(calls, 1);
  enrolled = initial;
  for (const shift of [{ pullNumber: "22" }, { repositoryId: "11" }, { workflowSha256: "e".repeat(64) }, { projectPolicyRevision: decision.actor },
    { scope: { ...decision.scope, organization: decision.actor } }, { runAttempt: "1" }]) {
    authorized = { ...decision, ...shift };
    assert.equal(await load(run), null);
  }
});

test("refuses an unscoped decision before reading the repository", async () => {
  const f = setup();
  assert.equal(await f.read({ ...f.selection, scope: { ...f.selection.scope, project: "another" } }), null);
  f.policy.reviewerId = f.policy.requesterGitHubId;
  assert.equal(await f.read(f.selection), null);
  assert.deepEqual(f.calls, []);
});

test("automatic release after rollback uses the verified merge time and current native generation", async () => {
  const f = setup();
  const generation = "d1728327-3938-4a2f-99bc-b78b29677f39";
  const policyRevision = "3852fe56-a705-499d-8bda-f331de4498a6";
  f.policy.automaticFrontier = { policyRevision, generation, resumedAt: "2026-12-12T23:00:00.000003Z" };
  // An original push can finish CI after the resume. Its old merge remains ineligible.
  f.state.pull.merged_at = "2026-12-12T23:00:00.000002Z";
  assert.equal(await f.read(f.selection), null);
  f.state.pull.merged_at = "2026-12-12T18:00:00.000003-05:00";
  assert.equal(await f.read(f.selection), null);
  const qualifiedMerge = "2026-12-12T23:00:00.000004Z";
  f.state.pull.merged_at = qualifiedMerge;
  const admitted = await f.read(f.selection);
  assert.deepEqual(admitted.automaticAdmission, { policyRevision, generation, mergedAt: qualifiedMerge });
  const mergeDigest = createHash("sha256").update(JSON.stringify(["github-production-merge.v1", f.policy.repositoryId,
    f.policy.ref, f.policy.pullNumber, pullHead, commit, Date.parse("2026-12-12T23:00:00Z"), 4000])).digest("hex");
  assert.equal(admitted.mergeProofSha256, mergeDigest);
  f.state.pull.merged_at = "2026-12-12T18:00:00.000004000-05:00";
  f.policy.runAttempt = "3";
  f.state.run.run_attempt = 3;
  const retry = await f.read(f.selection);
  assert.equal(retry.mergeProofSha256, mergeDigest);
  assert.notEqual(retry.ciEvidenceSha256, admitted.ciEvidenceSha256);
  f.state.pull.merged_at = "2026-12-12T23:00:00.000005Z";
  assert.notEqual((await f.read(f.selection)).mergeProofSha256, mergeDigest);
  f.policy.automaticFrontier = { ...f.policy.automaticFrontier, generation: "caller-supplied" };
  assert.equal(await f.read(f.selection), null);
});

test("the evidence App restricts both GitHub installation modes to the enrolled repository", async () => {
  const f = setup();
  const { privateKey: key } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const privateKey = key.export({ type: "pkcs8", format: "pem" });
  const permissions = { actions: "read", contents: "read", metadata: "read", pull_requests: "read" };
  const evidenceToken = "ghs_fixture_separate_evidence_reader";
  const access = { token: evidenceToken, permissions, expires_at: "2026-12-13T01:00:00Z" };
  const installation = { id: 18, app_id: 20, repository_selection: "selected", suspended_at: null, permissions };
  const selected = { total_count: 1, repositories: [{ ...repository, archived: false, disabled: false }] };
  const calls = [];
  let installed = installation;
  let issued = access;
  let openingHeadReview = false;
  let allowed = selected;
  let expireAfter;
  let archiveLocation = "https://examplefixture.blob.core.windows.net/build/site.zip?signature=provider";
  let archiveBytes = Buffer.from("site fixture");
  const openEvidenceReader = createGitHubAppProductionEvidenceReader({ appId: "20", sourceAppId: "21",
    clientId: "Iv1.fixture-production", privateKey, clock: f.ports.clock,
    async fetcher(url, options) {
      calls.push([options.method, new URL(url).pathname]);
      if (url.endsWith("/actions/artifacts/200/zip")) {
        assert.equal(options.redirect, "manual");
        assert.equal(options.headers.authorization, "Bearer " + evidenceToken);
        return new Response(null, { status: 302, headers: { location: archiveLocation } });
      }
      if (url === archiveLocation) {
        assert.equal(options.redirect, "error");
        assert.equal(options.headers, undefined);
        return new Response(archiveBytes);
      }
      assert.equal(options.redirect, "error");
      if (url.endsWith("/repos/Example/Product/installation")) {
        if (expireAfter === "installation") f.state.now = f.policy.validUntil;
        return Response.json(installed);
      }
      if (url.endsWith("/app/installations/18/access_tokens")) {
        assert.equal(options.method, "POST");
        const headPermissions = { contents: "read", metadata: "read", pull_requests: "read" };
        assert.deepEqual(JSON.parse(options.body), { repository_ids: [12],
          permissions: openingHeadReview ? headPermissions : permissions });
        if (expireAfter === "token") f.state.now = f.policy.validUntil;
        return Response.json(openingHeadReview ? { ...issued, permissions: headPermissions } : issued, { status: 201 });
      }
      assert.equal(options.headers.authorization, "Bearer " + evidenceToken);
      assert.equal(options.method, "GET");
      if (url.endsWith("/installation/repositories?per_page=2")) return Response.json(allowed);
      if (url.endsWith("/actions/runs/15/attempts/2")) return Response.json(f.state.run);
      if (url.endsWith("/actions/artifacts/199")) return Response.json({ id: 199 });
      if (url.endsWith("/actions/artifacts/200")) return Response.json({ id: 200 });
      if (openingHeadReview && url.endsWith("/git/commits/" + pullHead)) {
        return Response.json({ sha: pullHead, tree: { sha: reviewedTree } });
      }
      return f.ports.requestEvidence(url, options);
    },
  });
  f.policy.evidenceInstallationId = "18";
  const readReview = createGitHubProductionReview({ readDecision: f.ports.readDecision, clock: f.ports.clock, openEvidenceReader });
  assert.deepEqual(await readReview(f.selection), await f.read(f.selection));

  installed = { ...installation, repository_selection: "all" };
  assert.deepEqual(await readReview(f.selection), await f.read(f.selection));
  allowed = { ...selected, repositories: [{ ...selected.repositories[0], id: 987, full_name: "Example/AnotherProduct" }] };
  assert.equal(await readReview(f.selection), null);
  assert.equal(calls.at(-1)[1], "/installation/repositories");
  allowed = selected;
  installed = { ...installation, repository_selection: "unexpected" };
  assert.equal(await readReview(f.selection), null);
  assert.equal(calls.at(-1)[1], "/repos/Example/Product/installation");
  installed = { ...installation, app_id: 21 };
  assert.equal(await readReview(f.selection), null);
  assert.equal(calls.at(-1)[1], "/repos/Example/Product/installation");
  installed = installation;
  issued = { ...access, permissions: { ...permissions, actions: "write" } };
  assert.equal(await readReview(f.selection), null);
  assert.equal(calls.at(-1)[1], "/app/installations/18/access_tokens");
  issued = access;
  allowed = { ...selected, total_count: 2 };
  assert.equal(await readReview(f.selection), null);
  assert.equal(calls.at(-1)[1], "/installation/repositories");
  allowed = selected;
  const request = await openEvidenceReader(f.policy, AbortSignal.timeout(1_000));
  const captured = calls.length;
  await assert.rejects(request("https://api.github.com/repos/Other/Product/pulls/20"), /unavailable/);
  await assert.rejects(request("https://api.github.com/repos/Example/Product/actions/runs/15/rerun"), /unavailable/);
  await assert.rejects(request("https://api.github.com/repos/Example/Product/contents/.github/workflows/ci.yml?ref=main"), /unavailable/);
  const artifacts = "https://api.github.com/repos/Example/Product/actions/artifacts";
  const attempt = "https://api.github.com/repos/Example/Product/actions/runs/15/attempts";
  await assert.rejects(request(artifacts + "/199"), /unavailable/);
  assert.equal(calls.length, captured);

  const app = { id: "199", digest: "sha256:" + "a".repeat(64) };
  const site = { id: "200", digest: "sha256:" + "b".repeat(64) };
  const publish = { ...f.policy, artifacts: { app, site } };
  const captureInvalid = calls.length;
  for (const invalid of [
    { ...publish, scope: { ...publish.scope, environment: "preview" } },
    { ...publish, runAttempt: "02" },
    { ...publish, artifacts: { app, site: app } },
    { ...publish, artifacts: { app, site: { ...site, digest: "unverified" } } },
    { ...publish, validUntil: now },
  ]) assert.equal(await openEvidenceReader(invalid, AbortSignal.timeout(1_000)), null);
  assert.equal(calls.length, captureInvalid);

  const readArtifactEvidence = await openEvidenceReader(publish, AbortSignal.timeout(1_000));
  assert.equal((await (await readArtifactEvidence(artifacts + "/199")).json()).id, 199);
  assert.equal((await (await readArtifactEvidence(artifacts + "/200")).json()).id, 200);
  assert.equal((await (await readArtifactEvidence(attempt + "/2")).json()).run_attempt, 2);
  const staticSite = { id: "200", digest: "sha256:" + createHash("sha256").update(archiveBytes).digest("hex") };
  const readStaticUpload = await openEvidenceReader({ ...f.policy, artifacts: { site: staticSite } }, AbortSignal.timeout(1_000));
  assert.deepEqual(await readStaticUpload.readArtifact("200", archiveBytes.length), archiveBytes);
  const beforeForeign = calls.length;
  assert.equal(await readStaticUpload.readArtifact("199", archiveBytes.length), null);
  assert.equal(calls.length, beforeForeign);
  archiveBytes = Buffer.from("wrong digest");
  assert.equal(await readStaticUpload.readArtifact("200", archiveBytes.length), null);
  archiveLocation = "https://foreign.example.test/site.zip";
  const beforeRedirect = calls.length;
  assert.equal(await readStaticUpload.readArtifact("200", archiveBytes.length), null);
  assert.equal(calls.length, beforeRedirect + 1);
  const captureRead = calls.length;
  for (const url of [artifacts, artifacts + "/201", artifacts + "/199/zip", artifacts + "/199?extra=true",
    artifacts.replace("/Example/", "/Another/") + "/199", attempt + "/1"]) {
    await assert.rejects(readArtifactEvidence(url), /unavailable/);
  }
  f.state.now = publish.validUntil;
  await assert.rejects(readArtifactEvidence(artifacts + "/199"), /unavailable/);
  assert.equal(calls.length, captureRead);
  f.state.now = now;
  openingHeadReview = true;
  const headPolicy = { ...f.policy, phase: "head_review", reviewedHead: pullHead, runId: undefined };
  for (const [phase, expected] of [["installation", ["/repos/Example/Product/installation"]],
    ["token", ["/repos/Example/Product/installation", "/app/installations/18/access_tokens"]]]) {
    const before = calls.length;
    expireAfter = phase;
    assert.equal(await openEvidenceReader(headPolicy, AbortSignal.timeout(1_000)), null);
    assert.deepEqual(calls.slice(before).map(([, path]) => path), expected);
    f.state.now = now;
  }
  expireAfter = undefined;
  const headReader = await openEvidenceReader(headPolicy, AbortSignal.timeout(1_000));
  const root = "https://api.github.com/repos/Example/Product";
  assert.equal((await (await headReader(root + "/pulls/20")).json()).number, 20);
  assert.equal((await (await headReader(root + "/git/commits/" + pullHead)).json()).tree.sha, reviewedTree);
  const start = calls.length;
  for (const endpoint of [root + "/actions/runs/15", root + "/pulls/21",
    root + "/git/commits/" + commit, root.replace("/Product", "/Other") + "/pulls/20"]) {
    await assert.rejects(headReader(endpoint), /unavailable/);
  }
  assert.equal(calls.length, start);
});

test("website upload discovery uses an Actions-read-only token for one configured run and attempt name", async () => {
  const f = setup();
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const installationPermissions = { actions: "read", contents: "read", metadata: "read", pull_requests: "read" };
  const permissions = { actions: "read", metadata: "read" };
  const reads = [];
  const root = "https://api.github.com/repos/Example/Product";
  const path = `/actions/runs/15/artifacts?name=cloud-site-${commit}-attempt-2&per_page=2`;
  const issue = createGitHubAppProductionEvidenceReader({ appId: "20", sourceAppId: "21", clientId: "Iv1.fixture-production",
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }), clock: f.ports.clock,
    async fetcher(url, { body }) {
      reads.push(url);
      if (url === `${root}/installation`) return Response.json({ id: 18, app_id: 20, repository_selection: "all",
        suspended_at: null, permissions: installationPermissions });
      if (url.endsWith("/access_tokens")) {
        assert.deepEqual(JSON.parse(body), { repository_ids: [12], permissions });
        return Response.json({ token: "ghs_exact_artifact_lookup_fixture", permissions,
          expires_at: "2026-12-13T01:00:00Z" }, { status: 201 });
      }
      if (url.endsWith("/installation/repositories?per_page=2")) return Response.json({ total_count: 1,
        repositories: [{ id: 12, full_name: "Example/Product", archived: false, disabled: false }] });
      assert.equal(url, root + path);
      return Response.json({ total_count: 1, artifacts: [] });
    },
  });
  const policy = { ...f.policy, evidenceInstallationId: "18", runId: "15", runAttempt: "2",
    siteArtifactPrefix: "cloud-site", phase: "website_artifact_lookup" };
  const signal = AbortSignal.timeout(4_000);
  for (const change of [{ validUntil: "2026-12-12T00:00:00Z" }, { siteArtifactPrefix: "site&name=foreign" },
    { artifacts: {} }, { runAttempt: "00" }]) assert.equal(await issue({ ...policy, ...change }, signal), null);
  assert.equal(reads.length, 0);
  const request = await issue(policy, signal);
  assert.equal(typeof request, "function");
  assert.equal(request.readArtifact, undefined);
  const before = reads.length;
  for (const url of [root + path.replace("-attempt-2", "-attempt-1"), root + path.replace("/15/", "/16/"),
    root + "/actions/artifacts/20/zip", root + "/pulls/20", root.replace("/Product", "/Other") + path]) {
    await assert.rejects(request(url), /unavailable/);
  }
  assert.equal(reads.length, before);
  assert.equal((await request(root + path)).status, 200);
});

test("merge discovery grants only the exact commit association read", async () => {
  const f = setup();
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const full = { actions: "read", contents: "read", metadata: "read", pull_requests: "read" };
  const permissions = { metadata: "read", pull_requests: "read" };
  const root = "https://api.github.com/repos/Example/Product";
  const list = `/commits/${commit}/pulls?per_page=30`;
  const issue = createGitHubAppProductionEvidenceReader({ appId: "20", sourceAppId: "21", clientId: "Iv1.fixture-production",
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }), clock: f.ports.clock,
    async fetcher(url, { body }) {
      if (url === `${root}/installation`) return Response.json({ id: 18, app_id: 20, repository_selection: "all",
        suspended_at: null, permissions: full });
      if (url.endsWith("/access_tokens")) {
        assert.deepEqual(JSON.parse(body), { repository_ids: [12], permissions });
        return Response.json({ token: "ghs_exact_merge_association_fixture", permissions,
          expires_at: "2026-12-13T01:00:00Z" }, { status: 201 });
      }
      if (url.endsWith("/installation/repositories?per_page=2")) return Response.json({ total_count: 1,
        repositories: [{ id: 12, full_name: "Example/Product", archived: false, disabled: false }] });
      assert.equal(url, root + list);
      return Response.json([]);
    },
  });
  const request = await issue({ ...f.policy, evidenceInstallationId: "18", phase: "website_merge_lookup" }, AbortSignal.timeout(4_000));
  assert.equal((await request(root + list)).status, 200);
  await assert.rejects(request(root + list.replace(commit, pullHead)), /unavailable/);
  await assert.rejects(request(root + "/actions/runs/15"), /unavailable/);
  assert.equal(request.readArtifact, undefined);
});

test("two enrolled products share one organization install without sharing repository tokens", async () => {
  const f = setup();
  const { privateKey: key } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const permissions = { actions: "read", contents: "read", metadata: "read", pull_requests: "read" };
  const products = new Map([[12, "Example/Product"], [35, "Example/SecondProduct"]]);
  const minted = [];
  const issuer = createGitHubAppProductionEvidenceReader({ appId: "20", sourceAppId: "21", clientId: "Iv1.fixture-production",
    privateKey: key.export({ type: "pkcs8", format: "pem" }), clock: f.ports.clock,
    async fetcher(url, { headers, body }) {
      const { pathname } = new URL(url);
      if (pathname.endsWith("/installation")) return Response.json({ id: 18, app_id: 20, repository_selection: "all",
        suspended_at: null, permissions });
      if (pathname === "/app/installations/18/access_tokens") {
        const request = JSON.parse(body);
        const [id] = request.repository_ids;
        assert.deepEqual(request, { repository_ids: [id], permissions });
        assert.ok(products.has(id));
        minted.push(id);
        return Response.json({ token: `ghs_fixture_product_${id}`, permissions, expires_at: "2026-12-13T01:00:00Z" }, { status: 201 });
      }
      const id = Number(/^Bearer ghs_fixture_product_(\d+)$/.exec(headers.authorization)?.[1]);
      assert.ok(products.has(id));
      if (pathname === "/installation/repositories") return Response.json({ total_count: 1,
        repositories: [{ id, full_name: products.get(id), archived: false, disabled: false }] });
      assert.equal(pathname, `/repos/${products.get(id)}/actions/runs/15`);
      return Response.json({ repositoryId: id });
    },
  });

  const [first, second] = await Promise.all([...products].map(([id, name]) => issuer({ ...f.policy, evidenceInstallationId: "18",
    repositoryId: String(id), repository: name }, AbortSignal.timeout(3_000))));
  const firstRun = "https://api.github.com/repos/Example/Product/actions/runs/15";
  const secondRun = "https://api.github.com/repos/Example/SecondProduct/actions/runs/15";
  assert.deepEqual(await (await first(firstRun)).json(), { repositoryId: 12 });
  assert.deepEqual(await (await second(secondRun)).json(), { repositoryId: 35 });
  await assert.rejects(first(secondRun), /unavailable/);
  await assert.rejects(second(firstRun), /unavailable/);
  assert.deepEqual(minted.sort((a, b) => a - b), [12, 35]);
});

test("managed release evidence loads only the exact current signing secret for a live production decision", async () => {
  const f = setup();
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const accountId = "123456789012";
  const signingSecretArn = `arn:aws:secretsmanager:us-east-2:${accountId}:secret:paige-cloud-github-release-evidence-signing-abc123`;
  const state = { ARN: signingSecretArn, VersionStages: ["AWSCURRENT"], SecretString: privateKey.export({ type: "pkcs8", format: "pem" }) };
  const permissions = { actions: "read", contents: "read", metadata: "read", pull_requests: "read" };
  let secretReads = 0;
  const reads = [];
  const { openEvidenceReader: open } = createManagedGitHubReleaseApp({ accountId, signingSecretArn, appId: "20", sourceAppId: "21",
    clientId: "Iv1.fixture-production", clock: f.ports.clock,
    secrets: { async send(command) {
      secretReads++;
      assert.deepEqual(command.input, { SecretId: signingSecretArn, VersionStage: "AWSCURRENT" });
      return state;
    } },
    async fetcher(url) {
      reads.push(new URL(url).pathname);
      if (url.endsWith("/installation")) return Response.json({ id: 18, app_id: 20, repository_selection: "all", suspended_at: null, permissions });
      if (url.endsWith("/access_tokens")) return Response.json({ token: "ghs_exact_release_evidence_fixture", permissions,
        expires_at: "2026-12-13T01:00:00Z" }, { status: 201 });
      return Response.json({ total_count: 1, repositories: [{ ...repository, archived: false, disabled: false }] });
    },
  });
  const policy = { ...f.policy, evidenceInstallationId: "18" };
  const signal = AbortSignal.timeout(2_000);
  assert.equal(await open({ ...policy, validUntil: now }, signal), null);
  assert.equal(await open({ ...policy, status: "denied" }, signal), null);
  assert.equal(secretReads, 0);
  state.VersionStages = ["AWSPREVIOUS"];
  assert.equal(await open(policy, signal), null);
  assert.deepEqual(reads, []);
  state.VersionStages = ["AWSCURRENT"];
  assert.equal(typeof await open(policy, signal), "function");
  assert.deepEqual(reads, ["/repos/Example/Product/installation", "/app/installations/18/access_tokens", "/installation/repositories"]);
});

test("one managed production install verifies its branch and workflow evidence with independently narrowed read tokens", async () => {
  const f = setup();
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const accountId = "123456789012";
  const signingSecretArn = `arn:aws:secretsmanager:us-east-2:${accountId}:secret:paige-cloud-github-release-evidence-signing-abc123`;
  const permissions = { actions: "read", contents: "read", metadata: "read", pull_requests: "read" };
  const sourceRead = { contents: "read", metadata: "read" };
  const minted = [];
  const app = createManagedGitHubReleaseApp({ accountId, signingSecretArn, appId: "20", sourceAppId: "20",
    clientId: "Iv1.fixture-production", clock: f.ports.clock, secrets: { async send() {
      return { ARN: signingSecretArn, VersionStages: ["AWSCURRENT"], SecretString: privateKey.export({ type: "pkcs8", format: "pem" }) };
    } }, async fetcher(url, options) {
      if (url.endsWith("/installation")) return Response.json({ id: 18, app_id: 20, repository_selection: "all", suspended_at: null, permissions });
      if (url.endsWith("/access_tokens")) {
        const body = JSON.parse(options.body);
        assert.deepEqual(body.repository_ids, [12]);
        minted.push(body.permissions);
        return Response.json({ token: "ghs_exact_release_evidence_fixture", permissions: body.permissions,
          expires_at: "2026-12-13T01:00:00Z" }, { status: 201 });
      }
      if (url.includes("/installation/repositories")) return Response.json({ total_count: 1,
        repositories: [{ ...repository, archived: false, disabled: false }] });
      if (url.endsWith("/git/ref/heads/main")) return Response.json({ ref: "refs/heads/main", object: { type: "commit", sha: commit } });
      return f.ports.requestEvidence(url, options);
    },
  });
  Object.assign(f.policy, { installationId: "18", evidenceInstallationId: "18", connectionMode: "unified" });
  const result = await app.readCurrentRepository(f.policy);
  assert.equal(result.status, "authorized");
  assert.equal(result.commit, commit);
  const reviewProduction = createGitHubProductionReview({ readDecision: f.ports.readDecision, clock: f.ports.clock,
    openEvidenceReader: app.openEvidenceReader });
  const run = { evidenceInstallationId: "18", repositoryId: "12", workflowId: "13", ref: f.policy.ref,
    commit, runId: "15", runAttempt: "2" };
  assert.equal((await reviewProduction(f.selection, run)).commit, commit);
  assert.equal(await reviewProduction(f.selection, { ...run, evidenceInstallationId: "17" }), null);
  delete f.policy.connectionMode;
  assert.equal(await reviewProduction(f.selection, run), null);
  assert.deepEqual(minted, [sourceRead, permissions]);
});

test("refuses withdrawn, foreign, stale and unpinned release evidence", async () => {
  const failures = [
    f => { f.state.reviews.push({ ...review, id: 24, state: "CHANGES_REQUESTED" }); },
    f => { f.state.reviews[0].commit_id = commit; },
    f => { f.state.reviews[0].submitted_at = now; },
    f => { f.state.pull.user.id = 41; },
    f => { f.state.pull.base.repo.id = 99; },
    f => { f.state.pull.merge_commit_sha = pullHead; },
    f => { f.state.run.head_sha = pullHead; },
    f => { f.state.run.head_repository.id = 99; },
    f => { f.state.run.run_attempt = 3; },
    f => { f.state.run.conclusion = "cancelled"; },
    f => { f.state.workflow.content = Buffer.from("changed workflow").toString("base64"); },
    f => { f.state.link = '<https://api.github.com/...>; rel="next"'; },
    f => { f.state.now = f.policy.validUntil; },
  ];
  for (const mutate of failures) {
    const f = setup();
    mutate(f);
    assert.equal(await f.read(f.selection), null, mutate.toString());
  }
});

test("passes the verified review and CI to the original Work entry and recovers after lost acknowledgement", async () => {
  const f = setup();
  const { actor, scope, reviewId } = f.selection;
  const { operationId, bindingId, repositoryId, installationId, ref } = f.policy;
  const source = { ...scope, bindingId, repositoryId, installationId, ref, commit };
  const workId = "70adaf0b-adfa-48b0-b40e-661df02b54aa";
  const nativeActor = "31f72781-2b8a-44b4-805f-4cb57e3e6bd2";
  const grantId = "720c6893-9107-454f-98f7-4718f978c88b";
  const validUntil = "2026-12-13T00:00:02.000Z";
  let work;
  let callsToRegister = 0;
  const expected = await f.read(f.selection);
  const worker = createGitHubProductionDeploymentWorker({ ...f.ports, readDecision: undefined, requireCurrentAccess: async () => true,
    async readCurrentRepository(binding) {
      return { ...binding, status: "authorized", commit, providerValidUntil: validUntil };
    },
    async readBinding(selection) {
      assert.deepEqual(selection, f.selection);
      return { status: "current", actor, reviewId, operationId, nativeActor, grantId, grantGeneration: "1", source };
    },
    async queryWork(sql, parameters) {
      if (sql.includes("read_github_production_evidence_policy_v1")) {
        assert.deepEqual(parameters, { actor, organization: scope.organization, project: scope.project, application: scope.application, reviewId });
        return f.policy;
      }
      if (sql.includes("read_github_production_delivery_status_v1")) {
        assert.deepEqual(parameters, { actor, reviewId, organization: scope.organization, nativeActor, operationId,
          source: JSON.stringify(source) });
        return work ?? { status: "absent" };
      }
      if (sql.includes("list_github_production_saved_deliveries_v1")) {
        assert.deepEqual(parameters, { actor, organization: scope.organization, project: scope.project, application: scope.application });
        return work ? [work] : [];
      }
      assert.match(sql, /private\.register_github_production_reviewed_work_v1/);
      assert.deepEqual(parameters, { actor, reviewId, operationId,
        claim: JSON.stringify({ ...source, grantId, grantGeneration: "1" }), validUntil,
        reviewEvidenceSha256: expected.reviewEvidenceSha256, ciEvidenceSha256: expected.ciEvidenceSha256 });
      callsToRegister++;
      work = { status: "found", reviewId, operationId, workId, workVersion: "1", attempt: 1, commit,
        workStatus: "claimed", dispatchMarked: false };
      throw new Error("transport lost the committed registration response");
    },
  });
  const client = createProductionDeploymentClient({ accountId: "123456789012",
    functionArn: "arn:aws:lambda:us-east-2:123456789012:function:production:4",
    async invoke(_arn, event) {
      return { StatusCode: 200, ExecutedVersion: "4", Payload: Buffer.from(JSON.stringify(await worker(event))) };
    },
  });
  const request = { ...f.selection, commit, revalidate: async () => true };
  assert.equal((await client.start(request)).status, 503);
  const callsAfterStart = f.calls.length;
  assert.equal((await client.start(request)).deployment.workId, workId);
  work = { ...work, workVersion: "3", workStatus: "outcome_unknown", dispatchMarked: true };
  assert.deepEqual((await client.read(request)).deployment, { reviewId, operationId, workId, commit, state: "unconfirmed" });
  work = { ...work, buildState: "built" };
  assert.deepEqual((await client.read(request)).deployment, { reviewId, operationId, workId, commit, state: "built" });
  assert.deepEqual((await client.saved(request)).deliveries, [{ reviewId, operationId, workId, commit, state: "built" }]);
  work = { ...work, buildState: "failed" };
  assert.deepEqual((await client.saved(request)).deliveries, [{ reviewId, operationId, workId, commit, state: "failed" }]);
  assert.equal(callsToRegister, 1);
  assert.equal(f.calls.length, callsAfterStart);
});

test("authenticated GitHub CI completion admits one original production Work and reopens it on redelivery", async () => {
  const f = setup();
  const { actor, scope, reviewId } = f.selection;
  const { bindingId, repositoryId, installationId, operationId, ref } = f.policy;
  const evidenceInstallationId = "18";
  f.policy.evidenceInstallationId = evidenceInstallationId;
  const selector = { evidenceInstallationId, repositoryId, ref, commit, workflowId: "13", runId: "15", runAttempt: "2" };
  const source = { ...scope, bindingId, installationId, repositoryId, ref, commit };
  const workId = "70adaf0b-adfa-48b0-b40e-661df02b54aa";
  const secret = "local-production-completion-fixture-key-123";
  let work;
  let writes = 0;
  let workReads = 0;
  let resolutions = 0;
  let authority = "current";
  let active = true;
  let wakes = 0;
  let expectedOperationId = operationId;
  let expectedScope = scope;
  const acceptCompletedRun = createGitHubProductionRunIngress({ ...f.ports,
    async wakeProductionWork(pointer) {
      assert.deepEqual(pointer, { scope, operationId, workId });
      if (++wakes === 1) throw new Error("Wake acknowledgement unavailable");
      return true;
    },
    async resolveReviewForRun(run) {
      resolutions++;
      const { deliveryId, evidenceInstallationId: issuer, ...fields } = run;
      assert.equal(typeof deliveryId, "string");
      assert.deepEqual(fields, { repositoryId, ref, commit, workflowId: "13", runId: "15", runAttempt: "2" });
      if (issuer !== evidenceInstallationId) return { status: "ineligible" };
      if (authority !== "current") return { status: authority };
      return { status: "current", ...f.selection, scope: expectedScope, operationId: expectedOperationId, run: selector };
    },
    async requireCurrentAccess(selected) {
      assert.deepEqual(selected, { actor, scope: expectedScope, reviewId, operationId: expectedOperationId, run: selector });
      return active;
    },
    async readCurrentRepository(binding) {
      assert.equal(binding.installationId, installationId);
      return { ...binding, status: "authorized", commit, providerValidUntil: "2026-12-13T00:00:02.000Z" };
    },
    async readBinding(selection) {
      assert.deepEqual(selection, f.selection);
      return { status: "current", actor, reviewId, operationId, nativeActor: actor, source,
        grantId: "720c6893-9107-454f-98f7-4718f978c88b", grantGeneration: "1" };
    },
    async queryWork(sql, parameters) {
      if (sql.includes("read_github_production_delivery_status_v1")) {
        workReads++;
        assert.equal(JSON.parse(parameters.source).installationId, installationId);
        return work ?? { status: "absent" };
      }
      assert.match(sql, /register_github_production_reviewed_work_v1/);
      assert.equal(parameters.operationId, operationId);
      const claim = JSON.parse(parameters.claim);
      assert.equal(claim.installationId, installationId);
      assert.equal(Object.hasOwn(claim, "evidenceInstallationId"), false);
      writes++;
      work = { status: "found", reviewId, operationId, workId, workVersion: "1", attempt: 1, commit,
        workStatus: "claimed", dispatchMarked: false };
      throw new Error("Lost acknowledgement after original Work commit");
    },
  });
  const receive = createGitHubDeploymentEvents({ webhookSecret: secret, acceptCompletedRun });
  function deliver({ run = {}, action = "completed", signature, issuer = 18,
    deliveryId = "3cabc4e0-086b-4c5a-a5b9-9933c77efab8" } = {}) {
    const body = JSON.stringify({ action, workflow: { id: 13 }, repository, installation: { id: issuer },
      workflow_run: { ...f.state.run, ...run } });
    return receive({ body, headers: { "x-github-event": "workflow_run", "x-github-delivery": deliveryId,
      "x-hub-signature-256": signature ?? "sha256=" + createHmac("sha256", secret).update(body).digest("hex") } });
  }
  assert.equal(await deliver({ signature: "sha256=" + "0".repeat(64) }), 401);
  assert.equal(await deliver({ run: { event: "pull_request" } }), 204);
  assert.equal(await deliver({ run: { conclusion: "failure" } }), 204);
  assert.equal(await deliver({ run: { head_repository: { id: 99 } } }), 204);
  assert.equal(await deliver({ action: "requested" }), 204);
  assert.equal(resolutions, 0);
  authority = "pending";
  assert.equal(await deliver(), 503);
  authority = "current";
  active = false;
  assert.equal(await deliver(), 204);
  active = true;
  expectedScope = { ...scope, environment: "preview" };
  assert.equal(await deliver(), 503);
  expectedScope = scope;
  f.policy.operationId = reviewId;
  assert.equal(await deliver(), 503);
  assert.equal(writes, 0);
  f.policy.operationId = operationId;
  f.calls.length = 0;
  f.policy.workflowId = "20";
  assert.equal(await deliver(), 503);
  assert.deepEqual(f.calls, []);
  assert.equal(writes, 0);
  f.policy.workflowId = "13";
  f.policy.evidenceInstallationId = installationId;
  assert.equal(await deliver(), 503);
  f.policy.evidenceInstallationId = "19";
  assert.equal(await deliver(), 503);
  assert.deepEqual(f.calls, []);
  assert.equal(writes, 0);
  f.policy.evidenceInstallationId = evidenceInstallationId;
  assert.equal(await deliver(), 503);
  assert.equal(writes, 1);
  const afterCommitReads = f.calls.length;
  assert.equal(await deliver(), 503);
  assert.equal(await deliver(), 202);
  assert.equal(await deliver({ deliveryId: "6ab7efa8-6d97-42ae-9676-58f5fb0f8a55" }), 202);
  const successfulWorkReads = workReads;
  assert.equal(await deliver({ issuer: 17 }), 204);
  assert.equal(await deliver({ issuer: 19 }), 204);
  assert.equal(workReads, successfulWorkReads);
  expectedOperationId = reviewId;
  assert.equal(await deliver(), 503);
  assert.equal(f.calls.length, afterCommitReads);
  assert.equal(writes, 1);
  assert.equal(wakes, 3);
});

test("the first production event can use the project's existing GitHub review evidence", async () => {
  const f = setup();
  const { actor, scope, reviewId, operationId, repositoryId, ref, workflowId, runId, runAttempt } = f.policy;
  const run = { evidenceInstallationId: "17", repositoryId, ref, commit, workflowId, runId, runAttempt };
  Object.assign(f.policy, { evidenceInstallationId: "17", connectionMode: "unified" });
  const event = { deliveryId: reviewId, installationId: "17", repositoryId, ref, commit, workflowId, runId, runAttempt };
  const selection = { actor, scope, reviewId, operationId, run };
  f.state.pull.merged_at = "2026-12-12T23:00:00.000003Z";
  const onTime = { ...review, submitted_at: "2026-12-12T23:00:00.000002Z" };
  f.state.reviews = [onTime];
  const expectedProof = await f.read(f.selection, run);
  assert.ok(expectedProof);
  let decision;
  let work;
  let writes = 0;
  let registrations = 0;
  const receive = createGitHubProductionRunIngress({ ...f.ports,
    async resolveReviewForRun() { return decision ?? { status: "ineligible" }; },
    async loadCompletedRunPolicy(selected) { assert.deepEqual(selected, run); return f.policy; },
    async recordCompletedRun(retained) {
      assert.deepEqual(retained, { selection, proof: expectedProof });
      writes++;
      decision = { ...selection, status: "current" };
      return "committed";
    },
    async readVerifiedWebsiteRun() { return { source: run, cutoff: "2026-12-13T00:00:02.000Z" }; },
    async requireCurrentAccess() { return true; },
    async readCurrentRepository(binding) {
      return { ...binding, status: "authorized", commit, providerValidUntil: "2026-12-13T00:00:02.000Z" };
    },
    async readBinding() {
      return { status: "current", actor, reviewId, operationId, nativeActor: actor,
        source: { ...scope, bindingId: f.policy.bindingId, repositoryId, installationId: "17", ref, commit },
        grantId: "720c6893-9107-454f-98f7-4718f978c88b", grantGeneration: "1" };
    },
    async queryWork(sql) {
      if (sql.includes("read_github_production_website_event_work_v1")) return work ?? { status: "absent" };
      assert.match(sql, /register_github_production_website_event_work_v1/);
      registrations++;
      work = { status: "found", reviewId, operationId, workId: "70adaf0b-adfa-48b0-b40e-661df02b54aa",
        workVersion: "1", attempt: 1, commit, workStatus: "claimed", dispatchMarked: false };
      return { status: "accepted", receipt: { ...work, organization: scope.organization, bindingId: f.policy.bindingId } };
    },
  });
  f.state.reviews = [];
  assert.equal(await receive(event), "ineligible");
  for (const submitted_at of [f.state.pull.merged_at, "2026-12-12T23:00:00.000004Z"]) {
    f.state.reviews = [{ ...onTime, submitted_at }];
    assert.equal(await receive(event), "ineligible");
  }
  f.state.reviews = [onTime];
  f.state.pull.user = { id: 41 };
  assert.equal(await receive(event), "ineligible");
  f.state.pull.user = { id: 43 };
  f.state.run.conclusion = "failure";
  assert.equal(await receive(event), "ineligible");
  f.state.run.conclusion = "success";
  assert.equal(writes, 0);
  assert.equal(registrations, 0);

  assert.equal(await receive(event), "accepted");
  assert.equal(await receive({ ...event, deliveryId: "6ab7efa8-6d97-42ae-9676-58f5fb0f8a55" }), "duplicate");
  assert.equal(writes, 1);
  assert.equal(registrations, 1);
});

test("redelivery completes a missing signed package on the original Trust decision, then recovers the same Work", async () => {
  const f = setup();
  const { actor, scope, reviewId } = f.selection;
  const { bindingId, repositoryId, installationId, operationId, ref } = f.policy;
  const run = { evidenceInstallationId: "18", repositoryId, ref, commit, workflowId: "13", runId: "15", runAttempt: "2" };
  Object.assign(f.policy, { evidenceInstallationId: "18", reviewMode: "agent", reviewedHead: pullHead, reviewedTree,
    agentReviewSha256: "c".repeat(64), independentReview: { head: pullHead, tree: reviewedTree, sha256: "c".repeat(64),
      finalReviewedAt: "2026-12-12T22:59:00Z" } });
  const workId = "70adaf0b-adfa-48b0-b40e-661df02b54aa";
  const event = { deliveryId: reviewId, installationId: "18", repositoryId, ref, commit, workflowId: "13", runId: "15", runAttempt: "2" };
  let decision;
  let work;
  let website;
  let writes = 0;
  let registrations = 0;
  let evidenceReads = 0;
  const receive = createGitHubProductionRunIngress({ ...f.ports,
    async resolveReviewForRun() { return decision ?? { status: "ineligible" }; },
    async loadCompletedRunPolicy(selected) { assert.deepEqual(selected, run); return f.policy; },
    async recordCompletedRun({ selection, proof }) {
      assert.deepEqual(selection, { actor, scope, reviewId, operationId, run });
      assert.equal(proof.reviewEvidenceSha256, f.policy.agentReviewSha256);
      assert.equal(proof.commit, commit);
      writes++;
      if (!decision) {
        decision = { ...selection, status: "current" };
        throw new Error("interrupted after retaining the Trust decision but before the package");
      }
      website = { source: run, cutoff: "2026-12-13T00:00:02.000Z" };
      return "same";
    },
    async readVerifiedWebsiteRun(selection) {
      assert.deepEqual(selection, { actor, scope, reviewId, operationId, run });
      evidenceReads++;
      return website;
    },
    async requireCurrentAccess() { return true; },
    async readCurrentRepository(binding) { return { ...binding, status: "authorized", commit,
      providerValidUntil: "2026-12-13T00:00:02.000Z" }; },
    async readBinding() { return { status: "current", actor, reviewId, operationId, nativeActor: actor,
      source: { ...scope, bindingId, repositoryId, installationId, ref, commit },
      grantId: "720c6893-9107-454f-98f7-4718f978c88b", grantGeneration: "1" }; },
    async queryWork(sql) {
      if (sql.includes("read_github_production_website_event_work_v1")) return work ?? { status: "absent" };
      assert.match(sql, /register_github_production_website_event_work_v1/);
      registrations++;
      work = { status: "found", reviewId, operationId, workId, workVersion: "1", attempt: 1, commit,
        workStatus: "claimed", dispatchMarked: false };
      throw new Error("lost acknowledgement of the original Work commit");
    },
  });
  f.state.gitCommit.tree = { sha: "e".repeat(40) };
  assert.equal(await receive(event), "ineligible");
  assert.equal(writes, 0);
  f.state.gitCommit.tree = { sha: reviewedTree };
  assert.equal(await receive(event), "outcome_unknown");
  assert.equal(registrations, 0);
  assert.equal(await receive(event), "outcome_unknown");
  assert.equal(registrations, 0);
  website = { source: { ...run, runAttempt: "1" }, cutoff: "2026-12-13T00:00:02.000Z" };
  assert.equal(await receive(event), "outcome_unknown");
  assert.equal(registrations, 0);
  assert.equal(writes, 1);
  website = null;
  assert.equal(await receive(event), "outcome_unknown");
  assert.equal(writes, 1);
  website = { status: "missing" };
  assert.equal(await receive(event), "outcome_unknown");
  website = null;
  assert.equal(await receive(event), "duplicate");
  assert.equal(writes, 2);
  assert.equal(registrations, 1);
  assert.equal(evidenceReads, 5);
});
