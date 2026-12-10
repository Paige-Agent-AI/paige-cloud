import assert from "node:assert/strict";
import { test } from "node:test";
import { apiGatewayResponseFromFetch, requestFromApiGatewayEvent } from "./fetch-event-adapter.mjs";

test("gateway events become fetch requests with query, cookies and decoded bodies", async () => {
  const event = {
    requestContext: { http: { method: "POST" } },
    rawPath: "/api/ask/v1/commands",
    rawQueryString: "a=1&b=two",
    headers: { host: "app.example.test", origin: "https://app.example.test", "content-type": "application/json" },
    cookies: ["session=one", "other=two"],
    body: Buffer.from(JSON.stringify({ command: "chat_list" })).toString("base64"),
    isBase64Encoded: true,
  };
  const request = requestFromApiGatewayEvent(event);
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://app.example.test/api/ask/v1/commands?a=1&b=two");
  assert.equal(request.headers.get("cookie"), "session=one; other=two");
  assert.deepEqual(await request.json(), { command: "chat_list" });
});

test("fetch responses become gateway responses with cookies separated", async () => {
  const headers = new Headers({ "content-type": "application/json", "x-fixture": "yes" });
  headers.append("set-cookie", "session=one; HttpOnly");
  headers.append("set-cookie", "other=two; HttpOnly");
  const response = new Response(JSON.stringify({ ok: true }), { status: 202, headers });
  const converted = await apiGatewayResponseFromFetch(response);
  assert.equal(converted.statusCode, 202);
  assert.deepEqual(JSON.parse(converted.body), { ok: true });
  assert.equal(converted.isBase64Encoded, false);
  assert.equal(converted.headers["x-fixture"], "yes");
  assert.equal(converted.headers["set-cookie"], undefined);
  assert.deepEqual(converted.cookies, ["session=one; HttpOnly", "other=two; HttpOnly"]);
});
