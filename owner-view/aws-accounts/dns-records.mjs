import { createHash } from "node:crypto";
import { isIP } from "node:net";

const scopeFields = ["organization", "project", "application", "environment"];
const editable = new Set(["A", "AAAA", "CNAME", "TXT"]);
const hashPattern = /^[a-f0-9]{64}$/;
const normalLabel = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/;
const zoneLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const toDigest = bytes => createHash("sha256").update(bytes).digest("hex");
const failure = (status, error) => ({ status, body: { error } });
const sameScope = (left, right) => left && right && scopeFields.every(field => left[field] === right[field]);

function absolute(value, pattern) {
  if (typeof value !== "string" || value.length > 254) return null;
  const plain = value.toLowerCase().replace(/\.$/, "");
  const parts = plain.split(".");
  return parts.length > 1 && parts.every(part => pattern.test(part)) ? plain + "." : null;
}

function inside(name, zone) {
  return name === zone || name.endsWith("." + zone);
}

function ownerName(value, zone) {
  if (value === "@") return zone;
  if (typeof value !== "string" || !value || value.length > 254) return null;
  const lower = value.toLowerCase();
  if (lower.endsWith(".")) {
    const fqdn = absolute(lower, normalLabel);
    return fqdn && inside(fqdn, zone) ? fqdn : null;
  }
  return absolute(lower + "." + zone, normalLabel);
}

function recordValue(type, value) {
  if (typeof value !== "string" || !value || /[\u0000-\u001f\u007f]/.test(value)) return null;
  if (type === "A") return isIP(value) === 4 ? value : null;
  if (type === "AAAA") return isIP(value) === 6 && !value.includes("%") ? new URL(`http://[${value}]`).hostname.slice(1, -1) : null;
  if (type === "CNAME") return absolute(value, zoneLabel);
  return Buffer.byteLength(value, "utf8") <= 255 ? value : null;
}

function viewRecord(record, apex) {
  const wildcard = typeof record.name === "string" && record.name.startsWith("*.");
  const actual = absolute(wildcard ? record.name.slice(2) : record.name, normalLabel);
  if (!actual || !inside(actual, apex) || typeof record.type !== "string" || !Array.isArray(record.values) ||
      !record.values.every(value => typeof value === "string")) return null;
  const name = wildcard ? "*." + actual : actual;
  const values = [...record.values].map(value => editable.has(record.type) ? recordValue(record.type, value) ?? value : value).sort();
  const canEdit = !wildcard && record.simple === true && editable.has(record.type) && !(name === apex && record.type === "CNAME") &&
    values.length > 0 && values.every(value => recordValue(record.type, value) !== null);
  const version = canEdit ? toDigest(JSON.stringify([name, record.type, record.ttl, values])) : null;
  return { name, type: record.type, ttl: record.ttl ?? null, values, canEdit, version };
}

function parseChange(input, zone) {
  const keys = ["action", "name", "type", "expectedVersion", "ttl", "values"];
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some(key => !keys.includes(key)) ||
      !["add", "edit", "remove"].includes(input.action) || !editable.has(input.type)) return null;
  const name = ownerName(input.name, zone);
  if (!name || (name === zone && input.type === "CNAME")) return null;
  if (input.action === "add" ? input.expectedVersion != null : !hashPattern.test(input.expectedVersion ?? "")) return null;
  if (input.action === "remove") {
    if (Object.hasOwn(input, "ttl") || Object.hasOwn(input, "values")) return null;
    return { action: input.action, name, type: input.type, expectedVersion: input.expectedVersion };
  }
  if (!Number.isSafeInteger(input.ttl) || input.ttl < 60 || input.ttl > 86_400 ||
      !Array.isArray(input.values) || input.values.length < 1 || input.values.length > 16 ||
      (input.type === "CNAME" && input.values.length !== 1)) return null;
  const values = input.values.map(value => recordValue(input.type, value));
  if (values.includes(null) || new Set(values).size !== values.length ||
      (input.type === "CNAME" && values[0] === name)) return null;
  return { action: input.action, name, type: input.type, expectedVersion: input.expectedVersion,
    next: { name, type: input.type, ttl: input.ttl, values: values.sort(), simple: true } };
}

