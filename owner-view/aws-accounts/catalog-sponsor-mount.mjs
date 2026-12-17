import { createCatalogSponsorRuntime } from "./catalog-sponsor-runtime.mjs";

const scopeFields = ["organization", "project", "application", "environment"];
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const fingerprint = /^[a-f0-9]{64}$/;

export async function loadCatalogSponsorHandlerOptions({ enabled, registrationScope, loadOriginalHost }) {
  if (enabled !== "true") return Object.freeze({});
  const configured = registrationScope?.split("/");
  if (configured?.length !== scopeFields.length || configured.some(value => !value)) {
    throw new TypeError("A complete catalog sponsor registration scope is required.");
  }

  const protectedHost = await loadOriginalHost();
  if (!scopeFields.every((field, index) => protectedHost?.scope?.[field] === configured[index])) {
    throw new TypeError("The protected catalog host is outside the registration scope.");
  }
  if (typeof protectedHost.withVerifiedSponsor !== "function") {
    throw new TypeError("The protected native sponsor binding is required.");
  }
  const scope = Object.freeze(Object.fromEntries(scopeFields.map((field, index) => [field, configured[index]])));
  return Object.freeze({
    catalogSponsor: Object.freeze({
      scope,
      async run(input, useRuntime) {
        const { actorId, connectionId, sessionId, signal, currentSponsor } = input ?? {};
        if (!scopeFields.every(field => input?.scope?.[field] === scope[field]) ||
            typeof actorId !== "string" || !uuid.test(actorId) ||
            typeof connectionId !== "string" || !uuid.test(connectionId) || connectionId === actorId ||
            typeof sessionId !== "string" || !fingerprint.test(sessionId) ||
            !(signal instanceof AbortSignal) || signal.aborted ||
            typeof useRuntime !== "function" || typeof currentSponsor !== "function" ||
            await currentSponsor() !== actorId || signal.aborted) return null;
        const context = Object.freeze({ scope, actorId, connectionId, sessionId, signal, currentSponsor });
        let entered = false;
        let open = true;
        let response;
        try {
          const completed = await protectedHost.withVerifiedSponsor(context, async ports => {
            if (!ports || entered || !open || context.signal.aborted) return null;
            entered = true;
            if (await context.currentSponsor() !== context.actorId || !open || context.signal.aborted) return null;
            response = await useRuntime(createCatalogSponsorRuntime({ ...ports, scope }));
            return response;
          });
          return response !== undefined && completed === response ? response : null;
        } finally {
          open = false;
        }
      }
    })
  });
}
