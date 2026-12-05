import { parseArgs } from "node:util";
import { checkedEnvironment, createPaigeCloudClient, PaigeCloudError } from "./client.mjs";

const usage = "Usage: paige-cloud services list --organization ID --project ID --application ID --environment ID\n" +
  "Supply a current Engineering Agent credential on standard input.\n";

async function readCredential(input) {
  if (input.isTTY) throw new PaigeCloudError("credential_required");
  let value = "";
  for await (const chunk of input) {
    value += chunk;
    if (value.length > 134) throw new PaigeCloudError("credential_required");
  }
  return value.replace(/\r?\n$/, "");
}

export async function runPaigeCloudCli(args, { input, stdout, stderr, fetch }) {
  if (!args.length || (args.length === 1 && args[0] === "--help")) {
    stdout.write(usage);
    return 0;
  }
  if (args[0] !== "services" || args[1] !== "list") {
    stderr.write(usage);
    return 2;
  }
  let scope;
  try {
    const { values, tokens } = parseArgs({
      args: args.slice(2),
      options: Object.fromEntries(["organization", "project", "application", "environment"].map(name => [name, { type: "string" }])),
      tokens: true
    });
    if (tokens.length !== 4 || new Set(tokens.map(token => token.name)).size !== 4) throw new TypeError();
    scope = checkedEnvironment(values);
  } catch {
    stderr.write(usage);
    return 2;
  }
  try {
    const engineeringAgentCredential = await readCredential(input);
    const client = createPaigeCloudClient({ engineeringAgentCredential, fetch });
    const catalog = await client.readServiceCatalog(scope);
    stdout.write(JSON.stringify(catalog) + "\n");
    return 0;
  } catch (error) {
    stderr.write((error instanceof PaigeCloudError ? error.message : "Could not complete the Cloud request.") + "\n");
    return 1;
  }
}