// The original Accounts resolver supplies verified ownership and a zone for
// this actor/environment. The browser never chooses a hosted zone or provider.
export function createScopedDnsRecords({ readBinding, reserveChange, recordProviderResult, provider }) {
  if (![readBinding, reserveChange, recordProviderResult].every(port => typeof port === "function") ||
      ![provider?.matchesPublicZone, provider?.list, provider?.read, provider?.change].every(port => typeof port === "function")) {
    throw new TypeError("Expected scoped Accounts and authoritative DNS ports");
  }

  async function selected(actor, scope) {
    const found = structuredClone(await readBinding(actor, scope));
    const domain = absolute(found?.domain, zoneLabel);
    if (!domain || !sameScope(found.scope, scope) || found.actor !== actor || found.verified !== true ||
        !["managed", "external"].includes(found.mode) || inside(domain, "paigecloud.tech.") ||
        typeof found.revision !== "string" ||
        (found.mode === "managed" && !/^[A-Z0-9]{5,32}$/.test(found.providerZone ?? ""))) return null;
    return { ...found, domain };
  }

  function current(initial, fresh) {
    return fresh && initial.revision === fresh.revision && initial.domain === fresh.domain &&
      initial.providerZone === fresh.providerZone && initial.mode === fresh.mode;
  }

  return async function records({ actor, scope, reading, change }) {
    const zone = await selected(actor, scope);
    if (!zone) return failure(404, "dns_scope_unavailable");
    if (reading) {
      let zoneEvidence;
      if (zone.mode === "managed") {
        zoneEvidence = typeof provider.readPublicZone === "function" ? await provider.readPublicZone(zone.providerZone, zone.domain)
          : await provider.matchesPublicZone(zone.providerZone, zone.domain);
        if (!zoneEvidence) return failure(404, "dns_scope_unavailable");
      }
      const rows = zone.mode === "managed" ? await provider.list(zone.providerZone) : [];
      const fresh = await selected(actor, scope);
      if (!current(zone, fresh)) return failure(404, "dns_scope_unavailable");
      return { status: 200, body: { zone: zone.domain, mode: zone.mode,
        canWrite: zone.mode === "managed" && fresh.canWrite === true,
        ...(zoneEvidence?.nameservers?.length && { nameservers: zoneEvidence.nameservers }),
        records: rows.map(row => viewRecord(row, zone.domain)).filter(Boolean) } };
    }

    if (zone.mode !== "managed" || zone.canWrite !== true) return failure(403, "dns_read_only");
    const planned = parseChange(change, zone.domain);
    if (!planned) return failure(400, "invalid_dns_record");
    if (!await provider.matchesPublicZone(zone.providerZone, zone.domain)) return failure(404, "dns_scope_unavailable");
    const before = await provider.read(zone.providerZone, planned.name, planned.type);
    const beforeVersion = before && viewRecord(before, zone.domain)?.version;
    if (planned.action === "add" ? before != null : !beforeVersion || beforeVersion !== planned.expectedVersion) {
      return failure(409, "dns_record_changed");
    }
    const fresh = await selected(actor, scope);
    if (!current(zone, fresh) || fresh.canWrite !== true) return failure(403, "dns_read_only");
    const nextVersion = planned.next ? viewRecord(planned.next, zone.domain).version : null;
    if (beforeVersion === nextVersion) return failure(409, "dns_record_changed");
    const intent = await reserveChange({
      actor, scope, revision: fresh.revision, name: planned.name, type: planned.type, beforeVersion, nextVersion,
    });
    if (typeof intent !== "string") return failure(409, "dns_change_pending");
    // The committed intent precedes the provider call. An unknown result stays
    // fenced across browser refreshes, sessions and runtime restarts.
    const receipt = await provider.change(zone.providerZone, before, planned.next ?? null);
    if (!await recordProviderResult(intent, receipt)) throw new Error("DNS change acknowledgement is unknown");
    if (!receipt) return failure(409, "dns_record_changed");
    return { status: 202, body: { state: "pending", changeId: receipt } };
  };
}
