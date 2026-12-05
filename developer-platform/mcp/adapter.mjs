import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { checkedEnvironment, createPaigeCloudClient, PaigeCloudError } from "../client.mjs";

export function createPaigeCloudMcpFactory({ scope, engineeringAgentCredential, fetch }) {
  const environment = Object.freeze(checkedEnvironment(scope));
  const cloud = createPaigeCloudClient({ engineeringAgentCredential, fetch });
  return () => {
    const server = new McpServer({ name: "paige-cloud", version: "0.1.0" });
    server.registerTool("read_service_catalog", {
      description: "Read service records, entitlements and availability for the PAIGE Cloud environment configured by the host.",
      inputSchema: z.strictObject({}),
      annotations: {
        title: "Read Cloud service catalog",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true
      }
    }, async () => {
      try {
        const catalog = await cloud.readServiceCatalog(environment);
        return { content: [{ type: "text", text: JSON.stringify(catalog) }], structuredContent: catalog };
      } catch (error) {
        const message = error instanceof PaigeCloudError ? error.message : "Could not complete the Cloud catalog read.";
        return { content: [{ type: "text", text: message }], isError: true };
      }
    });
    return server;
  };
}
