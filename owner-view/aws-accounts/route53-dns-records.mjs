const normalized = name => name.toLowerCase().replace(/^\\052\./, "*.");
const validLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function project(raw) {
  const values = (raw.ResourceRecords ?? []).map(record => record.Value);
  const textValues = raw.Type === "TXT" && values.every(value => /^"(?:[^"\\]|\\["\\])*"$/.test(value));
  const simple = Object.keys(raw).every(key => ["Name", "Type", "TTL", "ResourceRecords"].includes(key)) &&
    Array.isArray(raw.ResourceRecords) && Number.isSafeInteger(raw.TTL) && (raw.Type !== "TXT" || textValues);
  return { name: normalized(raw.Name), type: raw.Type, ttl: raw.TTL,
    values: textValues ? values.map(value => value.slice(1, -1).replace(/\\(["\\])/g, "$1")) : values,
    simple, original: raw };
}

function rawRecord(next) {
  return { Name: next.name, Type: next.type, TTL: next.ttl,
    ResourceRecords: next.values.map(value => ({
      Value: next.type === "TXT" ? `"${value.replace(/["\\]/g, word => "\\" + word)}"` : value,
    })) };
}

// Bind call to the account's confined provider, with one SDK attempt per
// operation. In particular, an unknown change acknowledgement is never retried.
export function createRoute53DnsRecords(call) {
  if (typeof call !== "function") throw new TypeError("Expected the confined Route 53 client");

  async function readPublicZone(zone, apex) {
    const { HostedZone: current, DelegationSet } = await call("zone", { Id: zone });
    if (current?.Id !== "/hostedzone/" + zone || current.Name?.toLowerCase() !== apex || current.Config?.PrivateZone !== false) {
      return null;
    }
    const raw = DelegationSet?.NameServers;
    if (!Array.isArray(raw) || raw.length !== 4) return { nameservers: [] };
    const nameservers = raw.map(value => typeof value === "string" && value.length <= 254
      ? value.toLowerCase().replace(/\.$/, "") : "");
    const valid = new Set(nameservers).size === raw.length && nameservers.every(name => {
      const labels = name.split(".");
      return labels.length > 1 && labels.every(label => validLabel.test(label));
    });
    return { nameservers: valid ? nameservers.sort() : [] };
  }

  return Object.freeze({
    readPublicZone,
    async matchesPublicZone(zone, apex) {
      return Boolean(await readPublicZone(zone, apex));
    },
    async list(zone) {
      const result = [];
      let cursor;
      for (let page = 0; page < 10; page++) {
        const response = await call("list", { HostedZoneId: zone, MaxItems: 100, ...cursor });
        result.push(...response.ResourceRecordSets.map(project));
        if (!response.IsTruncated) return result;
        if (!response.NextRecordName || !response.NextRecordType) throw new Error("Incomplete DNS inventory cursor");
        cursor = { StartRecordName: response.NextRecordName, StartRecordType: response.NextRecordType,
          ...(response.NextRecordIdentifier && { StartRecordIdentifier: response.NextRecordIdentifier }) };
      }
      throw new Error("DNS inventory exceeded its scope limit");
    },
    async read(zone, name, type) {
      const result = await call("list", { HostedZoneId: zone, StartRecordName: name, StartRecordType: type, MaxItems: 1 });
      const first = result.ResourceRecordSets[0];
      return first && normalized(first.Name) === name && first.Type === type ? project(first) : null;
    },
    async change(zone, before, after) {
      const changes = [];
      if (before) changes.push({ Action: "DELETE", ResourceRecordSet: before.original });
      if (after) changes.push({ Action: "CREATE", ResourceRecordSet: rawRecord(after) });
      if (!changes.length) throw new TypeError("Expected a specific record change");
      try {
        const receipt = await call("change", { HostedZoneId: zone, ChangeBatch: { Changes: changes } });
        const id = receipt.ChangeInfo?.Id;
        if (!/^\/change\/[A-Z0-9]{5,64}$/.test(id ?? "")) throw new Error("DNS change acknowledgement is unknown");
        return id;
      } catch (error) {
        if (error?.name === "InvalidChangeBatch") return null;
        throw error;
      }
    },
  });
}
