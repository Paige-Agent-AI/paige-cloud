import assert from "node:assert/strict";
import { test } from "node:test";
import { createHttpWorkPorts } from "./hosted-work-client.mjs";

const secret = "0123456789abcdef0123456789abcdef-test-secret";
const context = {
  actorId: "actor-1",
  scope: {
    organization: "10000000-0000-4000-8000-000000000001",
    project: "ask-paige",
    application: "ask-paige",
    environment: "preview",
  },
};
const clock = () => new Date(1700000000000);

test("golden vectors bind Work signatures to method, path, payload and timestamp", async () => {
  const calls = [];
  const ports = createHttpWorkPorts({
    endpoint: "https://work.example.test",
    secret,
    clock,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith("/commands")) {
        return { status: 202, text: async () => JSON.stringify({ accepted: true }) };
      }
      return {
        ok: true,
        body: new ReadableStream({
          start(controller) {
            controller.close();
          },
        }),
      };
    },
  });

  const action = { command: "ask_send", args: { chatId: null, message: "hello" } };
  const invoked = await ports.invokeOriginal(context, action, "nonce-1");
  assert.deepEqual(invoked, { status: 202, body: { accepted: true } });
  assert.equal(calls[0].url, "https://work.example.test/commands");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(
    calls[0].init.body,
    JSON.stringify({ context, action, nonce: "nonce-1" }),
  );
  assert.equal(calls[0].init.headers["x-paige-work-timestamp"], "1700000000");
  assert.equal(
    calls[0].init.headers["x-paige-work-signature"],
    "25e8c7bcc90482d2f0ccdce43a867191c5511829b3b474476ffbb9c8bd630d8a",
  );

  const stream = await ports.openOriginalEvents(context, "evt-1");
  assert.ok(stream instanceof ReadableStream);
  await stream.cancel();
  assert.equal(calls[1].url, "https://work.example.test/events");
  assert.equal(calls[1].init.headers["last-event-id"], "evt-1");
  // G1: the exact signed payload text rides in the payload header so the
  // host can verify the HMAC and re-derive authority before subscribing.
  assert.equal(
    Buffer.from(calls[1].init.headers["x-paige-work-payload"], "base64url").toString("utf8"),
    JSON.stringify({ context, cursor: "evt-1" }),
  );
  assert.equal(calls[1].init.headers["x-paige-work-timestamp"], "1700000000");
  assert.equal(
    calls[1].init.headers["x-paige-work-signature"],
    "b9038810e1325d775cc725ad392a2769c424418856ece71c84b2de51d2a8caa6",
  );
});
