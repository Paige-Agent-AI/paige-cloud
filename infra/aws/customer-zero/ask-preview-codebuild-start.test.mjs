import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createAskPreviewCodeBuildStart, codeBuildStartNotSent } from "./ask-preview-codebuild-start.mjs";

const now = Date.parse("2026-12-11T05:30:00Z");
const host = "codebuild.us-east-2.amazonaws.com";
const role = "ask-preview-build-sender";
const projectName = "paige-cloud-ask-preview-build-runner";
const selection = {
  work: { operationId: "a675a5fb-980c-4faa-83c0-1ee692c6c8d0", workId: "243e8bf0-8174-44ff-a76b-f042f30b2380",
    markedVersion: "2", attempt: 1 },
  sendId: "a23467cd-8573-431c-afeb-367a8fe1bd93",
  caller: { arn: `arn:aws:sts::915087794461:assumed-role/${role}/pilot`, principalId: "AROAPILOT:pilot",
    accessKeyIdSha256: createHash("sha256").update("fixture-only").digest("hex") },
  sentNotAfter: now + 5_000,
};
const request = { projectName, idempotencyToken: "retained-operation-token" };
const provider = { build: { id: projectName + ":3982c023-5f3a-463d-ae28-84411e9519db" } };

function fixture({ providerSend = () => provider, tweakWire = () => {}, canSend = () => true, tweakIdentity = () => {},
  tweakCredentials = () => {}, duplicateHandler = false } = {}) {
  const calls = { clients: [], identity: [], authorized: [], start: [] };
  let time = now;
  class Command {
    constructor(input) { this.input = input; }
  }
  class STSClient {
    constructor(config) { calls.clients.push(config); }
    async send(command, { abortSignal }) {
      calls.identity.push({ input: command.input, abortSignal });
      const identity = { Account: "915087794461", Arn: selection.caller.arn, UserId: selection.caller.principalId };
      tweakIdentity(identity);
      return identity;
    }
  }
  class CodeBuildClient {
    constructor(config) { calls.clients.push(config); this.config = config; }
    async send(command, options) {
      const wire = { protocol: "https:", hostname: host, method: "POST", path: "/",
        headers: { "x-amz-target": "CodeBuild_20161006.StartBuild" }, body: JSON.stringify(command.input) };
      tweakWire(wire);
      const response = await this.config.requestHandler.handle(wire, options);
      if (duplicateHandler) await this.config.requestHandler.handle(wire, options);
      return response;
    }
  }
  const start = createAskPreviewCodeBuildStart({
    STSClient, CodeBuildClient, GetCallerIdentityCommand: Command, StartBuildCommand: Command,
    getCredentials() {
      const credentials = { accessKeyId: "fixture-only", secretAccessKey: "fixture-only", sessionToken: "fixture-only",
        expiration: new Date(now + 30_000) };
      tweakCredentials(credentials);
      return credentials;
    },
    async canSend(fence, signal) {
      calls.authorized.push({ fence, signal });
      return await canSend(() => { time = selection.sentNotAfter; });
    },
    httpHandler: {
      handle(wire, options) { calls.start.push({ wire, options }); return providerSend(); },
    },
    clock: () => time,
    senderRole: role,
  });
  return { start, calls };
}

test("pins one temporary AWS identity, one Ohio request and the exact original send fence", async () => {
  const f = fixture();
  assert.deepEqual(await f.start(request, selection), provider);
  assert.equal(f.calls.identity.length, 1);
  assert.equal(f.calls.start.length, 1);
  assert.equal(f.calls.clients[0].credentials, f.calls.clients[1].credentials);
  assert.ok(f.calls.clients.every(x => x.region === "us-east-2" && x.maxAttempts === 1));
  assert.deepEqual(f.calls.clients.map(x => x.endpoint), ["https://sts.us-east-2.amazonaws.com", "https://" + host]);
  assert.deepEqual(f.calls.authorized[0].fence, { request, ...selection });
  assert.equal(f.calls.start[0].options.abortSignal, f.calls.authorized[0].signal);
  assert.deepEqual(JSON.parse(f.calls.start[0].wire.body), request);
});

for (const [name, adjust] of [
  ["AWS session substitution", { tweakIdentity: value => { value.UserId = "AROAOTHER:pilot"; } }],
  ["a different issuance under the same role and session name", { tweakCredentials: value => { value.accessKeyId = "other-fixture"; } }],
  ["temporary credentials expire too early", { tweakCredentials: value => { value.expiration = new Date(now + 3_000); } }],
  ["endpoint substitution", { tweakWire: wire => { wire.hostname = "codebuild.us-east-1.amazonaws.com"; } }],
  ["provider overrides", { tweakWire: wire => { wire.body = JSON.stringify({ ...request, buildspecOverride: "other" }); } }],
  ["withdrawal before network send", { canSend: () => false }],
  ["cutoff crosses during authority read", { canSend: advance => { advance(); return true; } }],
]) {
  test(`proves pre-transport refusal after ${name}`, async () => {
    const f = fixture(adjust);
    assert.equal(await f.start(request, selection), codeBuildStartNotSent);
    assert.equal(f.calls.start.length, 0);
  });
}

test("a transport error or second handler after entry never claims that nothing was sent", async () => {
  const lost = fixture({ providerSend: () => { throw new Error("acknowledgment lost"); } });
  await assert.rejects(lost.start(request, selection), /acknowledgment lost/);
  assert.equal(lost.calls.start.length, 1);
  const duplicate = fixture({ duplicateHandler: true });
  await assert.rejects(duplicate.start(request, selection), /already evaluated/);
  assert.equal(duplicate.calls.start.length, 1);
});

test("the deadline settles before a late authority answer and holds unknown after provider entry", async () => {
  const short = { ...selection, sentNotAfter: now + 20 };
  const late = fixture({ canSend: async () => { await delay(60); return true; } });
  assert.equal(await late.start(request, short), codeBuildStartNotSent);
  await delay(65);
  assert.equal(late.calls.start.length, 0);

  const started = fixture({ providerSend: async () => { await delay(60); return provider; } });
  await assert.rejects(started.start(request, short), { name: "TimeoutError" });
  assert.equal(started.calls.start.length, 1);
});
