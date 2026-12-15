import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { checkedEnvironment, createPaigeCloudClient, PaigeCloudError, readCloudServiceStatus } from "../client.mjs";
import { createRenewablePaigeCloudClient } from "../renewable-connection.mjs";

export function createPaigeCloudMcpFactory({ scope, engineeringAgentCredential, renewableConnection, fetch }) {
  const environment = Object.freeze(checkedEnvironment(scope));
  if (renewableConnection && engineeringAgentCredential !== undefined) throw new TypeError("Configure one Agent identity.");
  const cloud = renewableConnection
    ? createRenewablePaigeCloudClient({ environment, connectionId: renewableConnection.connectionId,
      privateKey: renewableConnection.privateKey, fetch })
    : createPaigeCloudClient({ engineeringAgentCredential, fetch });
  const readCatalog = () => cloud.readServiceCatalog(environment);
  const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
  async function resultFor(read) {
    try {
      const result = await read();
      return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
    } catch (error) {
      const message = error instanceof PaigeCloudError ? error.message : "Could not complete the Cloud catalog read.";
      return { content: [{ type: "text", text: message }], isError: true };
    }
  }
  return () => {
    const server = new McpServer({ name: "paige-cloud", version: "0.1.0" });
    server.registerTool("read_service_catalog", {
      description: "Read service records, entitlements and availability for the PAIGE Cloud environment configured by the host.",
      inputSchema: z.strictObject({}),
      annotations: { title: "Read Cloud service catalog", ...readOnly }
    }, () => resultFor(readCatalog));
    server.registerTool("read_service_status", {
      description: "Read one service's recorded status and evidence from the authorized environment catalog.",
      inputSchema: z.strictObject({ serviceId: z.string().max(70).regex(/^cloud\.[a-z][a-z0-9-]{0,63}$/) }),
      annotations: { title: "Read Cloud service status", ...readOnly }
    }, ({ serviceId }) => resultFor(() => readCloudServiceStatus(readCatalog, serviceId, environment)));
    return server;
  };
}
