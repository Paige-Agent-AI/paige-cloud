import assert from "node:assert/strict";
import test from "node:test";
import { createProductionConversationGateway } from "./gateway.mjs";
import { createProductionConversationDataPort } from "./data-port.mjs";
import { createProductionConversationWriteAccess } from "./write-access.mjs";
import { createProductionConversationSubject } from "../../../../owner-view/aws-accounts/production-conversation-subject.mjs";

const account = "123456789012";
const apiId = "a123456789";
const origin = "https://app.customer.com";
const functionArn = "arn:aws:lambda:us-east-2:" + account + ":function:production-conversation";
const actor = "00000000-0000-4000-8000-000000000001";
const otherActor = "00000000-0000-4000-8000-000000000006";
const organization = "00000000-0000-4000-8000-000000000002";
const chatId = "00000000-0000-4000-8000-000000000003";
const intentId = "00000000-0000-4000-8000-000000000004";
const workId = "00000000-0000-4000-8000-000000000005";
const cursor = "00000000-0000-4000-8000-000000000007";
const scope = { organization, project: "project", application: "app", environment: "production" };
const requestContext = { apiId, domainName: apiId + ".execute-api.us-east-2.amazonaws.com", stage: "$default" };
const execution = { functionVersion: "3", invokedFunctionArn: functionArn + ":3" };
const browserScope = "c".repeat(64);
const scopeHeader = "x-paige-conversation-scope";

function makeRequest(path, method, request = {}) {
  const routeKey = method + " " + path;
  return {
    version: "2.0", routeKey, rawPath: path,
    requestContext: { ...requestContext, routeKey, http: { method }, authorizer: { lambda: {
      productionScope: organization + "/project/app/production", productionActor: actor, productionSession: "a".repeat(64),
      productionBrowserScope: browserScope,
    } } },
    headers: { "x-paige-cloud-hosted-origin": origin,
      ...(method === "POST" && { origin, "content-type": "application/json; charset=utf-8" }) },
    ...request,
  };
}

function command(command, args = {}) {
  return makeRequest("/api/ask/v1/commands", "POST", { body: JSON.stringify({ command, args }) });
}
function events(position) {
  const event = makeRequest("/api/ask/v1/events", "GET", { rawQueryString: "chat_id=" + chatId + "&intent_id=" + intentId });
  if (position) event.headers["last-event-id"] = position;
  return event;
}

function setup(writeAccess) {
  const state = { available: true, queries: [], drift: false, work: {
    workId, turnId: intentId, requestId: intentId, workVersion: 3, workAttempt: 1, status: "succeeded",
  } };
  const gateway = createProductionConversationGateway({ apiId, origin, scope, functionArn, writeAccess,
    async nativeRead(context, operation, input, signal) {
      assert.deepEqual(context.scope, scope);
      assert.equal(signal.aborted, false);
      state.queries.push({ actor: context.actorId, operation, input });
      if (operation === "verify_subject") {
        return state.available && context.actorId === actor ? { current: true, actorId: actor, tenantId: organization } : null;
      }
      if (operation === "chat_list") return [{ id: chatId, title: "Existing chat", message_count: 1 }];
      if (operation === "chat_select") return input.chatId === null || input.chatId === chatId ? [] : null;
      if (operation === "read_work") return state.work;
      if (operation === "read_page") {
        if (input.after !== null && input.after !== cursor) return null;
        const work = state.work;
        const page = { chatId, intentId, after: input.after, work,
          event: input.after ? null : { event: "FINAL", id: cursor, data: {
            role: "assistant", thread_id: chatId, interactive_intent_id: intentId, turn_id: cursor, content: "Recorded original reply",
          } },
          provenance: { cursor, servingIdentity: { ...work, ...scope, workVersion: 2 } },
        };
        if (state.drift) state.work = { ...work, workAttempt: work.workAttempt + 1 };
        return page;
      }
      assert.fail("Unexpected operation: " + operation);
    },
  });
  return { state, run: event => gateway(event, execution) };
}

