const meterLabels = {
  buildSeconds: "Build time",
  releases: "Production deployments",
  transferBytes: "Transfer",
  storageBytes: "Retained storage",
  privatePreviews: "Private previews",
};

function quantity(meter, value) {
  if (value == null) return "Unavailable";
  if (meter === "buildSeconds") return `${value.toLocaleString()} s`;
  if (meter.endsWith("Bytes")) return `${value.toLocaleString()} bytes`;
  return value.toLocaleString();
}

export function renderCommercialDeployment(document, view) {
  if (view.state !== "available") {
    const message = document.createElement("p");
    message.textContent = "Deployment and usage evidence is unavailable.";
    return message;
  }

  const rows = document.createElement("dl");
  const add = (label, value) => {
    const term = document.createElement("dt");
    term.textContent = label;
    const detail = document.createElement("dd");
    detail.append(value);
    rows.append(term, detail);
  };

  if (view.serving) {
    add("Status", "Serving when observed");
    add("Deployment", view.serving.deploymentId);
    const link = document.createElement("a");
    link.href = view.serving.url;
    link.textContent = "View live website";
    add("Website", link);
    const time = document.createElement("time");
    time.dateTime = view.serving.observedAt;
    time.textContent = new Date(view.serving.observedAt).toLocaleString();
    add("Observed at", time);
  } else {
    add("Status", view.build?.state === "failed" ? "Build failed" : "Serving observation unavailable");
    const coverage = { reserved: "Included capacity reserved", exhausted: "Included allowance used" };
    add("Publish coverage", coverage[view.coverage.state] ?? "Unverified");
  }
  add("Commit", view.commit);
  if (view.build) add("Build", `${view.build.id}, attempt ${view.build.attempt}`);
  if (view.work) add("Work", `${view.work.id}, attempt ${view.work.attempt}`);
  add("Recovery", view.recovery?.state === "available"
    ? `Previous deployment available: ${view.recovery.previousDeploymentId}` : "Unavailable");

  if (view.capacity.state === "observed") {
    const time = document.createElement("time");
    time.dateTime = view.capacity.observedAt;
    time.textContent = new Date(view.capacity.observedAt).toLocaleString();
    add("Usage observed at", time);
    for (const line of view.capacity.meters) {
      const pending = line.encumbered > line.measured && line.measured !== null
        ? ` · ${quantity(line.meter, line.encumbered - line.measured)} held` : "";
      add(meterLabels[line.meter], `${quantity(line.meter, line.measured)} measured · ` +
        `${quantity(line.meter, line.remaining)} remaining${pending}`);
    }
  } else {
    add("Remaining Free capacity", "Unavailable");
  }
  if (view.serving) add("This deployment", view.deploymentUsage.state === "measured" ? "1 deployment counted" : "Usage pending");
  add("Customer charge", view.customerCharge.state === "unverified" ? "Unverified"
    : `$${view.customerCharge.amountUsd} USD (${view.customerCharge.state === "quote" ? "quoted" : "settled"})`);
  add("Provider cost", view.providerCost.state === "reconciled"
    ? `$${view.providerCost.amountUsd} USD (reconciled)` : "Unverified");
  return rows;
}
