// RECONSTRUCTED Cloud-side conformance model of the original Work native
// start. It is derived from the established Cloud contracts and the recorded
// acceptance requirements. It is NOT the native implementation, holds no
// protected authority and must never replace the production native path
// without independent qualification and separate authorization.
//
// It preserves the recorded guarantees: exact scope and attempt identity,
// one mark and one completion per accepted intent, an absolute dispatch
// cutoff, durable outcome across a lost acknowledgment, replay without a
// second effect, and withholding on foreign or substituted evidence.

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const version = /^[1-9][0-9]{0,18}$/;
const digest = /^[a-f0-9]{64}$/;

const scopeFields = ["organization", "project", "application", "environment"];
const keyFields = [...scopeFields, "sponsorId", "connectionId", "workId", "workVersion", "attempt",
  "threadId", "proposalId", "proposalDigest"];

const matches = (value, pattern) => typeof value === "string" && pattern.test(value);

export function canonicalWorkKey(input) {
  if (!input || Object.keys(input).length !== keyFields.length ||
      keyFields.some(field => !Object.hasOwn(input, field))) return null;
  if (!matches(input.organization, uuid) ||
      ![input.project, input.application, input.environment].every(value => matches(value, slug)) ||
      ![input.sponsorId, input.connectionId, input.workId, input.threadId, input.proposalId]
        .every(value => matches(value, uuid)) ||
      input.sponsorId === input.connectionId || input.threadId === input.proposalId ||
      input.attempt !== 1 || !matches(input.workVersion, version) ||
      !matches(input.proposalDigest, digest)) return null;
  return Object.freeze(Object.fromEntries(keyFields.map(field => [field, input[field]])));
}

const sameScope = (key, scope) => scopeFields.every(field => key[field] === scope[field]);

export function createReconstructedNativeWork({ clock = () => new Date(), scope } = {}) {
  if (scope !== undefined && (!scope || !scopeFields.every(field => matches(scope[field], field === "organization" ? uuid : slug)))) {
    throw new TypeError("A registered Cloud scope is required");
  }
  const attempts = new Map();
  const counters = { marks: 0, completions: 0, settlements: 0 };
  let loseNextReply = false;
  let latest = 0;
  // An absolute cutoff cannot be reopened by a backward wall-clock step.
  const instant = () => {
    latest = Math.max(latest, clock().getTime());
    return latest;
  };

  return Object.freeze({
    loseNextReply() { loseNextReply = true; },
    counters: () => Object.freeze({ ...counters }),
    async start({ key: input, cutoff, intent }) {
      const key = canonicalWorkKey(input);
      if (!key || (scope && !sameScope(key, scope)) || typeof cutoff !== "string" ||
          !Number.isFinite(Date.parse(cutoff)) || intent?.action !== "start" ||
          !matches(intent?.operationId, uuid)) return Object.freeze({ status: "withheld" });
      const name = JSON.stringify(key);
      const existing = attempts.get(name);
      // A durable outcome is replayable even after the cutoff; a new start is not.
      if (existing) {
        return existing.operationId === intent.operationId
          ? Object.freeze({ status: "replayed", receipt: existing.receipt })
          : Object.freeze({ status: "conflict" });
      }
      if (instant() >= Date.parse(cutoff)) return Object.freeze({ status: "withheld" });
      const receipt = Object.freeze({
        key, attempt: key.attempt, workVersion: String(BigInt(key.workVersion) + 1n),
        mark: `mark:${key.workId}:${key.attempt}`, completion: `completion:${key.workId}:${key.attempt}`,
        operationId: intent.operationId, recordedAt: clock().toISOString()
      });
      counters.marks += 1;
      counters.completions += 1;
      attempts.set(name, { operationId: intent.operationId, receipt });
      if (loseNextReply) {
        loseNextReply = false;
        throw new Error("Simulated lost native acknowledgment");
      }
      return Object.freeze({ status: "completed", receipt });
    },
    // The transaction acknowledgment is allowed only against the same native
    // mark and reply that were staged; anything else is withheld for read-only
    // reconciliation and settles nothing.
    settle({ key: input, mark, operationId }) {
      const key = canonicalWorkKey(input);
      const stored = key && attempts.get(JSON.stringify(key));
      if (!stored || mark !== stored.receipt.mark || operationId !== stored.operationId) {
        return Object.freeze({ status: "withheld" });
      }
      counters.settlements += 1;
      return Object.freeze({ status: "acknowledged", receipt: stored.receipt });
    }
  });
}
