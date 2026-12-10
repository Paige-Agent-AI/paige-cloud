import assert from "node:assert/strict";
import { test } from "node:test";
import { createAskWorkHost } from "./hosted-ask-work-adapter.mjs";
import { createOriginalAskWorkPorts } from "./hosted-ask-work-adapter-ports.mjs";

const endpoint = "https://project.supabase.co/rest/v1";
const context = Object.freeze({
  scope: { organization: "org-1", project: "ask-paige", application: "ask-paige", environment: "preview" },
  actorId: "22222222-2222-4222-8222-222222222222", sessionId: "session-1",
});
const chatId = "11111111-1111-4111-8111-111111111111";
const eventId = "66666666-6666-4666-8666-666666666666";
const work = {
  scope: context.scope, actorId: context.actorId, chatId,
  workId: "44444444-4444-4444-8444-444444444444", workVersion: 1, workAttempt: 1,
};

function adapterFor(events) {
  return createAskWorkHost(createOriginalAskWorkPorts({
    supabaseEndpoint: endpoint,
    delegatedToken: async () => "jwt",
    authorityMonitor: { isCurrent: async () => true, signalFor: () => new AbortController().signal },
    fetchImpl: async url => {
      if (url.includes("paige_hosted_work_recorded")) {
        return { ok: true, json: async () => ({ outcome: "recorded", work, cursor: null, events }) };
      }
      return { ok: true, json: async () => [] };
    },
  }));
}

async function recordedText(data, includeData = true) {
  const event = { id: eventId };
  if (includeData) event.data = data;
  const recorded = await adapterFor([event]).openRecordedWork(context, { chatId, after: null }, new AbortController().signal);
  let text = "";
  const reader = recorded.events.getReader();
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    text += new TextDecoder().decode(part.value);
  }
  return text;
}

async function rejectedData(data, includeData = true) {
  const event = { id: eventId };
  if (includeData) event.data = data;
  const recorded = await adapterFor([event]).openRecordedWork(context, { chatId, after: null }, new AbortController().signal);
  await assert.rejects(async () => { await recorded.events.getReader().read(); });
}

test("strict JSON event serialization preserves every valid JSON value verbatim", async () => {
  const valid = [null, true, false, 0, -1, 1.25, "", "hello", "a\nb", "a\rb", "a\0b", [], {}, [1, 2], { a: [true, null], b: "x" }];
  for (const value of valid) {
    const text = await recordedText(value);
    assert.ok(text.includes(`id: ${eventId}\ndata: ${JSON.stringify(value)}\n\n`));
  }
});

test("non-JSON JavaScript values are rejected, not silently rewritten", async () => {
  const hole = [1, , 3]; // eslint-disable-line no-sparse-arrays
  const circular = {};
  circular.self = circular;
  await rejectedData(undefined);
  await rejectedData(BigInt(1));
  await rejectedData(NaN);
  await rejectedData(Infinity);
  await rejectedData(-Infinity);
  await rejectedData(() => {});
  await rejectedData(Symbol("x"));
  await rejectedData({ a: undefined });
  await rejectedData({ a: BigInt(1) });
  await rejectedData({ a: () => {} });
  await rejectedData([undefined]);
  await rejectedData([1, undefined]);
  await rejectedData(hole);
  await rejectedData(circular);
  await rejectedData({ toJSON() { return {}; } });
  await rejectedData(new Date());
  await rejectedData(undefined, false); // missing data, not explicit undefined

  const customPrototypeArray = [1, 2];
  Object.setPrototypeOf(customPrototypeArray, {});
  await rejectedData(customPrototypeArray);
  await rejectedData({ nested: customPrototypeArray });

  const mutatingGetter = {};
  Object.defineProperty(mutatingGetter, "a", { enumerable: true, get() { return 1; } });
  await rejectedData(mutatingGetter); // reject accessors; never check one value then serialize another

  const nonEnumerableInvalid = {};
  Object.defineProperty(nonEnumerableInvalid, "a", { value: undefined, enumerable: false });
  await rejectedData(nonEnumerableInvalid); // JSON.stringify would silently drop this property
  const nonEnumerableArrayProp = [1];
  Object.defineProperty(nonEnumerableArrayProp, "extra", { value: 1, enumerable: false });
  await rejectedData(nonEnumerableArrayProp);
});
