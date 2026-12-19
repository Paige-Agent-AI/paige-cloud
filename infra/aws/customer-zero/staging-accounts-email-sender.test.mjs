import assert from "node:assert/strict";
import { test } from "node:test";
import { handler } from "./staging-accounts-email-sender.mjs";

test("returns an empty response for events without an encrypted code", async () => {
  for (const event of [
    { triggerSource: "CustomEmailSender_SignUp", request: { userAttributes: { email: "a@b.test" } } },
    { triggerSource: "CustomEmailSender_ForgotPassword", request: {} },
    {}
  ]) {
    assert.deepEqual(await handler(event), {});
  }
});
