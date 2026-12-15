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
      if (url.includes("paige_chat_threads")) return { ok: true, json: async () => [{ id: threadId, caller_user_id: context.actorId, audience: "workspace", is_archived: false }] };
      if (url.includes("paige_chat_turns") && /select=id,seq&/.test(url)) {
        const idMatch = /id=eq\.([^&]+)/.exec(url);
        const id = idMatch ? decodeURIComponent(idMatch[1]) : null;
        return { ok: true, json: async () => rows.filter(row => row.id === id).slice(0, 1).map(row => ({ id: row.id, seq: row.seq })) };
      }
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
  assert.match(calls.find(call => call.url.includes("paige_chat_turns")).url, /paige_chat_turns/);
  assert.equal(calls[0].init.headers.authorization, "Bearer short-lived-user-jwt");
  assert.match(calls.find(call => call.url.includes("paige_chat_turns")).url, /order=seq\.asc/);
});

test("terminal record correlates authoritative turn and original request intent", async () => {
  const intent = "44444444-4444-4444-8444-444444444444";
  const { feed } = setup([
    { id: turnB, seq: 2, role: "assistant", content: "done", bundle_ref: {}, interactive_terminal_state: "FINAL", interactive_intent_id: intent },
  ]);
  const iterable = await feed({ context, lease: { threadId }, cursor: null });
  const records = [];
  for await (const record of iterable) records.push(record);
  assert.equal(records.length, 1);
  assert.equal(records[0].event, "FINAL");
  assert.equal(records[0].data.turn_id, turnB);
  assert.equal(records[0].data.interactive_intent_id, intent);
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
  assert.match(calls.find(call => /seq=gt\.1/.test(call.url)).url, /seq=gt\.1/);
});

test("cursor beyond the first page resolves independently and replays the remainder", async () => {
  const rows = Array.from({ length: 250 }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    seq: i + 1, role: i % 2 ? "assistant" : "user", content: `turn ${i + 1}`, bundle_ref: {},
  }));
  const calls = [];
  const feed = createOriginalEventFeed({
    supabaseEndpoint: endpoint,
    delegatedToken: async () => "short-lived-user-jwt",
    maxRecords: 200,
    fetchImpl: async url => {
      calls.push(url);
      if (url.includes("paige_chat_threads")) return { ok: true, json: async () => [{ id: threadId, caller_user_id: context.actorId, audience: "workspace", is_archived: false }] };
      if (/id=eq\./.test(url) && /paige_chat_turns\?select=id,seq/.test(url)) {
        const id = decodeURIComponent(/id=eq\.([^&]+)/.exec(url)[1]);
        const found = rows.find(row => row.id === id);
        return { ok: true, json: async () => found ? [{ id: found.id, seq: found.seq }] : [] };
      }
      const gt = /seq=gt\.(\d+)/.exec(url);
      const visible = gt ? rows.filter(row => row.seq > Number(gt[1])) : rows;
      return { ok: true, json: async () => visible.slice(0, 200) };
    },
  });
  const iterable = await feed({ context, lease: { threadId }, cursor: rows[200].id }); // seq 201
  const recovered = [];
  for await (const record of iterable) recovered.push(record);
  assert.equal(recovered.length, 49); // N=250, cursor seq=201 -> 49
  assert.equal(recovered[0].id, rows[201].id);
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