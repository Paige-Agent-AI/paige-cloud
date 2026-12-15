const positiveId = /^[1-9][0-9]{0,15}$/;
const commitId = /^[a-f0-9]{40}$/;
const refPattern = /^refs\/heads\/[A-Za-z0-9][A-Za-z0-9_/-]{0,119}$/;

function validEvent(event) {
  if (!positiveId.test(String(event?.repositoryId ?? "")) || !positiveId.test(String(event?.installationId ?? ""))) {
    return false;
  }
  if (event.event === "push") {
    return ["created", "updated"].includes(event.action) && refPattern.test(event.ref ?? "") &&
      typeof event.commit === "string" && commitId.test(event.commit) && event.commit !== "0".repeat(40);
  }
  if (event.event === "pull_request") {
    return positiveId.test(String(event.pullNumber ?? "")) && typeof event.commit === "string" &&
      commitId.test(event.commit) && event.commit !== "0".repeat(40) &&
      ["opened", "reopened", "synchronize", "closed"].includes(event.action);
  }
  return false;
}

// Ordinary GitHub branch and pull request events open, update or close one
// durable preview unit through the original deployment engine. The enrollment
// port decides which repositories are authorized; this module never widens it.
export function createPreviewTrigger({ units, readEnrollment, clock = () => new Date() }) {
  if (typeof units?.open !== "function" || typeof units?.close !== "function" ||
      typeof readEnrollment !== "function") {
    throw new TypeError("Preview units and authorized enrollment reader required");
  }

  return async function trigger(event) {
    if (!validEvent(event)) return { status: "ineligible" };
    const pullNumber = event.event === "pull_request" ? Number(event.pullNumber) : undefined;
    const enrollment = await readEnrollment({ repositoryId: String(event.repositoryId),
      installationId: String(event.installationId), environment: "preview",
      ...(pullNumber === undefined ? { ref: event.ref } : { pullNumber }) });
    if (!enrollment || enrollment.scope?.environment !== "preview" ||
        !Array.isArray(enrollment.grants) || !enrollment.grants.length) {
      return { status: "ineligible" };
    }
    const unitId = (await units.list()).find(unit =>
      unit.repositoryId === String(event.repositoryId) &&
      (pullNumber === undefined ? unit.ref === event.ref : unit.pullNumber === String(pullNumber)))?.id;
    if (event.event === "pull_request" && event.action === "closed") {
      if (!unitId) return { status: "ineligible" };
      const closed = await units.close(unitId);
      return closed ? { status: "closed", unitId } : { status: "unavailable", unitId };
    }

    // A duplicate delivery resolves to the same deterministic unit. A
    // conditional-write conflict is reconciled once by the same read.
    for (let attempt = 0; attempt < 2; attempt++) {
      const unit = await units.open({ scope: enrollment.scope, repositoryId: String(event.repositoryId),
        pullNumber, ref: pullNumber === undefined ? event.ref : undefined, commit: event.commit,
        grants: enrollment.grants, expiresAt: enrollment.expiresAt });
      if (unit) {
        return { status: unit.createdAt === unit.updatedAt ? "opened" : "updated", unitId: unit.id,
          url: unit.url ?? null, commit: unit.commit };
      }
    }
    return { status: "unavailable" };
  };
}