test("signed-in clients read the original list and selected chat; foreign scope and writes are denied", async () => {
  const f = setup();
  const requestedList = command("chat_list");
  requestedList.headers[scopeHeader] = "d".repeat(64);
  const list = await f.run(requestedList);
  assert.equal(list.statusCode, 200);
  assert.equal(JSON.parse(list.body)[0].id, chatId);
  assert.match(list.headers["cache-control"], /no-store/);
  assert.equal(list.headers[scopeHeader], browserScope);
  const selected = await f.run(command("chat_select", { id: chatId }));
  assert.equal(selected.body, "[]");
  assert.equal(selected.headers[scopeHeader], undefined);
  const legacy = command("chat_list");
  delete legacy.requestContext.authorizer.lambda.productionBrowserScope;
  const legacyList = await f.run(legacy);
  assert.equal(legacyList.statusCode, 200);
  assert.equal(legacyList.headers[scopeHeader], undefined);
  assert.equal((await f.run(command("chat_select"))).body, "[]");
  assert.equal((await f.run(command("chat_select", { id: otherActor }))).statusCode, 404);
  assert.equal((await f.run(command("chat_list", { organization }))).statusCode, 400);
  assert.equal((await f.run(command("ask_send", { message: "never sent" }))).statusCode, 400);
  assert.equal((await f.run(command("ask_status"))).statusCode, 503);
  const foreign = command("chat_list");
  foreign.requestContext.authorizer.lambda.productionActor = otherActor;
  const denied = await f.run(foreign);
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.headers[scopeHeader], undefined);
  assert.equal(f.state.queries.some(call => call.operation === "ask_send"), false);
});

test("one scoped send uses the original Work receipt only after the current production selection is proven", async () => {
  const selection = { model: "test-approved-model", artifactDigest: "b".repeat(64), servingRelease: "release-1", contractRevision: "v1" };
  const route = { ...selection, provider: "paige_cloud", fallback: false, eligible: true, conversationMounted: true,
    scope, actorId: actor, sessionId: "a".repeat(64), tenantId: organization,
    expiresAt: Date.now() + 25_000, contextBytes: 200, codingTier: 1, tools: false };
  const writes = [];
  const writer = createProductionConversationWriteAccess({ selection,
    resourceArn: "arn:aws:rds:us-east-2:" + account + ":cluster:current-primary",
    secretArn: "arn:aws:secretsmanager:us-east-2:" + account + ":secret:paige-cloud/production-conversation-send-abc123",
    async readServing() { return route; },
    async executeStatement(input) {
      writes.push(input);
      return { formattedRecords: JSON.stringify([{ result: JSON.stringify({ chat_id: chatId, turn_id: intentId,
        work: { workId, requestId: intentId }, replayed: writes.length > 1 }) }]) };
    },
  });
  const f = setup(writer);
  const text = "one original reply";
  const send = command("ask_send", { chatId: null, message: text });
  const key = "unique-accepted-intent";
  assert.equal((await f.run(send)).statusCode, 400);
  assert.equal(writes.length, 0);
  send.headers["idempotency-key"] = key;
  assert.equal((await f.run(send)).statusCode, 403);
  send.headers[scopeHeader] = "d".repeat(64);
  assert.equal((await f.run(send)).statusCode, 403);
  assert.equal(writes.length, 0);
  assert.equal(f.state.queries.length, 0);
  const legacyStatus = command("ask_status");
  delete legacyStatus.requestContext.authorizer.lambda.productionBrowserScope;
  assert.equal((await f.run(legacyStatus)).statusCode, 503);
  send.headers[scopeHeader] = (await f.run(command("chat_list"))).headers[scopeHeader];
  assert.equal(JSON.parse((await f.run(command("ask_status"))).body).catalog[0].id, selection.model);
  const first = await f.run(send);
  assert.equal(first.statusCode, 202);
  assert.equal(first.headers[scopeHeader], undefined);
  assert.deepEqual(JSON.parse(first.body), { chat_id: chatId, turn_id: intentId });
  assert.equal((await f.run(send)).body, first.body);
  assert.match(writes[0].sql, /run_verified_production_conversation_send_v1/);
  assert.deepEqual(JSON.parse(writes[0].parameters.find(x => x.name === "input").value.stringValue),
    { chatId: null, requestKey: key, message: text });
  assert.deepEqual(writes[0].parameters.find(x => x.name === "input"), writes[1].parameters.find(x => x.name === "input"));
  route.scope = { ...scope, environment: "preview" };
  assert.equal((await f.run(send)).statusCode, 403);
  assert.equal((await f.run(command("ask_status"))).statusCode, 503);
  assert.equal(writes.length, 2);
});

