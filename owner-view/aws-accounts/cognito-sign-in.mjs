export function createPasswordSignIn({ clientId, initiateAuth, respondToAuthChallenge, secretHash }) {
  return async (email, password, code) => {
    const secret = await secretHash(email);
    let response = await initiateAuth({
      ClientId: clientId,
      AuthFlow: "USER_PASSWORD_AUTH",
      AuthParameters: { USERNAME: email, PASSWORD: password, SECRET_HASH: secret }
    });

    if (response.ChallengeName === "SOFTWARE_TOKEN_MFA" && typeof response.Session === "string" && response.Session) {
      if (!code) return { challenge: "authenticator_code" };

      // Recheck the password on the code submission. Keep the fresh Cognito session
      // inside this request, so the browser never receives an upstream session handle.
      const username = response.ChallengeParameters?.USERNAME || email;
      response = await respondToAuthChallenge({
        ClientId: clientId,
        ChallengeName: "SOFTWARE_TOKEN_MFA",
        Session: response.Session,
        ChallengeResponses: {
          USERNAME: username,
          SECRET_HASH: username === email ? secret : await secretHash(username),
          SOFTWARE_TOKEN_MFA_CODE: code
        }
      });
    } else if (code) {
      throw new Error("Expected a Cognito authenticator challenge");
    }

    if (response.ChallengeName) throw new Error("Unexpected Cognito sign-in challenge");
    return {
      token: response.AuthenticationResult?.AccessToken,
      lifetimeSeconds: response.AuthenticationResult?.ExpiresIn
    };
  };
}
