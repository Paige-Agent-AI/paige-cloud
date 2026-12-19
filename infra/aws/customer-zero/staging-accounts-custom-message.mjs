// STAGING-ONLY Cognito CustomMessage trigger for the isolated PAIGE Cloud
// staging user pool (us-east-2_jXAjAdTj5). The genuine Cognito confirmation or
// recovery code is recorded to this function's CloudWatch log so an authorized
// staging qualifier can complete the ordinary email verification journey
// without a readable mailbox. Cognito still generates the code, attempts the
// real delivery, and enforces the real ConfirmSignUp + AdminSetUserPassword
// flow; this function only observes. It must never be attached to a
// production pool: production customers read codes only from their own
// mailboxes, and no production path may log them.
export const handler = async event => {
  const email = event?.request?.userAttributes?.email;
  const code = event?.request?.codeParameter;
  if (typeof email === "string" && typeof code === "string" && /^[0-9]{6}$/.test(code)) {
    // One structured line per delivery; codes are single-use and short-lived.
    console.log(JSON.stringify({ stagingVerificationCode: { trigger: event.triggerSource, email, code } }));
  }
  return event;
};
