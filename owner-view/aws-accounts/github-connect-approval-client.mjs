import { createHash } from "node:crypto";

const contract = "paige.cloud.github-connect-approval.invoke.v1";
const versionedArn = /^arn:aws:lambda:us-east-2:([0-9]{12}):function:[A-Za-z0-9_-]{1,64}:([1-9][0-9]{0,9})$/;

export function createGitHubConnectApprovalClient({ functionArn, accountId, invoke }) {
  const match = typeof functionArn === "string" && versionedArn.exec(functionArn);
  if (!match || match[1] !== accountId || typeof invoke !== "function") {
    throw new TypeError("Exact numeric Ohio Connect approval worker is required");
  }
  const version = match[2];

  async function call(operation, request, signal) {
    if (signal?.aborted) throw new Error("Connect approval request unavailable");
    const requestDigest = createHash("sha256").update(JSON.stringify([operation, request])).digest("hex");
    const event = { contract, operation, request, requestDigest };
    const response = await invoke({ functionArn, event, signal });
    if (signal?.aborted || response?.StatusCode !== 200 || response.FunctionError ||
        response.ExecutedVersion !== version || !(response.Payload instanceof Uint8Array) ||
        response.Payload.byteLength > 16_384) throw new Error("Connect approval worker unavailable");
    const receipt = JSON.parse(Buffer.from(response.Payload).toString("utf8"));
    if (receipt?.contract !== contract || receipt.operation !== operation ||
        receipt.requestDigest !== requestDigest || !Object.hasOwn(receipt, "result") ||
        Object.keys(receipt).length !== 4) throw new Error("Invalid Connect approval worker receipt");
    return receipt.result;
  }

  return {
    readCurrentSnapshot: (request, signal) => call("read-review-snapshot", request, signal),
    readRepositoryAccess: (request, signal) => call("observe-review-ref", request, signal),
    connectReviewedDecision: (request, signal) => call("connect-reviewed-decision", request, signal),
    async publishDecision(request, signal) {
      return await call("publish-reviewed-decision", request, signal) === true;
    },
  };
}
