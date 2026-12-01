import { createHash, createPrivateKey } from "node:crypto";
import { readFile } from "node:fs/promises";
import { previewAgentHeader, previewAgentPath, signPreviewAgentRequest } from "../owner-view/aws-accounts/private-preview-agent.mjs";

const origin = "https://paigecloud.tech";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digestPattern = /^[a-f0-9]{64}$/;

async function main() {
  const [action, target, source, operationId, priorOperation, extra] = process.argv.slice(2);
  const { PAIGE_PREVIEW_AGENT_ID: agent, PAIGE_PREVIEW_AGENT_KEY_FILE: keyFile } = process.env;
  if (!uuid.test(agent) || !keyFile || !target || extra !== undefined) throw new Error("A Preview target, agent ID and key file are required");
  const path = previewAgentPath(target);
  let body;
  if (action === "status") {
    if (source !== undefined) throw new Error("Usage: status <target>");
  } else if (action === "publish" || action === "rollback") {
    if (!source || !uuid.test(operationId) || !(uuid.test(priorOperation) || (action === "publish" && priorOperation === "none"))) {
      throw new Error(`Usage: ${action} <target> <${action === "publish" ? "HTML file" : "SHA-256"}> <operation ID> <expected operation ID>`);
    }
    const content = action === "publish" ? await readFile(source) : undefined;
    if (content && (!content.length || content.length > 256 * 1024)) throw new Error("Preview files must be between 1 byte and 256 KiB");
    const digest = content ? createHash("sha256").update(content).digest("hex") : source;
    if (!digestPattern.test(digest)) throw new Error("The rollback target must be a SHA-256 digest");
    body = JSON.stringify({ action, operationId, expectedOperation: priorOperation === "none" ? null : priorOperation,
      digest, ...(content && { html: content.toString("base64") }) });
  } else {
    throw new Error("Choose status, publish or rollback");
  }
  const key = createPrivateKey(await readFile(keyFile));
  if (key.asymmetricKeyType !== "ed25519") throw new Error("An Ed25519 Preview signing key is required");
  const method = body === undefined ? "GET" : "POST";
  const assertion = signPreviewAgentRequest(key, { agent, origin, method, path, body });
  const response = await fetch(origin + path, { method, body, redirect: "error", signal: AbortSignal.timeout(20000),
    headers: { [previewAgentHeader]: assertion, ...(body && { "Content-Type": "application/json" }) } });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(`Preview request failed (${response.status}${result?.error ? ` ${result.error}` : ""})`);
  console.log(JSON.stringify(result));
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
