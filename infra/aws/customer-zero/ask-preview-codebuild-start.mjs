import { createHash } from "node:crypto";

const account = "915087794461";
const region = "us-east-2";
const endpoint = "codebuild.us-east-2.amazonaws.com";
const project = "paige-cloud-ask-preview-build-runner";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const validToken = /^[A-Za-z0-9_-]{1,64}$/;
const digest = /^[a-f0-9]{64}$/;
const maxCallMs = 10_000;
const wireDecoder = new TextDecoder("utf-8", { fatal: true });

// Only this transport can report that it never handed a request to the network.
export const codeBuildStartNotSent = Symbol("CodeBuild StartBuild not sent");

async function withinDeadline(signal, action) {
  signal.throwIfAborted();
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([action(), aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

// The host injects the pinned AWS SDK constructors, the approved role's temporary
// credentials, a bounded HTTP handler, and the original Work authority reader.
export function createAskPreviewCodeBuildStart(ports) {
  return createPinnedOhioCodeBuildStart({ ...ports, accountId: account, projectName: project });
}

export function createPinnedOhioCodeBuildStart({
  CodeBuildClient, StartBuildCommand, STSClient, GetCallerIdentityCommand,
  getCredentials, canSend, httpHandler, senderRole, accountId, projectName, clock = Date.now,
}) {
  if (![CodeBuildClient, StartBuildCommand, STSClient, GetCallerIdentityCommand,
    getCredentials, canSend, httpHandler?.handle, clock].every(value => typeof value === "function") ||
      typeof accountId !== "string" || !/^[0-9]{12}$/.test(accountId) ||
      typeof projectName !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{1,149}$/.test(projectName) ||
    typeof senderRole !== "string" || !/^[A-Za-z0-9_+=,.@-]{1,64}$/.test(senderRole)) {
    throw new TypeError("Protected CodeBuild start transport requires the qualified SDK and Work authority");
  }
  const senderPrefix = `arn:aws:sts::${accountId}:assumed-role/${senderRole}/`;

  return async function startBuild(request, context) {
    const work = structuredClone(context?.work);
    const sendId = context?.sendId;
    const { arn, principalId, accessKeyIdSha256 } = context?.caller ?? {};
    const sentNotAfter = context?.sentNotAfter;
    const now = clock();
    if (request?.projectName !== projectName || typeof request.idempotencyToken !== "string" ||
        !validToken.test(request.idempotencyToken) || Object.keys(request).length !== 2 ||
        !uuid.test(work?.operationId ?? "") || !uuid.test(work?.workId ?? "") || !uuid.test(sendId ?? "") ||
        typeof work.markedVersion !== "string" || !/^[1-9][0-9]*$/.test(work.markedVersion) ||
        !Number.isSafeInteger(work.attempt) || work.attempt < 1 ||
        typeof arn !== "string" || !arn.startsWith(senderPrefix) ||
        typeof principalId !== "string" || !principalId ||
        typeof accessKeyIdSha256 !== "string" || !digest.test(accessKeyIdSha256) ||
        !Number.isSafeInteger(now) || !Number.isSafeInteger(sentNotAfter) || sentNotAfter <= now) return codeBuildStartNotSent;

    const input = Object.freeze({ projectName, idempotencyToken: request.idempotencyToken });
    const fence = Object.freeze({ request: input, work: Object.freeze(work), sendId,
      caller: Object.freeze({ arn, principalId, accessKeyIdSha256 }), sentNotAfter });
    const signal = AbortSignal.timeout(Math.min(sentNotAfter - now, maxCallMs));
    let enteredNetwork = false;
    const expired = () => signal.aborted || clock() >= sentNotAfter;
    try {
      const supplied = await withinDeadline(signal, () => getCredentials(fence, signal));
      const { accessKeyId, secretAccessKey, sessionToken, expiration } = supplied ?? {};
      if (expired() || ![accessKeyId, secretAccessKey, sessionToken].every(value => typeof value === "string" && value) ||
          createHash("sha256").update(accessKeyId).digest("hex") !== accessKeyIdSha256 ||
          !(expiration instanceof Date) || !(expiration.getTime() > sentNotAfter)) return codeBuildStartNotSent;
      const pinned = Object.freeze({ accessKeyId, secretAccessKey, sessionToken });
      // AWS SDK attaches provenance metadata to the object it receives.
      // Both clients draw the same session values from this private snapshot.
      const config = { region, maxAttempts: 1, credentials: async () => ({ ...pinned }) };
      const sts = new STSClient({ ...config, endpoint: "https://sts.us-east-2.amazonaws.com", requestHandler: httpHandler });
      const identity = await withinDeadline(signal, () => sts.send(new GetCallerIdentityCommand({}), { abortSignal: signal }));
      if (expired() || identity?.Account !== accountId || identity.Arn !== arn || identity.UserId !== principalId) return codeBuildStartNotSent;

      let handled = false;
      const guardedHandler = {
        metadata: httpHandler.metadata,
        async handle(httpRequest, options) {
          if (handled) throw new Error("CodeBuild request already evaluated");
          handled = true;
          const { protocol, hostname, method, path, body, port } = httpRequest;
          const payload = JSON.parse(typeof body === "string" ? body : wireDecoder.decode(body));
          if (protocol !== "https:" || hostname !== endpoint || method !== "POST" || path !== "/" ||
              (port !== undefined && port !== 443) ||
              httpRequest.headers["x-amz-target"] !== "CodeBuild_20161006.StartBuild" ||
              Object.keys(payload).length !== 2 || payload.projectName !== input.projectName ||
              payload.idempotencyToken !== input.idempotencyToken ||
              expired() || await canSend(fence, signal) !== true || expired()) throw new Error("Protected Work send withheld");
          enteredNetwork = true;
          return httpHandler.handle(httpRequest, { ...options, abortSignal: signal });
        },
        destroy() {},
      };
      const client = new CodeBuildClient({ ...config, endpoint: `https://${endpoint}`, requestHandler: guardedHandler });
      const response = await withinDeadline(signal, () => client.send(new StartBuildCommand(input), { abortSignal: signal }));
      return enteredNetwork ? response : codeBuildStartNotSent;
    } catch (error) {
      if (enteredNetwork) throw error;
      return codeBuildStartNotSent;
    }
  };
}
