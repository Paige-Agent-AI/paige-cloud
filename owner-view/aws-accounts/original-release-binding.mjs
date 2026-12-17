const keyFields = ["organization", "project", "application", "environment", "sponsorId", "connectionId",
  "workId", "workVersion", "attempt", "threadId", "proposalId", "proposalDigest"];

function sameAttempt(selected, expected) {
  return Boolean(selected && expected && keyFields.every(field => selected[field] === expected[field]));
}

/** Adapt the original released host and output writer. This module adds no event store or writer. */
export function bindOriginalCatalogRelease({ runInOriginalReleasedHost, publishOriginalOnce }) {
  if (typeof runInOriginalReleasedHost !== "function" || typeof publishOriginalOnce !== "function") {
    throw new TypeError("The original released host and output writer are required.");
  }
  const live = new WeakMap();

  return Object.freeze({
    async withCurrentReleasedHost(key, callback) {
      const expected = Object.freeze(Object.fromEntries(keyFields.map(field => [field, key[field]])));
      let open = true;
      let entered = false;
      let settled = false;
      let receipt = null;
      let borrowed;
      try {
        await runInOriginalReleasedHost(expected, async ({ key: arrived, execution, output } = {}) => {
          if (!open || entered || !sameAttempt(arrived, expected) ||
              typeof execution?.checkReleasedPublication !== "function" || !output) return null;
          entered = true;
          await execution.checkReleasedPublication();
          if (!open) return null;
          borrowed = Object.freeze({
            key: expected,
            async checkReleasedPublication() {
              if (!live.has(borrowed) || !open) throw new Error("The original publication lifetime ended.");
              await execution.checkReleasedPublication();
              if (!live.has(borrowed) || !open) throw new Error("The original publication lifetime ended.");
            }
          });
          live.set(borrowed, { key: expected, output, used: false });
          try {
            receipt = await callback(borrowed);
            settled = true;
            return receipt;
          } finally {
            live.delete(borrowed);
          }
        });
        return settled ? receipt : null;
      } finally {
        open = false;
        if (borrowed) live.delete(borrowed);
      }
    },
    async publishOnce(borrowed, key, proposal) {
      const current = live.get(borrowed);
      if (!current || current.used || !sameAttempt(current.key, key)) return null;
      const { organization, project, application, environment, proposalId, proposalDigest } = current.key;
      const expectedPath = "/api/cloud/v1/organizations/" + organization + "/projects/" + project + "/applications/" +
        application + "/environments/" + environment + "/services";
      if (proposal?.operation !== "services.catalog.read" || proposal.method !== "GET" ||
          proposal.path !== expectedPath || proposal.proposalId !== proposalId || proposal.proposalDigest !== proposalDigest) {
        return null;
      }
      current.used = true;
      await borrowed.checkReleasedPublication();
      const receipt = await publishOriginalOnce(current.output, current.key, proposal);
      await borrowed.checkReleasedPublication();
      return receipt;
    }
  });
}

