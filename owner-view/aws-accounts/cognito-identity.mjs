import { createHmac, randomBytes } from "node:crypto";
import {
  AdminSetUserPasswordCommand,
  AdminUserGlobalSignOutCommand,
  CognitoIdentityProviderClient,
  ConfirmForgotPasswordCommand,
  ConfirmSignUpCommand,
  DescribeUserPoolClientCommand,
  ForgotPasswordCommand,
  GetUserCommand,
  GlobalSignOutCommand,
  InitiateAuthCommand,
  ResendConfirmationCodeCommand,
  RespondToAuthChallengeCommand,
  SignUpCommand
} from "@aws-sdk/client-cognito-identity-provider";
import { CognitoJwtVerifier } from "aws-jwt-verify";
import { FetchError, JwksValidationError, JwtBaseError } from "aws-jwt-verify/error";
import { createPasswordSignIn } from "./cognito-sign-in.mjs";

// Shared Accounts identity factory. Used by both the Lambda runtime (runtime.mjs) and the hosted-application container binding so sign-in verification has exactly one implementation.

export function createCognitoIdentity({ userPoolId, clientId }) {
  const cognito = new CognitoIdentityProviderClient({});
  // A reserved email attempt can be spent at most once, even if the provider response is lost.
  const emailCognito = new CognitoIdentityProviderClient({ maxAttempts: 1 });
  const signInCognito = new CognitoIdentityProviderClient({ maxAttempts: 1 });
  const jwt = CognitoJwtVerifier.create({ userPoolId, clientId, tokenUse: "access" });
  let clientSecret;

  async function secretHash(email) {
    if (!clientSecret) {
      const response = await cognito.send(new DescribeUserPoolClientCommand({ UserPoolId: userPoolId, ClientId: clientId }));
      clientSecret = response.UserPoolClient?.ClientSecret;
      if (!clientSecret) throw new Error("A confidential Cognito app client is required");
    }
    // Cognito's confidential-client HMAC binds the submitted username to this app client.
    return createHmac("sha256", clientSecret).update(email + clientId).digest("base64");
  }

  async function signedToken(token) {
    try {
      return await jwt.verify(token);
    } catch (error) {
      if (error instanceof JwtBaseError && !(error instanceof FetchError) && !(error instanceof JwksValidationError)) {
        return null;
      }
      throw error;
    }
  }

  return {
    async signUp(email) {
      return emailCognito.send(new SignUpCommand({
        ClientId: clientId, SecretHash: await secretHash(email), Username: email,
        // Public callers cannot choose or know a password before ownership of the email is established.
        Password: randomBytes(32).toString("base64url"),
        UserAttributes: [{ Name: "email", Value: email }]
      }));
    },
    async confirmSignUp(email, code, password) {
      await cognito.send(new ConfirmSignUpCommand({
        ClientId: clientId, SecretHash: await secretHash(email), Username: email, ConfirmationCode: code
      }));
      try {
        await cognito.send(new AdminSetUserPasswordCommand({
          UserPoolId: userPoolId, Username: email, Password: password, Permanent: true
        }));
      } catch (error) {
        const unverified = new Error("Verified account password could not be confirmed", { cause: error });
        unverified.name = "EnrollmentPasswordUnconfirmed";
        throw unverified;
      }
    },
    async resendCode(email) {
      return emailCognito.send(new ResendConfirmationCodeCommand({
        ClientId: clientId, SecretHash: await secretHash(email), Username: email
      }));
    },
    signIn: createPasswordSignIn({
      clientId,
      secretHash,
      initiateAuth: input => signInCognito.send(new InitiateAuthCommand(input)),
      respondToAuthChallenge: input => signInCognito.send(new RespondToAuthChallengeCommand(input))
    }),
    async verify(token) {
      const claims = await signedToken(token);
      if (!claims) return null;

      let user;
      try {
        // Local JWT validation alone would keep accepting revoked tokens until expiry.
        user = await cognito.send(new GetUserCommand({ AccessToken: token }));
      } catch (error) {
        if (error.name === "NotAuthorizedException" || error.name === "UserNotFoundException") return null;
        throw error;
      }
      const attributes = new Map(user.UserAttributes?.map(({ Name, Value }) => [Name, Value]));
      if (attributes.get("sub") !== claims.sub || attributes.get("email_verified") !== "true") return null;
      const email = attributes.get("email")?.trim().toLowerCase();
      return email ? { issuer: claims.iss, subject: claims.sub, email } : null;
    },
    async signOut(token) {
      if (await signedToken(token)) {
        await cognito.send(new GlobalSignOutCommand({ AccessToken: token }));
      }
    },
    async startRecovery(email) {
      return emailCognito.send(new ForgotPasswordCommand({
        ClientId: clientId, SecretHash: await secretHash(email), Username: email
      }));
    },
    async finishRecovery(email, code, password) {
      await cognito.send(new ConfirmForgotPasswordCommand({
        ClientId: clientId, SecretHash: await secretHash(email), Username: email,
        ConfirmationCode: code, Password: password
      }));
      try {
        await cognito.send(new AdminUserGlobalSignOutCommand({ UserPoolId: userPoolId, Username: email }));
      } catch (error) {
        const unverified = new Error("Password reset session revocation could not be confirmed", { cause: error });
        unverified.name = "RecoveryRevocationUnconfirmed";
        throw unverified;
      }
    }
  };
}
