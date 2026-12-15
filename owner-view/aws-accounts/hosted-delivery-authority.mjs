import { parseHostedAppScope } from "./hosted-app-config.mjs";

// Scope-bound delivery authority for the generic hosted-delivery adapter.
//
// Authorities are deployment configuration, declared per application
// scope in protected deployment records (never application source):
//
//   [{
//     "scope": {"organization": "<uuid>", "project": "<slug>",
//               "application": "<slug>", "environment": "<slug>"},
//     "account": "<principal-id>",
//     "kind": "ci" | "account",
//     "actions": ["deploy", "status", "rollback"],
//     "repositoryId": "<decimal-id>",            // ci grants only
//     "ref": "refs/heads/<branch>",              // ci grants only
//     "authorityRef": "<protected-record-ref>",
//     "expiresAt": "<ISO-8601>"
//   }]
//
// The credential presented to authorize() is the principal identifier the
// host binding has already authenticated (Accounts session account id for
// people, the verified CI workload identity for pipelines). This module
// only decides whether that principal holds the scoped grant; it never
// authenticates by itself and never widens a grant beyond its scope.

const actions = ["deploy", "status", "rollback"];
const repositoryIdPattern = /^[1-9][0-9]{0,19}$/;
const refPattern = /^refs\/heads\/[A-Za-z0-9][A-Za-z0-9_/-]{0,119}$/;
const grantKeys = ["scope", "account", "kind", "actions", "repositoryId", "ref", "authorityRef", "expiresAt"];

function fail(message) {
  throw new TypeError(message);
}

export function parseHostedDeliveryAuthorities(serialized) {
  const entries = typeof serialized === "string" ? JSON.parse(serialized) : serialized;
  if (!Array.isArray(entries)) fail("Hosted delivery authorities must be an array");
  const seen = new Set();
  return Object.freeze(entries.map(entry => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
        Object.keys(entry).some(key => !grantKeys.includes(key))) {
      fail("Invalid hosted delivery authority");
    }
    const scope = parseHostedAppScope(entry.scope);
    if (typeof entry.account !== "string" || !entry.account ||
        !["ci", "account"].includes(entry.kind) ||
        typeof entry.authorityRef !== "string" || !entry.authorityRef ||
        !Number.isFinite(Date.parse(entry.expiresAt)) ||
        !Array.isArray(entry.actions) || !entry.actions.length ||
        entry.actions.some(action => !actions.includes(action))) {
      fail("Invalid hosted delivery authority");
    }
    if (entry.kind === "ci" &&
        (typeof entry.repositoryId !== "string" || !repositoryIdPattern.test(entry.repositoryId) ||
         typeof entry.ref !== "string" || !refPattern.test(entry.ref))) {
      fail("CI hosted delivery authority requires repository and ref");
    }
    if (entry.kind === "account" && (entry.repositoryId !== undefined || entry.ref !== undefined)) {
      fail("Account hosted delivery authority must not pin a repository");
    }
    const identity = [scope.organization, scope.project, scope.application, scope.environment, entry.account, entry.kind].join("/");
    if (seen.has(identity)) fail("Duplicate hosted delivery authority");
    seen.add(identity);
    return Object.freeze({
      scope, account: entry.account, kind: entry.kind,
      actions: Object.freeze([...new Set(entry.actions)]),
      ...(entry.kind === "ci" && { repositoryId: entry.repositoryId, ref: entry.ref }),
      authorityRef: entry.authorityRef, expiresAt: entry.expiresAt,
    });
  }));
}

export function createHostedDeliveryAuthority({ authorities, clock = () => new Date() }) {
  const grants = parseHostedDeliveryAuthorities(authorities);
  return async function authorize({ scope: scopeInput, credential, action }) {
    if (typeof credential !== "string" || !credential || !actions.includes(action)) return null;
    const scope = parseHostedAppScope(scopeInput);
    const grant = grants.find(entry => entry.account === credential &&
      entry.scope.organization === scope.organization && entry.scope.project === scope.project &&
      entry.scope.application === scope.application && entry.scope.environment === scope.environment &&
      entry.actions.includes(action) && Date.parse(entry.expiresAt) > clock().getTime());
    if (!grant) return null;
    return Object.freeze({
      scope, actorId: grant.account, authorityRef: grant.authorityRef,
      releaseClass: "private-preview", kind: grant.kind,
      ...(grant.kind === "ci" && { repositoryId: grant.repositoryId, ref: grant.ref }),
    });
  };
}
