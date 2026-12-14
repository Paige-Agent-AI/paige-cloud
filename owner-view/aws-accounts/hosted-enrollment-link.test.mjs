import assert from "node:assert/strict";
import { test } from "node:test";
import { createAccountHandler } from "./handler.mjs";
import { createHostedEnrollmentLinks } from "./hosted-enrollment-link.mjs";

const cloud = "https://cloud.example.test";
const first = "https://customer-one.example.com";
const second = "https://customer-two.example.com";
const password = "fixture-only-passphrase";
const edgeKey = "fixture-edge-credential-at-least-32-characters";
const error = name => Object.assign(new Error("provider fixture"), { name });

function fixture(enrollmentMode = "public") {
  let time = 1_700_000_000_000;
  const config = { key: "a4".repeat(32), origins: [first, second], userPoolId: "fixture-pool", clientId: "fixture-client",
    clock: () => time };
  const hostedEnrollment = createHostedEnrollmentLinks(config);
  const mailer = createHostedEnrollmentLinks(config);
  const provider = new Map();
  const accounts = new Map();
  const reservations = [];
  const messages = [];
  const confirmations = [];
  let serial = 0;

  function message(email, metadata, triggerSource) {
    return { triggerSource, userPoolId: config.userPoolId, callerContext: { clientId: config.clientId },
      request: { userAttributes: { email }, codeParameter: "{####}", clientMetadata: metadata }, response: {} };
  }

  function send(email, metadata, source) {
    const code = String(++serial).padStart(6, "0");
    const result = mailer.customMessage(message(email, metadata, source));
    provider.get(email).code = code;
    if (metadata) assert.match(result.response.emailMessage, /<a ses:no-track href=/);
    messages.push(result.response.emailMessage?.match(/href="([^"]+)"/)?.[1].replace("{####}", code));
  }

  const handler = createAccountHandler({
    origin: cloud, enrollmentMode, edgeKey, evaluatorEmails: ["evaluator@example.test"], hostedAccountOrigins: [first, second], hostedEnrollment,
    records: {
      async reserveAccountEmail(...args) { reservations.push(args); return true; },
      async recordIdentity({ subject }) {
        if (!accounts.has(subject)) accounts.set(subject, `account-${accounts.size + 1}`);
        return accounts.get(subject);
      },
      async findIdentity({ subject }) { return accounts.get(subject); },
      async organizationDetails() { return undefined; }
    },
    identity: {
      async signUp(email, profile) {
        if (provider.has(email)) throw error("UsernameExistsException");
        provider.set(email, { profile, subject: `id-${provider.size + 1}` });
        send(email, profile?.metadata, "CustomMessage_SignUp");
      },
      async resendCode(email, metadata) {
        if (!provider.has(email)) throw error("UserNotFoundException");
        if (provider.get(email).password) throw error("InvalidParameterException");
        send(email, metadata, "CustomMessage_ResendCode");
      },
      async confirmSignUp(email, code, candidate) {
        confirmations.push(email);
        const user = provider.get(email);
        if (user?.password) throw error("NotAuthorizedException");
        if (code !== user?.code) throw error("CodeMismatchException");
        user.password = candidate;
      },
      async signIn(email, candidate) {
        const user = provider.get(email);
        if (candidate !== user?.password) throw error("NotAuthorizedException");
        return { token: `test.${user.subject}.token`, lifetimeSeconds: 900 };
      },
      async verify(token) {
        for (const [email, user] of provider) {
          if (user.password && token === `test.${user.subject}.token`) return { email, issuer: cloud, subject: user.subject };
        }
        return null;
      }
    }
  });
  const request = (origin, path, body, options = {}) => handler({
    requestContext: { http: { method: options.method ?? "POST" } },
    rawPath: path.startsWith("/") ? path : "/api/cloud/auth/" + path,
    headers: { origin: options.requestOrigin ?? origin, "content-type": "application/json", "x-paige-cloud-edge": edgeKey,
      "x-paige-viewer-ip": options.network ?? "192.0.2.18", ...(origin !== cloud && { "x-paige-cloud-hosted-origin": origin }) },
    body: JSON.stringify(body), cookies: options.cookies
  });
  return { request, config, hostedEnrollment, mailer, message, reservations, messages, confirmations,
    advance: by => { time += by; }, accounts, provider, handler };
}

const profile = email => ({ firstName: " Ana ", lastName: "Nguyễn", email });
const link = url => new URL(url).hash.slice("#enrollment=".length);

test("two independent public registrations use their ordinary signed-in Accounts identities", async () => {
  const f = fixture();
  for (const [origin, email] of [[first, "a@example.test"], [second, "b@example.test"]]) {
    const result = await f.request(origin, "register", profile(email));
    assert.equal(result.statusCode, 202);
    assert.deepEqual(JSON.parse(result.body), { next: "check_email" });
    assert.equal(f.provider.get(email).profile.firstName, "Ana");
    assert.equal(f.provider.get(email).profile.lastName, "Nguyễn");
    const url = new URL(f.messages.at(-1));
    assert.equal(url.origin, origin);
    assert.equal(url.search, "");
    assert.equal(url.pathname, "/verify-email");
    assert.ok(!url.href.includes(email));
    const naked = await f.request(origin, "session", undefined, { method: "GET" });
    assert.equal(naked.statusCode, 401);
    const opened = await f.request(origin, "register/complete", { link: link(url), password }, { network: "2001:db8::18" });
    assert.equal(opened.statusCode, 204);
    assert.equal(opened.cookies, undefined);
    const auth = await f.request(origin, "sign-in", { email, password });
    assert.equal(auth.statusCode, 204);
    assert.match(auth.cookies[0], /Secure; HttpOnly; SameSite=Lax/);
    assert.doesNotMatch(auth.cookies[0], /Domain=/i);
    assert.equal((await f.request(origin, "session", undefined, { method: "GET", cookies: auth.cookies })).statusCode, 204);
  }
  assert.equal(f.accounts.size, 2);
  assert.equal(new Set(f.accounts.values()).size, 2);
  assert.equal(f.confirmations.length, 2);
  assert.equal(f.reservations.length, 2);
  assert.ok(f.reservations.every(([lane, network, recipient]) => lane === "enrollment" &&
    [network, recipient].every(value => /^[a-f0-9]{64}$/.test(value))));
});

test("wrong origin, expired, altered and consumed links cannot set a second password", async () => {
  const f = fixture();
  const email = "a@example.test";
  await f.request(first, "register", profile(email));
  const original = link(f.messages[0]);
  const finish = (origin, value, newPassword = password) => f.request(origin, "register/complete", { link: value, password: newPassword });
  assert.equal((await finish(second, original)).statusCode, 400);
  assert.equal((await finish(first, (original[0] === "a" ? "b" : "a") + original.slice(1))).statusCode, 400);
  assert.equal(f.confirmations.length, 0);
  assert.equal((await finish(first, original, "short")).statusCode, 400);
  assert.equal(f.confirmations.length, 0);
  assert.equal((await finish(first, original)).statusCode, 204);
  assert.equal((await finish(first, original, "different-fixture-passphrase")).body, '{"error":"invalid_enrollment_link"}');
  assert.equal(f.provider.get(email).password, password);
  f.advance(30 * 60_000);
  assert.equal((await finish(first, original)).statusCode, 400);
  assert.equal(f.confirmations.length, 2);
});

test("duplicate and resend responses withhold account existence and never retry a mail automatically", async () => {
  const f = fixture();
  const email = "a@example.test";
  const initial = await f.request(first, "register", profile(email));
  const repeat = await f.request(first, "register", { ...profile(email), firstName: "Replacement" });
  assert.deepEqual(repeat, initial);
  assert.equal(f.messages.length, 1);
  assert.equal(f.provider.get(email).profile.firstName, "Ana");
  const unknown = await f.request(first, "register/resend", { email: "unknown@example.test" });
  const resent = await f.request(first, "register/resend", { email });
  assert.deepEqual(unknown, resent);
  assert.equal(f.messages.length, 2);
  assert.equal((await f.request(first, "register/complete", { link: link(f.messages[0]), password })).statusCode, 400);
  assert.equal((await f.request(first, "register/complete", { link: link(f.messages[1]), password })).statusCode, 204);
  assert.deepEqual(await f.request(first, "register/resend", { email }), unknown);
  assert.equal(f.messages.length, 2);
});

test("Cognito message customization verifies the recipient, pool, client, origin grant and event type", () => {
  const f = fixture();
  const email = "a@example.test";
  const metadata = f.hostedEnrollment.metadata(first, email);
  const legacy = f.message(email, undefined, "CustomMessage_SignUp");
  assert.deepEqual(f.mailer.customMessage(legacy).response, {});
  const recovery = f.message(email, metadata, "CustomMessage_ForgotPassword");
  assert.deepEqual(f.mailer.customMessage(recovery).response, {});
  assert.throws(() => f.mailer.customMessage(f.message("wrong@example.test", metadata, "CustomMessage_SignUp")));
  const pending = f.message(email, metadata, "CustomMessage_SignUp");
  assert.throws(() => f.mailer.customMessage({ ...pending, userPoolId: "other-pool" }));
  assert.throws(() => f.mailer.customMessage({ ...pending, callerContext: { clientId: "another-client" } }));
  assert.throws(() => createHostedEnrollmentLinks({ ...f.config, origins: [second] }).customMessage(pending));
  f.advance(30 * 60_000);
  assert.throws(() => f.mailer.customMessage(pending));
});

test("only opted-in hosted origins can register, without reopening corporate signup", async () => {
  const f = fixture();
  const limited = fixture("members");
  const evaluator = fixture("evaluator-only");
  for (const result of [
    await f.request(cloud, "register", profile("a@example.test")),
    await f.request("https://invalid.example.test", "register", profile("a@example.test")),
    await evaluator.request(first, "register", profile("a@example.test")),
    await f.request(first, "sign-up", { email: "a@example.test" }),
    await f.request(first, "register/complete", undefined, { method: "GET" })
  ]) assert.equal(result.statusCode, 404);
  const denied = await f.request(first, "register", profile("a@example.test"), { requestOrigin: second });
  assert.equal(denied.statusCode, 403);
  const malformed = await f.request(first, "register", { ...profile("a@example.test"), role: "owner" });
  assert.equal(malformed.statusCode, 400);
  assert.equal((await limited.request(first, "register", profile("a@example.test"))).statusCode, 202);
  assert.equal((await limited.request(cloud, "sign-up", { email: "b@example.test" })).statusCode, 403);
  assert.equal(f.messages.length, 0);
  assert.equal(f.reservations.length, 0);
});
