import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readRuntimeWorkloadObservation } from "../../../../owner-view/aws-accounts/workload-observation.mjs";
import { projectWorkloadReleases } from "../../../../owner-view/aws-accounts/workload-releases.mjs";

// Cloud's provider evidence boundary. A matching target is independent evidence of
// current health. It does not attribute an effect to an approved attempt or permit a retry.
const version = /^[1-9]\d*$/;
const commit = /^[a-f0-9]{40}$/;
const codeDigest = /^[A-Za-z0-9+/]{43}=$/;
const functionArn = /^arn:aws:lambda:[a-z0-9-]+:\d{12}:function:[a-zA-Z0-9_-]+$/;
const aliasName = /^(?![0-9]+$)[a-zA-Z0-9_-]{1,128}$/;
const scopeFields = ["organization", "project", "application", "environment"];
const unverified = reason => ({ state: "unverified", reason });

// The caller supplies the redeemed approval snapshot and registered binding. This
// check compares them to fresh provider reads and carries no authority to dispatch.
export function verifyRecoveryPreflight(input, now = Date.now()) {
  const { approved, binding, startedAt, inventory, targetConfiguration } = input ?? {};
  const { scope, aliasArn, fromVersion, aliasRevision, target } = approved ?? {};
  if (!scopeFields.every(key => typeof scope?.[key] === "string" && scope[key] && scope[key] === binding?.scope?.[key]) ||
      typeof aliasArn !== "string" || aliasArn !== binding?.aliasArn ||
      !aliasArn.endsWith(":live") || !functionArn.test(aliasArn.slice(0, -":live".length)) ||
      typeof fromVersion !== "string" || !version.test(fromVersion) ||
      typeof aliasRevision !== "string" || !aliasRevision.trim() ||
      typeof target?.version !== "string" || !version.test(target.version) ||
      target.version === fromVersion || typeof target.codeSha256 !== "string" || !codeDigest.test(target.codeSha256) ||
      !Object.hasOwn(target, "configuration")) {
    return unverified("invalid_approved_scope_or_target");
  }
  if (!freshObservation(startedAt, now)) return unverified("stale_or_missing_observation");
  const releases = inventory && projectWorkloadReleases(inventory, scope, aliasArn, now);
  if (releases?.liveAliasVersion !== fromVersion || inventory.before?.RevisionId !== aliasRevision ||
      !hasUnweightedRouting(inventory.before) || !hasUnweightedRouting(inventory.after)) {
    return unverified("approved_serving_revision_changed");
  }
  const verifiedRelease = releases.versions.find(release => release.version === target.version);
  const listedVersion = inventory.versions.Versions.find(record => record.Version === target.version);
  const functionVersionArn = aliasArn.slice(0, -":live".length) + ":" + target.version;
  if (verifiedRelease?.codeSha256 !== target.codeSha256 ||
      (listedVersion.State !== undefined && listedVersion.State !== "Active") || listedVersion.Environment?.Error !== undefined ||
      targetConfiguration?.FunctionArn !== functionVersionArn || targetConfiguration.Version !== target.version ||
      targetConfiguration.State !== "Active" || targetConfiguration.CodeSha256 !== target.codeSha256 ||
      targetConfiguration.Environment?.Error !== undefined) return unverified("approved_target_not_verified");

  const configuration = target.configuration;
  const settings = targetConfiguration.Environment?.Variables;
  const listedSettings = listedVersion.Environment?.Variables;
  if (!scopeFields.every(key => settings?.["CLOUD_WORKLOAD_" + key.toUpperCase()] === scope[key]) ||
      !["CLOUD_SETTINGS_REVISION", "CLOUD_SETTINGS_DIGEST", "CLOUD_SETTINGS_VERSION"]
        .every(key => settings?.[key] === listedSettings?.[key])) return unverified("approved_configuration_not_verified");
  const matchingSettings = configuration === null
    ? verifiedRelease.pinnedRevision === null
    : Number.isInteger(configuration?.revision) && configuration.revision === verifiedRelease.pinnedRevision &&
      typeof configuration?.digest === "string" && configuration.digest === settings?.CLOUD_SETTINGS_DIGEST &&
      typeof configuration?.version === "string" && configuration.version === settings?.CLOUD_SETTINGS_VERSION;
  if (!matchingSettings) return unverified("approved_configuration_not_verified");
  return { state: "precondition_verified", aliasRevision, fromVersion, targetVersion: target.version };
}

