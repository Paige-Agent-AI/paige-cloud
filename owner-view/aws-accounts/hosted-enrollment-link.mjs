import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const lifetime = 30 * 60_000;
const metadataField = "paigeHostedEnrollment";
const enc = /^[A-Za-z0-9_-]+$/;
const userCode = /^[0-9]{6}$/;

export function createHostedEnrollmentLinks({ key, origins, userPoolId, clientId, clock = Date.now }) {
  if (typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key) || !userPoolId || !clientId) {
    throw new Error("Hosted enrollment requires a dedicated enrollment key and identity configuration");
  }
  const secret = Buffer.from(key, "hex");
  const allowed = new Set(origins);
  for (const origin of allowed) {
    const url = new URL(origin);
    if (url.protocol !== "https:" || url.origin !== origin || !/^[a-z0-9.-]+$/.test(url.host)) {
      throw new Error("Hosted enrollment origins must be exact HTTPS hostnames");
    }
  }
  const context = Buffer.from(JSON.stringify(["paige-hosted-enrollment-v1", userPoolId, clientId]));

  function open(ticket) {
    if (typeof ticket !== "string" || ticket.length > 2048 || !enc.test(ticket)) return null;
    const bytes = Buffer.from(ticket, "base64url");
    if (bytes.length <= 28 || bytes.toString("base64url") !== ticket) return null;
    try {
      const decipher = createDecipheriv("aes-256-gcm", secret, bytes.subarray(0, 12));
      decipher.setAAD(context);
      decipher.setAuthTag(bytes.subarray(12, 28));
      const { origin, email, expires } = JSON.parse(Buffer.concat([
        decipher.update(bytes.subarray(28)), decipher.final()
      ]));
      const remaining = expires - clock();
      if (allowed.has(origin) && typeof email === "string" && Number.isSafeInteger(expires) &&
          remaining > 0 && remaining <= lifetime) return { origin, email };
    } catch {
      return null;
    }
    return null;
  }

  return {
    allows: origin => allowed.has(origin),
    metadata(origin, email) {
      if (!allowed.has(origin)) throw new Error("Hosted enrollment origin is unavailable");
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", secret, iv);
      cipher.setAAD(context);
      const body = Buffer.concat([cipher.update(JSON.stringify({ origin, email, expires: clock() + lifetime })), cipher.final()]);
      return { [metadataField]: Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url") };
    },
    redeem(origin, link) {
      if (typeof link !== "string" || link.length > 2055) return null;
      const delimiter = link.indexOf(".");
      if (delimiter < 1) return null;
      const ticket = open(link.slice(0, delimiter));
      const code = link.slice(delimiter + 1);
      return ticket && ticket.origin === origin && userCode.test(code) ? { email: ticket.email, code } : null;
    },
    customMessage(event) {
      const request = event.request;
      const token = request?.clientMetadata?.[metadataField];
      if (!Object.hasOwn(request?.clientMetadata ?? {}, metadataField) ||
          !["CustomMessage_SignUp", "CustomMessage_ResendCode"].includes(event.triggerSource)) return event;
      const ticket = open(token);
      if (!ticket || event.userPoolId !== userPoolId || event.callerContext?.clientId !== clientId ||
          request.userAttributes?.email?.trim().toLowerCase() !== ticket.email || request.codeParameter !== "{####}") {
        throw new Error("Hosted enrollment message unavailable");
      }
      // Cognito substitutes the code. The fragment stays out of the HTTP request and referrer.
      const link = ticket.origin + "/verify-email#enrollment=" + token + "." + request.codeParameter;
      event.response = { ...event.response,
        emailSubject: "Verify your email",
        emailMessage: '<p><a ses:no-track href="' + link + '">Verify email and set your password</a></p>' +
          "<p>This link expires in 30 minutes. If you did not request an account, you can ignore this email.</p>"
      };
      return event;
    }
  };
}
