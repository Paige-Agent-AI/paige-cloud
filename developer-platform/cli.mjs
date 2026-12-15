import { parseArgs } from "node:util";
import { checkedEnvironment, checkedServiceId, createPaigeCloudClient, PaigeCloudError, readCloudServiceStatus } from "./client.mjs";
import { createRenewablePaigeCloudClient } from "./renewable-connection.mjs";

const usage = "Usage: paige-cloud services list --organization ID --project ID --application ID --environment ID\n" +
  "       paige-cloud services show --organization ID --project ID --application ID --environment ID --service ID\n" +
  "Supply a current Engineering Agent credential on standard input, or configure a renewable connection.\n";

async function readCredential(input) {
  if (input.isTTY) throw new PaigeCloudError("credential_required");
  let value = "";
  for await (const chunk of input) {
    value += chunk;
    if (value.length > 134) throw new PaigeCloudError("credential_required");
  }
  return value.replace(/\r?\n$/, "");
}

export async function runPaigeCloudCli(args, { input, stdout, stderr, fetch, loadRenewableConnection }) {
  if (!args.length || (args.length === 1 && args[0] === "--help")) {
    stdout.write(usage);
    return 0;
  }
  if (args[0] !== "services" || !["list", "show"].includes(args[1])) {
    stderr.write(usage);
    return 2;
  }
  let scope;
  let serviceId;
  try {
    const fields = ["organization", "project", "application", "environment"];
    if (args[1] === "show") fields.push("service");
    const { values, tokens } = parseArgs({
      args: args.slice(2),
      options: Object.fromEntries(fields.map(name => [name, { type: "string" }])),
      tokens: true
    });
    if (tokens.length !== fields.length || new Set(tokens.map(token => token.name)).size !== fields.length) throw new TypeError();
    scope = checkedEnvironment(values);
    if (args[1] === "show") serviceId = checkedServiceId(values.service);
  } catch {
    stderr.write(usage);
    return 2;
  }
  try {
    const renewable = await loadRenewableConnection?.();
    const readCatalog = renewable
      ? createRenewablePaigeCloudClient({ ...renewable, environment: scope, fetch }).readServiceCatalog
      : createPaigeCloudClient({ engineeringAgentCredential: await readCredential(input), fetch }).readServiceCatalog.bind(undefined, scope);
    const result = serviceId ? await readCloudServiceStatus(readCatalog, serviceId, scope) : await readCatalog();
    stdout.write(JSON.stringify(result) + "\n");
    return 0;
  } catch (error) {
    stderr.write((error instanceof PaigeCloudError ? error.message : "Could not complete the Cloud request.") + "\n");
    return 1;
  }
}
