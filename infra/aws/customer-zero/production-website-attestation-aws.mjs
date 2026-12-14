import { bundleFromJSON } from "@sigstore/bundle";
import { toSignedEntity, toTrustMaterial, Verifier } from "@sigstore/verify";
import { uncompress } from "snappyjs";
import trustedRootJson from "./production-website-trusted-root.json" with { type: "json" };
import { createGitHubAttestationVerifier } from "./production-website-attestation.mjs";

function revive(value) {
  if (Array.isArray(value)) return value.map(revive);
  if (value && typeof value === "object") {
    const keys = Object.keys(value);
    if (keys.length === 1 && typeof value.$b64 === "string") return Buffer.from(value.$b64, "base64");
    if (keys.length === 1 && typeof value.$date === "string") return new Date(value.$date);
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, revive(entry)]));
  }
  return value;
}

// The Sigstore trusted root is the published TUF target pinned at build time.
// Verification stays local: certificate chain, transparency log and timestamp
// proofs are checked against this material with the published @sigstore/verify.
const verifier = new Verifier(toTrustMaterial(revive(trustedRootJson)));

export function createManagedGitHubAttestationVerifier({ fetcher = fetch } = {}) {
  return createGitHubAttestationVerifier({
    verifyBundle: (bundle, { certificateIssuer, certificateIdentityURI }) =>
      verifier.verify(toSignedEntity(bundleFromJSON(bundle)), { extensions: { issuer: certificateIssuer },
        subjectAlternativeName: certificateIdentityURI }),
    uncompress,
    fetcher,
  });
}
