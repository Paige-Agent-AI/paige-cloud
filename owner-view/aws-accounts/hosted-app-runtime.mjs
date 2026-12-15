import { createHostedAskTransport } from "./hosted-ask-transport.mjs";
import { createHostedApplicationPreview } from "./hosted-application-preview.mjs";
import { parseHostedAppConfig } from "./hosted-app-config.mjs";

// Generic composition of the recovered hosted-application components.
//
// The same factory serves every application and environment. Which scope
// is admitted, which origins are trusted, and which protected ports back
// the deployment arrive only through configuration and injected ports.
// The Ask command/event routes are reserved before application serving,
// so a customer bundle can never shadow the platform API routes, and API
// paths outside the admitted Ask routes are never served as application
// content. Missing ports fail closed at construction.

const quietHeaders = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
const askCommandPath = "/api/ask/v1/commands";
const askEventsPath = "/api/ask/v1/events";

function bodyless(status) {
  return new Response(null, { status, headers: quietHeaders });
}

export function createHostedAppRuntime(configInput, ports = {}) {
  const config = configInput?.origin ? parseHostedAppConfig(configInput) : configInput;
  if (!config || typeof config !== "object" || !config.scope) {
    throw new TypeError("Expected a parsed hosted application configuration");
  }
  const { resolveServing, readManifest, readObject } = ports;
  if (![resolveServing, readManifest, readObject].every(port => typeof port === "function")) {
    throw new TypeError("Expected the protected release serving ports");
  }
  const serveApplication = createHostedApplicationPreview({
    origin: config.origin,
    accountsOrigin: config.accountsOrigin,
    scope: config.scope,
    resolveServing, readManifest, readObject,
  });
  let handleAsk = null;
  if (config.askApi) {
    const { resolveSession, invokeOriginal, openOriginalEvents } = ports;
    if (![resolveSession, invokeOriginal, openOriginalEvents].every(port => typeof port === "function")) {
      throw new TypeError("Expected the original authenticated Ask ports for an askApi deployment");
    }
    handleAsk = createHostedAskTransport({
      origin: config.origin,
      scope: config.scope,
      resolveSession, invokeOriginal, openOriginalEvents,
    });
  }

  return async function handleHostedApp(request) {
    let url;
    try {
      url = new URL(request.url);
    } catch {
      return bodyless(404);
    }
    if (url.origin !== config.origin) return bodyless(404);
    if (request.method === "GET" && url.pathname === "/healthz") {
      return new Response("ok\n", {
        headers: { ...quietHeaders, "content-type": "text/plain; charset=utf-8" },
      });
    }
    const isAskRoute = url.pathname === askCommandPath || url.pathname === askEventsPath;
    if (isAskRoute) return handleAsk ? handleAsk(request) : bodyless(404);
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return bodyless(404);
    return serveApplication(request);
  };
}
