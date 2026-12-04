import { createHash } from "node:crypto";
import { prepareSourceAdmissionIntent } from "./verify-protected-source.mjs";

const bindingFields = ["id", "repositoryId", "ref", "deliveryMethod", "workflowPath"];

// Both readers run inside Cloud. The binding reader resolves the active project
// owner and environment from Accounts. The evidence reader retrieves the reviewed
// pins and independent GitHub and storage readbacks for that binding.
export function createSourceAdmissionPreparation({ readOwnedBinding, readProtectedSource }) {
  if (typeof readOwnedBinding !== "function" || typeof readProtectedSource !== "function") {
    throw new Error("Current owner binding and protected source readers are required");
  }

  return {
    async prepare({ actor, scope, operationId, sourceCommit }) {
      const owned = await readOwnedBinding(actor, scope);
      if (owned == null) return { status: 404 };
      if (owned.deliveryMethod !== "github-actions-oidc.v1") return { status: 409 };
      const binding = Object.freeze(Object.fromEntries(bindingFields.map(field => [field, owned[field]])));

      let provider;
      try {
        provider = await readProtectedSource({ binding, sourceCommit });
      } catch {
        return { status: 503 };
      }
      const current = await readOwnedBinding(actor, scope);
      if (current == null) return { status: 404 };
      if (!bindingFields.every(field => current[field] === binding[field])) return { status: 409 };
      if (!provider) return { status: 503 };

      let intent;
      try {
        intent = prepareSourceAdmissionIntent({ ...scope, operationId, requester: actor, bindingId: binding.id }, provider);
      } catch {
        return { status: 409 };
      }
      const proof = intent.sourceProof;
      if (proof.sourceCommit !== sourceCommit || proof.repositoryId !== binding.repositoryId ||
          proof.ref !== binding.ref || proof.workflowPath !== binding.workflowPath) return { status: 409 };

      return { status: 200, result: {
        state: "source_intent_prepared", operationId, sourceCommit,
        artifactSha256: proof.sha256, intentSha256: createHash("sha256").update(JSON.stringify(intent)).digest("hex")
      } };
    }
  };
}
