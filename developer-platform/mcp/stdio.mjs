import process from "node:process";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createPaigeCloudMcpFactory } from "./adapter.mjs";

try {
  const scope = {
    organization: process.env.PAIGE_ORGANIZATION_ID,
    project: process.env.PAIGE_PROJECT_ID,
    application: process.env.PAIGE_APPLICATION_ID,
    environment: process.env.PAIGE_ENVIRONMENT_ID
  };
  const engineeringAgentCredential = process.env.PAIGE_CLOUD_AGENT_CREDENTIAL;
  const factory = createPaigeCloudMcpFactory({ scope, engineeringAgentCredential });
  serveStdio(factory, {
    onerror: () => process.stderr.write("PAIGE Cloud MCP transport failed.\n")
  });
} catch {
  process.stderr.write("PAIGE Cloud MCP requires a registered environment and a host-supplied Engineering Agent credential.\n");
  process.exitCode = 1;
}
