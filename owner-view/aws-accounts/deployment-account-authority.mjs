const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const scopeFields = ["organization", "project", "application", "environment"];
const previewActions = ["share", "revoke", "close"];
const shareActions = ["metadata", "content", "publish", "rollback", "submit", "review", "publish-reviewed"];
const denied = () => ({ state: "denied" });
const unavailable = () => ({ state: "authority-unavailable" });

function matches(pattern, value) {
  return typeof value === "string" && pattern.exec(value)?.[0] === value;
}

function scopedTarget(scope, environment) {
  if (!matches(uuid, scope?.organization) || !matches(slug, scope?.project) ||
      !matches(slug, scope?.application) || scope?.environment !== environment) return null;
  return Object.freeze(Object.fromEntries(scopeFields.map(field => [field, scope[field]])));
}

function sameScope(left, right) {
  return scopeFields.every(field => left?.[field] === right[field]);
}

function timestamp(value) {
  if (typeof value !== "string" || value.length !== 24) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value ? time : NaN;
}

function current(until, now) {
  return Number.isFinite(now) && timestamp(until) > now;
}

// Call with a server-derived principal. The original read supplies a single
// protected snapshot, including explicit absence from each available authority.
export function createHostingEligibility(readCurrent, clock = Date.now) {
  if (typeof readCurrent !== "function" || typeof clock !== "function") throw new TypeError("Current Accounts reader required");
  return async ({ actor, sessionRef, scope, operationId = null } = {}) => {
    const target = scopedTarget(scope, "production");
    if (!matches(uuid, actor) || !matches(uuid, sessionRef) || !target ||
        (operationId !== null && !matches(uuid, operationId))) return denied();
    const request = Object.freeze({ actor, sessionRef, scope: target, operationId });
    try {
      const input = await readCurrent(request);
      if (input?.state === "session-denied" || input?.state === "denied") return { state: input.state };
      const now = clock();
      if (input?.state !== "authorized" || input.actor !== actor || input.sessionRef !== sessionRef ||
          !sameScope(input.scope, target) || (input.operationId ?? null) !== operationId || !current(input.cutoffAt, now)) {
        return unavailable();
      }
      const { binding, policy, entitlement, funding } = input;
      if (binding !== null && (!matches(uuid, binding?.id) || !sameScope(binding.scope, target))) return unavailable();
      const bound = binding !== null;
      const policyCurrent = bound && matches(uuid, policy?.id) && policy.bindingId === binding.id &&
        sameScope(policy.scope, target) && current(policy.validUntil, now);
      const entitlementCurrent = input.mayStart === true && policyCurrent && entitlement?.state === "eligible" &&
        entitlement.service === "cloud.deployment" && entitlement.actor === actor && sameScope(entitlement.scope, target) &&
        entitlement.bindingId === binding.id && entitlement.policyId === policy.id &&
        matches(uuid, entitlement.planRevision) && current(entitlement.validUntil, now);
      const funded = entitlementCurrent && operationId !== null && funding?.state === "covered" &&
        funding.operationId === operationId && funding.bindingId === binding.id && funding.actor === actor &&
        sameScope(funding.scope, target) && matches(uuid, funding.reservationId) && current(funding.validUntil, now);
      return {
        state: "authorized", scope: target,
        repository: bound ? "connected" : "not-connected",
        deploymentPolicy: policyCurrent ? "current" : "unverified",
        hostingEligibility: entitlementCurrent ? "eligible" : "unverified",
        financialCoverage: funded ? "covered" : "unverified"
      };
    } catch {
      return unavailable();
    }
  };
}

function previewIntent(intent) {
  const { action, operationId, account, grantActions, expiresAt } = intent ?? {};
  if (!previewActions.includes(action) || !matches(uuid, operationId)) return null;
  if (action === "close") {
    return account === undefined && grantActions === undefined && expiresAt === undefined ? { action, operationId } : null;
  }
  if (!matches(uuid, account)) return null;
  if (action === "revoke") {
    return grantActions === undefined && expiresAt === undefined ? { action, operationId, account } : null;
  }
  if (!Array.isArray(grantActions) || grantActions.length === 0 || new Set(grantActions).size !== grantActions.length ||
      grantActions.some(item => !shareActions.includes(item)) || !Number.isFinite(timestamp(expiresAt))) return null;
  return { action, operationId, account, grantActions: Object.freeze([...grantActions].sort()), expiresAt };
}