test("the uncached Accounts decision admits history and reconnect only while both authorities are current", async () => {
  const f = setup();
  const accountsArn = "arn:aws:lambda:us-east-2:" + account + ":function:accounts";
  const edgeKey = "fixture-only-production-conversation-edge";
  const cookie = "__Host-paige_cloud_session=fixture.account.token";
  let registered = true;
  const authorize = createProductionConversationSubject({ apiId, origin, scope, edgeKey, functionArn: accountsArn,
    sessionToken: ({ cookies }) => cookies.includes(cookie) ? "fixture.account.token" : null,
    async resolveAccount() { return actor; },
    async readApplications() { return registered ? [{ id: scope.application, environments: ["production"] }] : []; },
  });
  const authorizeExecution = { functionVersion: "4", invokedFunctionArn: accountsArn + ":4" };
  async function request(event, signedIn = true) {
    const { authorizer: _authorizer, ...context } = event.requestContext;
    const decision = await authorize({ ...event, type: "REQUEST", requestContext: context,
      routeArn: "arn:aws:execute-api:us-east-2:" + account + ":" + apiId + "/$default/" + context.http.method + event.rawPath,
      cookies: signedIn ? [cookie] : [], headers: { ...event.headers, "x-paige-cloud-conversation-edge": edgeKey },
    }, authorizeExecution);
    if (!decision.isAuthorized) return null;
    return f.run({ ...event, requestContext: { ...context, authorizer: { lambda: decision.context } } });
  }
  assert.equal(await request(command("chat_list"), false), null);
  assert.equal(f.state.queries.length, 0);
  const history = await request(command("chat_list"));
  assert.equal(history.statusCode, 200);
  assert.match(history.headers[scopeHeader], /^[a-f0-9]{64}$/);
  assert.match((await request(events())).body, /event: FINAL/);
  assert.doesNotMatch((await request(events(cursor))).body, /event: FINAL/);
  f.state.available = false;
  const denied = await request(command("chat_list"));
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.headers[scopeHeader], undefined);
  const reads = f.state.queries.length;
  registered = false;
  assert.equal(await request(events(cursor)), null);
  assert.equal(f.state.queries.length, reads);
});

test("an original recorded FINAL reopens with an acknowledged cursor and no second FINAL", async () => {
  const f = setup();
  const result = await f.run(events());
  assert.equal(result.statusCode, 200);
  assert.match(result.headers["content-type"], /text\/event-stream/);
  assert.match(result.body, /event: FINAL\ndata: .*Recorded original reply/);
  assert.match(result.body, new RegExp("id: " + cursor));
  const reconnect = await f.run(events(cursor));
  assert.equal(reconnect.statusCode, 200);
  assert.match(reconnect.body, /event: ready/);
  assert.doesNotMatch(reconnect.body, /FINAL|Recorded original reply/);
  assert.equal((await f.run(events(otherActor))).statusCode, 404);
  assert.deepEqual(new Set(f.state.queries.map(call => call.operation)), new Set(["verify_subject", "read_work", "read_page"]));
});

test("a changed Work attempt is withheld before the event page leaves the gateway", async () => {
  const f = setup();
  f.state.drift = true;
  const result = await f.run(events());
  assert.equal(result.statusCode, 404);
  assert.doesNotMatch(result.body, /Recorded original reply/);
});

test("the Data API transport reaches only the confined production read entry", async () => {
  const requests = [];
  const send = createProductionConversationDataPort({
    resourceArn: "arn:aws:rds:us-east-2:" + account + ":cluster:current-primary",
    secretArn: "arn:aws:secretsmanager:us-east-2:" + account + ":secret:paige-cloud/production-conversation-read-abc123",
    async executeStatement(request) {
      requests.push(request);
      return { formattedRecords: JSON.stringify([{ result: "[]" }]) };
    },
  });
  const context = { actorId: actor, scope, sessionId: "a".repeat(64), expiresAt: Date.now() + 7_000 };
  const signal = new AbortController().signal;
  assert.deepEqual(await send(context, "chat_list", {}, signal), []);
  assert.match(requests[0].sql, /private\.run_verified_production_conversation_reads_v1/);
  assert.equal(requests[0].formatRecordsAs, "JSON");
  assert.equal(requests[0].parameters.find(p => p.name === "environment").value.stringValue, "production");
  assert.equal(await send(context, "ask_send", {}, signal), null);
  assert.equal(await send({ ...context, scope: { ...scope, environment: "preview" } }, "chat_list", {}, signal), null);
  assert.equal(requests.length, 1);
});
