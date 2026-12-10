import assert from "node:assert/strict";
import { test } from "node:test";
import { createOriginalEventFeed } from "./hosted-work-event-feed.mjs";

const endpoint = "https://project.supabase.co/rest/v1";
const context = { scope: { organization: "o", project: "p", application: "a", environment: "e" }, actorId: "actor-1", sessionId: "s-1" };
const threadId = "11111111-1111-4111-8111-111111111111";
const turnA = "22222222-2222-4222-8222-222222222222";
const turnB = "33333333-3333-4333-8333-333333333333";

function setup(rows) {
  const calls = [];
  const feed = createOriginalEventFeed({
    supabaseEndpoint: endpoint,
    delegatedToken: async () => "short-lived-user-jwt",
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      const gt = /seq=gt\.(\d+)/.exec(url);
      const visible = gt ? rows.filter(row => row.seq > Number(gt[1])) : rows;
      return { ok: true, json: async () => visible };
    },
  });
  return { feed, calls };
}

test("constructor fails closed on invalid endpoint/ports/page bound", () => {
  const base = { supabaseEndpoint: endpoint, delegatedToken: async () => "t" };
  assert.throws(() => createOriginalEventFeed({ ...base, supabaseEndpoint: "http://x/rest/v1" }), TypeError);
  assert.throws(() => createOriginalEventFeed({ ...base, delegatedToken: null }), TypeError);
  assert.throws(() => createOriginalEventFeed({ ...base, maxRecords: 5000 }), TypeError);
});

test("emits bounded records from original turns under user-JWT RLS", async () => {
  const { feed, calls } = setup([
    { id: turnA, seq: 1, role: "user", content: "hello", bundle_ref: {} },
    { id: turnB, seq: 2, role: "assistant", content: "hi", bundle_ref: {}, interactive_terminal_state: "FINAL" },
  ]);
  const iterable = await feed({ context, lease: { threadId }, cursor: null });
  const records = [];
  for await (const record of iterable) records.push(record);
  assert.deepEqual(records.map(r => r.id), [turnA, turnB]);
  assert.deepEqual(records.map(r => r.event), ["user", "FINAL"]);
  assert.equal(records[1].data.content, "hi");
  assert.match(calls[0].url, /paige_chat_turns/);
  assert.equal(calls[0].init.headers.authorization, "Bearer short-lived-user-jwt");
  assert.match(calls[0].url, /order=seq\.asc/);
});

test("cursor replays only later original events", async () => {
  const rows = [
    { id: turnA, seq: 1, role: "user", content: "a", bundle_ref: {} },
    { id: turnB, seq: 2, role: "assistant", content: "b", bundle_ref: {} },
  ];
  const { feed, calls } = setup(rows);
  const iterable = await feed({ context, lease: { threadId }, cursor: turnA });
  const records = [];
  for await (const record of iterable) records.push(record);
  assert.deepEqual(records.map(r => r.id), [turnB]);
  assert.match(calls[1].url, /seq=gt\.1/);
});

test("missing lease, invalid cursor and malformed records fail closed", async () => {
  const { feed } = setup([{ id: turnA, seq: 1, role: "unknown", content: "x", bundle_ref: {} }]);
  await assert.rejects(() => feed({ context, lease: {}, cursor: null }));
  await assert.rejects(() => feed({ context, lease: { threadId }, cursor: "bad id" }));
  await assert.rejects(async () => {
    const iterable = await feed({ context, lease: { threadId }, cursor: null });
    for await (const _ of iterable) { /* drain */ }
  });
});