function samePreviewRequest(left, right) {
  return left?.actor === right.actor && sameScope(left.scope, right.scope) && left.unitId === right.unitId &&
    left.action === right.action && left.operationId === right.operationId && left.account === right.account &&
    left.expiresAt === right.expiresAt && JSON.stringify(left.grantActions) === JSON.stringify(right.grantActions);
}

// The protected transition keeps current authority and the exact unit locked
// through commit. A separate membership read followed by an S3 write cannot
// provide this port. Replay lookup occurs only after current authorization.
export function createPreviewManagement(withLockedTransition, clock = Date.now) {
  if (typeof withLockedTransition !== "function" || typeof clock !== "function") {
    throw new TypeError("Current Accounts preview transition required");
  }
  return async ({ actor, sessionRef, scope, unitId, intent } = {}) => {
    const target = scopedTarget(scope, "preview");
    const operation = previewIntent(intent);
    if (!matches(uuid, actor) || !matches(uuid, sessionRef) || !target || !matches(uuid, unitId) || !operation) return denied();
    const request = Object.freeze({ actor, scope: target, unitId, ...operation });
    try {
      const outcome = await withLockedTransition(Object.freeze({ ...request, sessionRef }), async ({ authority, unit, replay, commit }) => {
        if (authority?.state === "denied" || authority?.state === "session-denied") return { state: authority.state };
        const now = clock();
        const validTag = (typeof unit?.tag === "string" && unit.tag.length > 0) ||
          (Number.isSafeInteger(unit?.tag) && unit.tag > 0);
        if (authority?.state !== "authorized" || authority.sessionRef !== sessionRef || !samePreviewRequest(authority, request) ||
            !matches(uuid, authority.grantId) || !current(authority.cutoffAt, now) ||
            unit?.id !== unitId || !sameScope(unit.scope, target) || !validTag) {
          return unavailable();
        }
        if (replay) {
          if (!samePreviewRequest(replay, request)) return { state: "conflict" };
          return matches(uuid, replay.receiptId) ? { state: "replayed", receiptId: replay.receiptId } : unavailable();
        }
        if (unit.revokedAt !== null || !current(unit.expiresAt, now)) return denied();
        if (request.action === "revoke" && !unit.grants?.some(grant =>
          grant.account === request.account && (grant.kind ?? "account") === "account" && sameScope(grant.scope, target))) {
          return denied();
        }
        let cutoff = Math.min(timestamp(authority.cutoffAt), timestamp(unit.expiresAt));
        if (request.action === "share") {
          const recipient = authority.recipient;
          const shareExpires = timestamp(request.expiresAt);
          const recipientExpires = timestamp(recipient?.validUntil);
          if (recipient?.account !== request.account || !sameScope(recipient.scope, target) || recipient.unitId !== unitId ||
              recipient.state !== "eligible" || !(recipientExpires >= shareExpires && shareExpires > now) ||
              shareExpires > timestamp(unit.expiresAt) || !Array.isArray(recipient.delegableActions) ||
              request.grantActions.some(action => !recipient.delegableActions.includes(action))) return denied();
          cutoff = Math.min(cutoff, shareExpires, recipientExpires);
        }
        const effectTime = clock();
        if (typeof commit !== "function" || !Number.isFinite(effectTime) || cutoff <= effectTime) return unavailable();
        const result = await commit(Object.freeze({ ...request, unitTag: unit.tag,
          grantId: authority.grantId, cutoffAt: new Date(cutoff).toISOString() }));
        if (result?.state === "conflict") return { state: "conflict" };
        return result?.state === "committed" && samePreviewRequest(result, request) && result.grantId === authority.grantId &&
          result.unitTag === unit.tag && matches(uuid, result.receiptId)
          ? { state: "committed", receiptId: result.receiptId } : unavailable();
      });
      return outcome ?? unavailable();
    } catch {
      return unavailable();
    }
  };
}
