import { createServer } from "node:http";
import { Readable } from "node:stream";

// Generic Node HTTP server for the Fetch-style hosted-application
// runtime. Used by the container deployment binding; Lambda deployments
// use the gateway adapter instead. Request bodies stream through
// unbuffered so command payloads and event streams keep their bounds
// from the runtime components.

export function createHostedAppServer(runtime) {
  if (typeof runtime !== "function") throw new TypeError("Expected a hosted application runtime");
  return createServer(async (req, res) => {
    try {
      const host = req.headers.host ?? "localhost";
      const headers = new Headers();
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        headers.append(req.rawHeaders[i], req.rawHeaders[i + 1]);
      }
      const method = req.method ?? "GET";
      const withBody = !["GET", "HEAD"].includes(method);
      // The request signal is tied to client disconnect (res close abort),
      // so a departed client cancels upstream event streams immediately.
      // Non-event requests keep a bounded 120s lifetime; event streams are
      // exempt from the fixed timeout and live until disconnect/completion.
      const isEvents = (req.url ?? "/").split("?")[0] === "/api/ask/v1/events";
      const controller = new AbortController();
      const timer = isEvents ? null : setTimeout(() => controller.abort(), 120_000);
      timer?.unref?.();
      res.once("close", () => {
        if (timer) clearTimeout(timer);
        controller.abort();
      });
      const request = new Request(`https://${host}${req.url ?? "/"}`, {
        method, headers,
        ...(withBody && { body: Readable.toWeb(req), duplex: "half" }),
        signal: controller.signal,
      });
      const response = await runtime(request);
      const responseHeaders = {};
      const cookies = typeof response.headers.getSetCookie === "function"
        ? response.headers.getSetCookie() : [];
      response.headers.forEach((value, name) => {
        if (name.toLowerCase() !== "set-cookie") responseHeaders[name] = value;
      });
      if (cookies.length) responseHeaders["set-cookie"] = cookies;
      res.writeHead(response.status, responseHeaders);
      if (response.body) {
        for await (const chunk of Readable.fromWeb(response.body)) res.write(chunk);
      }
      res.end();
    } catch {
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "hosted_app_unavailable" }));
    }
  });
}

export function listenHostedAppServer(runtime, port) {
  const server = createHostedAppServer(runtime);
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, () => resolve(server));
  });
}
