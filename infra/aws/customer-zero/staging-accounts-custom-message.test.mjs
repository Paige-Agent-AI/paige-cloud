import assert from "node:assert/strict";
import { test } from "node:test";
import { handler } from "./staging-accounts-custom-message.mjs";

test("returns the genuine Cognito event unchanged for a signup code delivery", async () => {
  const event = {
    triggerSource: "CustomMessage_SignUp",
    request: { userAttributes: { email: "qualifier@paigeagentai.test" }, codeParameter: "123456" },
    response: { emailSubject: "subject", emailMessage: "message" }
  };
  assert.equal(await handler(event), event);
});

test("returns events without a usable six-digit code unchanged", async () => {
  for (const event of [
    { triggerSource: "CustomMessage_AdminCreateUser", request: { userAttributes: {}, userName: "admin" } },
    { triggerSource: "CustomMessage_SignUp", request: { userAttributes: { email: "a@b.test" }, codeParameter: "abcdef" } },
    { triggerSource: "CustomMessage_ForgotPassword", request: {} }
  ]) {
    assert.equal(await handler(event), event);
  }
});
