import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { normalizeDomainHostname } from "./domain-dns-provider.mjs";

const actorPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const denied = Object.freeze({ isAuthorized: false });
const routes = new Set(["POST /api/ask/v1/commands", "GET /api/ask/v1/events"]);
const maxCookieLines = 12;
const maxCookieLineBytes = 8_192;
const maxCookiePairs = 64;

// API Gateway HTTP API v2 REQUEST events send the Cookie header twice:
// parsed in `cookies` and raw in `headers.cookie`. Accept that standard shape
// only when both views agree exactly; reject conflicting carriers so a request
// can never present different sessions to different checks.
export function normalizeRequestCookies(event) {
  const hasArray = event?.cookies !== undefined;
  const headerCookie = event?.headers && typeof event.headers === "object"
    ? event.headers.cookie : undefined;
  const hasHeader = headerCookie !== undefined;
  if (!hasArray && !hasHeader) return { cookies: [] };
  const collect = (lines, splitCommas) => {
    if (!Array.isArray(lines) || lines.length === 0 || lines.length > maxCookieLines) return null;
    const pairs = [];
    for (const line of lines) {
      if (typeof line !== "string" || line.length > maxCookieLineBytes) return null;
      for (const segment of splitCommas ? line.split(",") : [line]) {
        const trimmedSegment = segment.trim();
        if (!trimmedSegment) continue;
        if (trimmedSegment.length > maxCookieLineBytes) return null;
        for (const part of trimmedSegment.split(";")) {
          const trimmed = part.trim();
          if (!trimmed) continue;
          pairs.push(trimmed);
          if (pairs.length > maxCookiePairs) return null;
        }
      }
    }
    return pairs;
  };
  let fromArray = null;
  if (hasArray) {
    fromArray = collect(event.cookies, false);
    if (!fromArray) return { error: "invalid" };
  }
  let fromHeader = null;
  if (hasHeader) {
    if (typeof headerCookie !== "string" || headerCookie.length === 0 ||
        headerCookie.length > maxCookieLineBytes * maxCookieLines) return { error: "invalid" };
    fromHeader = collect([headerCookie], true);
    if (!fromHeader || fromHeader.length === 0) return { error: "invalid" };
  }
  if (fromArray && fromHeader) {
    if (fromArray.length !== fromHeader.length ||
        fromArray.some((pair, index) => pair !== fromHeader[index])) {
      return { error: "ambiguous" };
    }
    return { cookies: fromArray };
  }
  return { cookies: fromArray ?? fromHeader };
}

export function createProductionConversationSubject({ apiId, functionArn, origin, scope, edgeKey, resolveAccount,
  sessionToken, readApplications, reportDenial = () => {} }) {
  const hostname = typeof origin === "string" && origin.startsWith("https://") ? origin.slice(8) : "";
  const fn = /^arn:aws:lambda:us-east-2:([0-9]{12}):function:[A-Za-z0-9_-]{1,64}$/.exec(functionArn ?? "");
  if (!fn || !/^[a-z0-9]{10}$/.test(apiId ?? "") || normalizeDomainHostname(hostname) !== hostname ||
      !actorPattern.test(scope?.organization ?? "") || !slug.test(scope.project ?? "") ||
      !slug.test(scope.application ?? "") || scope.environment !== "production" ||
      typeof edgeKey !== "string" || Buffer.byteLength(edgeKey) < 32 ||
      ![resolveAccount, sessionToken, readApplications, reportDenial].every(port => typeof port === "function")) {
    throw new TypeError("Expected an exact registered production Conversation authorizer");
  }
  const edge = Buffer.from(edgeKey);
  const domain = apiId + ".execute-api.us-east-2.amazonaws.com";
  const routePrefix = "arn:aws:execute-api:us-east-2:" + fn[1] + ":" + apiId + "/$default/";
  const { organization, project, application, environment } = scope;
  const productionScope = [organization, project, application, environment].join("/");

  return async function authorize(event, execution) {
    const request = event?.requestContext;
    const header = event?.headers?.["x-paige-cloud-conversation-edge"];
    if (request?.apiId !== apiId || typeof header !== "string" || Buffer.byteLength(header) !== edge.length ||
        !timingSafeEqual(Buffer.from(header), edge)) return denied;

    function deny(reason) {
      reportDenial(reason);
      return denied;
    }

    if (event.type !== "REQUEST" || event.version !== "2.0" ||
        request.domainName !== domain || request.stage !== "$default" || !/^[1-9][0-9]*$/.test(execution?.functionVersion ?? "") ||
        execution.invokedFunctionArn !== functionArn + ":" + execution.functionVersion ||
        event.routeKey !== request.routeKey || !routes.has(event.routeKey)) return deny("request_envelope");
    const [method, path] = event.routeKey.split(" ");
    const browserOrigin = event.headers?.origin;
    if (event.rawPath !== path || request.http?.method !== method || event.routeArn !== routePrefix + method + path ||
        event.headers?.["x-paige-cloud-hosted-origin"] !== origin ||
        (method === "POST" ? browserOrigin !== origin : browserOrigin != null && browserOrigin !== origin)) {
      return deny("request_route_or_origin");
    }

    const parsedCookies = normalizeRequestCookies(event);
    if (parsedCookies.error === "ambiguous") return deny("ambiguous_session_format");
    if (parsedCookies.error === "invalid") return deny("invalid_session_format");
    const cookies = parsedCookies.cookies;
    let stage = "session_resolution";
    try {
      const token = sessionToken({ cookies });
      if (!token) return deny("session_missing");
      const actor = await resolveAccount({ cookies });
      if (!actorPattern.test(actor ?? "")) return deny("account_unavailable");
      stage = "application_lookup";
      const applications = await readApplications(actor, organization, project);
      if (!Array.isArray(applications) ||
          !applications.some(app => app?.id === application && Array.isArray(app.environments) &&
            app.environments.includes(environment))) return deny("application_access_denied");
      const productionBrowserScope = createHmac("sha256", edge)
        .update(JSON.stringify(["paige-cloud.conversation.browser-scope.v1", origin, productionScope, actor]))
        .digest("hex");
      return { isAuthorized: true, context: { productionScope, productionActor: actor, productionBrowserScope,
        productionSession: createHash("sha256").update(token).digest("hex") } };
    } catch {
      return deny(stage);
    }
  };
}
