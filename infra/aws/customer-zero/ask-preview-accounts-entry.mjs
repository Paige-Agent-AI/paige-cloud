import { createPrivatePreviewHostPolicy } from "./private-preview-host-policy.mjs";

const scope = Object.freeze({ organization: "e5e8967a-215f-4716-8daa-3b6346e08c0d", project: "ask-paige",
  application: "ask-paige", environment: "preview" });
const signIn = "/api/cloud/auth/sign-in";
const signOut = "/api/cloud/auth/sign-out";
const accountFunction = "arn:aws:lambda:us-east-2:915087794461:function:paige-cloud-customer-zero-accounts-api";
const denied = Object.freeze({ isAuthorized: false });
const assetRoutes = new Set(["GET /", "GET /{proxy+}", "HEAD /", "HEAD /{proxy+}"]);

export function createAskPreviewAccountsEntry({ apiId, aliases, records, requireAccount, startSession, clearSession, reply }) {
  const hosts = createPrivatePreviewHostPolicy({ apiId, aliases });
  const routePrefix = `arn:aws:execute-api:us-east-2:915087794461:${apiId}/$default/`;

  async function canView(actor) {
    if (!actor) return false;
    const apps = await records.registryApplications(actor, scope.organization, scope.project);
    return Array.isArray(apps) && apps.some(app => app.id === scope.application && app.environments?.includes(scope.environment));
  }

  function matches(event) {
    return event?.requestContext?.apiId === apiId;
  }

  async function handle(event, context) {
    const qualified = typeof context?.functionVersion === "string" && /^[1-9][0-9]*$/.test(context.functionVersion) &&
      context.invokedFunctionArn === `${accountFunction}:${context.functionVersion}`;
    const ctx = event?.requestContext;
    const host = hosts.hostname(event);
    const correctEdge = host !== null && qualified;
    if (event?.type === "REQUEST") {
      if (!correctEdge || !assetRoutes.has(event.routeKey) || !event.routeArn?.startsWith(routePrefix) ||
          !["GET", "HEAD"].includes(ctx.http?.method)) return denied;
      const cookies = event.cookies ?? (typeof event.headers?.cookie === "string" && event.headers.cookie.length <= 8192
        ? [event.headers.cookie] : []);
      try {
        return await canView(await requireAccount({ cookies }))
          ? { isAuthorized: true, context: hosts.claims(host, scope) } : denied;
      } catch {
        return denied;
      }
    }

    if (!correctEdge || ctx.http?.method !== "POST" || ![signIn, signOut].includes(event.rawPath) ||
        event.routeKey !== `POST ${event.rawPath}`) return reply(404, { error: "not_found" });
    if (event.headers?.origin !== `https://${host}`) return reply(403, { error: "origin_denied" });
    // Sign out of this host only. The original Console session stays signed in.
    if (event.rawPath === signOut) return clearSession();
    return startSession(event, canView);
  }

  return Object.freeze({ matches, handle });
}
