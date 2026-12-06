import { createPrivateKey } from "node:crypto";
import { readFileSync } from "node:fs";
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
  const { PAIGE_CLOUD_AGENT_CREDENTIAL: engineeringAgentCredential, PAIGE_CLOUD_CONNECTION_ID: connectionId,
    PAIGE_CLOUD_KEY_FILE: keyFile } = process.env;
  let renewableConnection;
  if (connectionId !== undefined || keyFile !== undefined) {
    if (!connectionId || !keyFile || engineeringAgentCredential !== undefined) throw new TypeError("Incomplete or mixed Agent identity.");
    renewableConnection = { connectionId, privateKey: createPrivateKey(readFileSync(keyFile)) };
  }
  const factory = createPaigeCloudMcpFactory({ scope, engineeringAgentCredential, renewableConnection });
  serveStdio(factory, {
    onerror: () => process.stderr.write("PAIGE Cloud MCP transport failed.\n")
  });
} catch {
  process.stderr.write("PAIGE Cloud MCP requires a registered environment and either a renewable Agent connection or a host-supplied credential.\n");
  process.exitCode = 1;
}
