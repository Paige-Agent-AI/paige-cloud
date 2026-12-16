import assert from "node:assert/strict";
import { test } from "node:test";
import { createGitHubWebsiteEnrollment } from "./github-website-enrollment.mjs";

const id = n => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const scope = { organization: id(1), project: "project", application: "site", environment: "production" };
const request = { actor: id(2), sessionRef: id(3), bindingId: id(4), operationId: id(5), scope };
const now = Date.parse("2026-12-16T19:49:00.000Z");
const cutoffAt = "2026-12-16T20:01:00.000Z";
const evidenceUntil = "2026-12-16T20:00:00.000Z";
const policyUntil = "2027-01-16T19:49:00.000Z";

function parts() {
  return { authority: { ...request, state: "authorized", operation: "enroll-website-policy", cutoffAt, projectRole: "owner" },
    repository: { bindingId: request.bindingId, scope, state: "verified", installationId: "42", workflowId: "123",
      workflowPath: ".github/workflows/static.yml", workflowSha256: "f".repeat(64), evidenceUntil },
    policy: { reviewMode: "agent", siteArtifactPrefix: "site", packageLimits: { files: 40, bytes: 100, archiveBytes: 200 }, validUntil: policyUntil } };
}

function fixture(edit = snapshot => snapshot, clock = () => now) {
  let persisted;
  const writes = [];
  const port = (_incoming, decide) => decide({ ...edit(parts()), async enroll(payload) {
    writes.push(payload);
    if (persisted) {
      assert.deepEqual(payload, persisted);
      return "same";
    }
    persisted = payload;
    return "recorded";
  } });
  return { enroll: createGitHubWebsiteEnrollment(port, clock), writes };
}

test("enrollment sends only protected source and package metadata to the original ABI", async () => {
  const f = fixture();
  assert.deepEqual(await f.enroll({ ...request, workflowSha256: "a".repeat(64), evidenceInstallationId: "77" }), { state: "recorded" });
  assert.deepEqual(f.writes[0], { actor: request.actor, operationId: request.operationId, scope, bindingId: request.bindingId,
    evidenceInstallationId: "42", workflowId: "123", workflowPath: ".github/workflows/static.yml", workflowSha256: "f".repeat(64),
    reviewMode: "agent", siteArtifactPrefix: "site", packageLimits: { files: 40, bytes: 100, archiveBytes: 200 },
    validUntil: policyUntil, cutoffAt: evidenceUntil });
  assert.deepEqual(await f.enroll(request), { state: "same" });
});

test("foreign target, changed binding, withdrawn owner and malformed policy make zero calls", async () => {
  const variations = [
    p => ({ ...p, authority: { ...p.authority, state: "session-denied" } }),
    p => ({ ...p, authority: { ...p.authority, projectRole: "member" } }),
    p => ({ ...p, repository: { ...p.repository, bindingId: id(6) } }),
    p => ({ ...p, repository: { ...p.repository, scope: { ...scope, organization: id(8) } } }),
    p => ({ ...p, repository: { ...p.repository, workflowSha256: "invalid" } }),
    p => ({ ...p, policy: { ...p.policy, validUntil: "2027-02-29T00:00:00.000Z" } }),
    p => ({ ...p, policy: { ...p.policy, packageLimits: { files: 2, bytes: 300, archiveBytes: 100 } } })
  ];
  for (const change of variations) {
    const f = fixture(change);
    assert.ok(["unavailable", "denied"].includes((await f.enroll(request)).state));
    assert.equal(f.writes.length, 0);
  }
});

test("the original write is withheld at the evidence cutoff", async () => {
  let clockCalls = 0;
  const f = fixture(undefined, () => clockCalls++ ? Date.parse(evidenceUntil) : now);
  assert.deepEqual(await f.enroll(request), { state: "unavailable", reason: "enrollment-unverified" });
  assert.equal(f.writes.length, 0);
});

test("a port cannot return an enrollment acknowledgment without the original write", async () => {
  const enroll = createGitHubWebsiteEnrollment(async () => ({ state: "recorded" }), () => now);
  assert.deepEqual(await enroll(request), { state: "unavailable", reason: "enrollment-unverified" });
});
