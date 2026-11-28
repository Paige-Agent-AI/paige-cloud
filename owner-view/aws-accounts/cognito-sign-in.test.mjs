import assert from "node:assert/strict";
import test from "node:test";
import { InitiateAuthCommand, RespondToAuthChallengeCommand } from "@aws-sdk/client-cognito-identity-provider";
import { createPasswordSignIn } from "./cognito-sign-in.mjs";

const email = "evaluator@example.test";
const password = "synthetic-passphrase-for-tests";
const clientId = "test-client";
const challenge = { ChallengeName: "SOFTWARE_TOKEN_MFA", Session: "test-provider-session" };
const success = { AuthenticationResult: { AccessToken: "test.access.token", ExpiresIn: 900 } };

function fixture(responses) {
  const calls = [];
  const signIn = createPasswordSignIn({ clientId, secretHash: async username => "hash:" + username,
    cognito: { async send(command) {
      calls.push(command);
      assert.ok(responses.length);
      return responses.shift();
    } }
  });
  return { signIn, calls };
}

test("password-only login keeps the original Cognito result", async () => {
  const { signIn, calls } = fixture([success]);
  assert.deepEqual(await signIn(email, password), { token: "test.access.token", lifetimeSeconds: 900 });
  assert.ok(calls[0] instanceof InitiateAuthCommand);
  assert.deepEqual(calls[0].input, {
    ClientId: clientId, AuthFlow: "USER_PASSWORD_AUTH",
    AuthParameters: { USERNAME: email, PASSWORD: password, SECRET_HASH: "hash:" + email }
  });
});

test("Cognito supplies the private continuation session for the fresh password proof", async () => {
  const second = { ...challenge, Session: "fresh-test-session", ChallengeParameters: { USERNAME: "verified-subject" } };
  const { signIn, calls } = fixture([challenge, second, success]);
  assert.deepEqual(await signIn(email, password), { challenge: "authenticator_code" });
  assert.deepEqual(await signIn(email, password, "123456"), { token: "test.access.token", lifetimeSeconds: 900 });
  assert.ok(calls[1] instanceof InitiateAuthCommand);
  assert.ok(calls[2] instanceof RespondToAuthChallengeCommand);
  assert.deepEqual(calls[2].input, {
    ClientId: clientId, ChallengeName: "SOFTWARE_TOKEN_MFA", Session: "fresh-test-session",
    ChallengeResponses: { USERNAME: "verified-subject", SECRET_HASH: "hash:verified-subject", SOFTWARE_TOKEN_MFA_CODE: "123456" }
  });
});

test("missing or different provider challenges cannot bypass a requested authenticator step", async () => {
  for (const result of [success, { ...challenge, Session: "" }, { ...challenge, ChallengeName: "MFA_SETUP" }]) {
    const { signIn, calls } = fixture([result]);
    await assert.rejects(signIn(email, password, "123456"), /Expected a Cognito authenticator challenge/);
    assert.equal(calls.length, 1);
  }
  const { signIn } = fixture([challenge, { ...challenge, AuthenticationResult: success.AuthenticationResult }]);
  await assert.rejects(signIn(email, password, "123456"), /Unexpected Cognito sign-in challenge/);
});