function hasUnweightedRouting(alias) {
  const routing = alias?.RoutingConfig;
  if (routing === undefined) return true;
  if (!routing || typeof routing !== "object" || Array.isArray(routing) ||
      Object.keys(routing).some(key => key !== "AdditionalVersionWeights")) return false;
  const weights = routing.AdditionalVersionWeights;
  return weights === undefined || (weights !== null && typeof weights === "object" &&
    !Array.isArray(weights) && Object.keys(weights).length === 0);
}

function freshObservation(startedAt, now) {
  const started = typeof startedAt === "string" ? Date.parse(startedAt) : NaN;
  return Number.isFinite(now) && Number.isFinite(started) && started <= now && now - started <= 30_000;
}

export function verifyRecoveryTarget(input, now = Date.now()) {
  const { expected, startedAt, aliasBefore, invocation, configuration, aliasAfter } = input ?? {};
  if (!expected || !functionArn.test(expected.functionArn) || typeof expected.alias !== "string" ||
      !aliasName.test(expected.alias) || typeof expected.version !== "string" ||
      !version.test(expected.version) || !commit.test(expected.commit) || !codeDigest.test(expected.codeSha256) ||
      !scopeFields.every(key => typeof expected.scope?.[key] === "string" && expected.scope[key])) {
    return unverified("invalid_target");
  }
  const started = typeof startedAt === "string" ? Date.parse(startedAt) : NaN;
  if (!freshObservation(startedAt, now)) {
    return unverified("stale_or_missing_observation");
  }
  const exactAlias = `${expected.functionArn}:${expected.alias}`;
  if (!aliasBefore || !aliasAfter || aliasBefore.AliasArn !== exactAlias || aliasAfter.AliasArn !== exactAlias ||
      typeof aliasBefore.RevisionId !== "string" || !aliasBefore.RevisionId ||
      aliasBefore.RevisionId !== aliasAfter.RevisionId ||
      aliasBefore.FunctionVersion !== expected.version || aliasAfter.FunctionVersion !== expected.version ||
      !hasUnweightedRouting(aliasBefore) || !hasUnweightedRouting(aliasAfter)) {
    return unverified("alias_not_pinned");
  }
  if (configuration?.FunctionArn !== `${expected.functionArn}:${expected.version}` ||
      configuration.Version !== expected.version || configuration.State !== "Active" ||
      configuration.CodeSha256 !== expected.codeSha256) {
    return unverified("immutable_version_mismatch");
  }
  const objectVersion = configuration.Environment?.Variables?.CLOUD_WORKLOAD_VERSION;
  if (configuration.Environment?.Error || typeof objectVersion !== "string" ||
      !objectVersion.trim() || objectVersion === "null") {
    return unverified("immutable_dependency_unverified");
  }
  const observation = readRuntimeWorkloadObservation(invocation, expected.scope, now, objectVersion);
  if (observation?.state !== "healthy" || Date.parse(observation.observedAt) < started - 3_000 ||
      observation.release.version !== expected.version || observation.release.commit !== expected.commit) {
    return unverified("runtime_observation_mismatch");
  }
  const settings = expected.consumedConfiguration;
  if (settings !== undefined && (!settings || !observation.consumedConfiguration ||
      settings.revision !== observation.consumedConfiguration.revision ||
      settings.digest !== observation.consumedConfiguration.digest)) {
    return unverified("runtime_configuration_mismatch");
  }
  return {
    state: "target_verified",
    observedAt: observation.observedAt,
    release: { version: expected.version, commit: expected.commit, codeSha256: expected.codeSha256 },
    evidenceSha256: observation.evidence.sha256,
    ...(settings && { consumedConfiguration: observation.consumedConfiguration })
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const facts = JSON.parse(readFileSync(0, "utf8"));
  const result = verifyRecoveryTarget(facts);
  process.stdout.write(JSON.stringify(result) + "\n");
  if (result.state !== "target_verified") process.exitCode = 1;
}
