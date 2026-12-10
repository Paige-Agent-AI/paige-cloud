import assert from "node:assert/strict";
import { test } from "node:test";
import { createHostedAppServer } from "./hosted-app-server.mjs";

test("SSE responses stream incrementally", async () => {
  const encoder = new TextEncoder();
  let emitSecond;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode("event: ready\ndata: {}\n\n"));
      emitSecond = () => {
        controller.enqueue(encoder.encode("id: evt-1\nevent: turn.done\ndata: {}\n\n"));
        controller.close();
      };
    },
  });
  const server = createHostedAppServer(async () => new Response(stream, {
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  }));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/ask/v1/events`);
    assert.equal(response.status, 200);
    const reader = response.body.getReader();
    const first = await reader.read();
    assert.match(new TextDecoder().decode(first.value), /event: ready/);
    emitSecond();
    const second = await reader.read();
    assert.match(new TextDecoder().decode(second.value), /id: evt-1/);
    assert.equal((await reader.read()).done, true);
  } finally {
    server.close();
  }
});
