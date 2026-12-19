// Concrete Ask PAIGE production Conversation REQUEST authorizer runtime.
//
// Verifies the Ask owner access token against the Ask Cognito user pool/client
// (including current Cognito user status), maps the verified issuer/subject to
// a Cloud account actor, re-reads current registry application membership for
// the fixed production scope, and returns the hashed Ask authority context.
// No Cloud session cookie is ever accepted here.
import { CognitoJwtVerifier } from "aws-jwt-verify";
import { FetchError, JwksValidationError, JwtBaseError } from "aws-jwt-verify/error";
import {
  CognitoIdentityProviderClient, GetUserCommand,
} from "@aws-sdk/client-cognito-identity-provider";
import { ExecuteStatementCommand, RDSDataClient } from "@aws-sdk/client-rds-data";
import {
  askOwnerCognito, askProductionScope, askOwnerSessionCookieName, askIdentityConfig, askProductionOrigin,
  createAskProductionConversationAuthorizer,
} from "./ask-owner-session.mjs";

const clusterArn = /^arn:aws:rds:us-east-2:[0-9]{12}:cluster:[a-z0-9-]+$/;
const functionArnPattern = /^arn:aws:lambda:us-east-2:[0-9]{12}:function:[A-Za-z0-9_-]{1,64}$/;
const apiIdPattern = /^[a-z0-9]{10}$/;
const resumingAttempts = 5;

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function createAskAuthorizerRecords({
  resourceArn, secretArn, database, client = new RDSDataClient({}),
  attempts = resumingAttempts, baseDelayMs = 150, maxDelayMs = 2_000, waitImpl = wait,
}) {
  if (!clusterArn.test(resourceArn ?? "") || typeof secretArn !== "string" || !secretArn ||
      typeof database !== "string" || !database) {
    throw new TypeError("Expected the Cloud accounts database connection for the Ask authorizer");
  }
  async function query(sql, values) {
    const parameters = Object.entries(values).map(([name, value]) => ({
      name, value: { stringValue: String(value) },
    }));
    for (let attempt = 0; ; attempt += 1) {
      try {
        const response = await client.send(new ExecuteStatementCommand({
          resourceArn, secretArn, database, sql, parameters,
        }));
        return response.records ?? [];
      } catch (error) {
        if (error?.name !== "DatabaseResumingException" || attempt + 1 >= attempts) throw error;
        await waitImpl(Math.min(maxDelayMs, baseDelayMs * 2 ** attempt));
      }
    }
  }
  async function call(sql, values) {
    const field = (await query(sql, values))[0]?.[0];
    if (field?.isNull) return null;
    if (typeof field?.stringValue !== "string") throw new Error("Invalid Ask authorizer database response");
    return field.stringValue;
  }
  return Object.freeze({
    findIdentity: ({ issuer, subject }) => call(
      "SELECT CAST(cloud_accounts.find_verified_identity(:issuer, :subject) AS text)",
      { issuer, subject }),
    async readApplications(actor, organization, project) {
      const rows = await query(
        "SELECT cloud_accounts.registry_applications_with_previews(CAST(:actor AS uuid), CAST(:organization AS uuid), :project)",
        { actor, organization, project });
      if (rows.length === 1 && rows[0][0]?.isNull) return null;
      if (rows.length === 0) throw new Error("Invalid Ask authorizer registry response");
      if (rows.length === 1 && rows[0][0]?.stringValue === "") return [];
      return rows.map(([field]) => {
        if (typeof field?.stringValue !== "string") throw new Error("Invalid Ask authorizer registry row");
        return JSON.parse(field.stringValue);
      });
    },
  });
}

export function createAskOwnerIdentity({
  poolId = askOwnerCognito.userPoolId, clientId = askOwnerCognito.clientId,
  jwt = CognitoJwtVerifier.create({ userPoolId: poolId, clientId, tokenUse: "access" }),
  cognito = new CognitoIdentityProviderClient({ maxAttempts: 1 }),
}) {
  const expectedIssuer = `https://cognito-idp.us-east-2.amazonaws.com/${poolId}`;
  return Object.freeze({
    async verify(token) {
      let claims;
      try {
        claims = await jwt.verify(token);
      } catch (error) {
        if (error instanceof JwtBaseError && !(error instanceof FetchError) &&
            !(error instanceof JwksValidationError)) return null;
        throw error;
      }
      if (!claims || claims.iss !== expectedIssuer || typeof claims.sub !== "string" || !claims.sub) return null;
      let user;
      try {
        user = await cognito.send(new GetUserCommand({ AccessToken: token }), {
          abortSignal: AbortSignal.timeout(4_000),
        });
      } catch (error) {
        if (error?.name === "NotAuthorizedException" || error?.name === "UserNotFoundException") return null;
        throw error;
      }
      const attributes = new Map((user.UserAttributes ?? []).map(({ Name, Value }) => [Name, Value]));
      if (attributes.get("sub") !== claims.sub || attributes.get("email_verified") !== "true") return null;
      const email = attributes.get("email")?.trim().toLowerCase();
      return email ? { issuer: claims.iss, subject: claims.sub, email } : null;
    },
  });
}

export function createAskOwnerAuthorizer({ env = process.env, dependencies = {} } = {}) {
  const apiId = env.ASK_OWNER_API_ID;
  const functionArn = env.ASK_OWNER_FUNCTION_ARN;
  const cfg = askIdentityConfig(env);
  const origin = env.ASK_OWNER_ORIGIN || cfg.origin || askProductionOrigin;
  const edgeKey = env.ASK_OWNER_EDGE_KEY;
  const sessionFingerprintKey = env.ASK_OWNER_SESSION_FINGERPRINT_KEY;
  const ownerEmail = typeof env.ASK_OWNER_EMAIL === "string" ? env.ASK_OWNER_EMAIL.trim().toLowerCase() : "";
  if (!apiIdPattern.test(apiId ?? "") || !functionArnPattern.test(functionArn ?? "") ||
      !/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(origin) ||
      typeof edgeKey !== "string" || Buffer.byteLength(edgeKey) < 32 ||
      typeof sessionFingerprintKey !== "string" || Buffer.byteLength(sessionFingerprintKey) < 32 ||
      !ownerEmail) {
    throw new TypeError("The Ask owner authorizer configuration is incomplete");
  }
  const records = dependencies.records ?? createAskAuthorizerRecords({
    resourceArn: env.CLOUD_DB_CLUSTER_ARN,
    secretArn: env.CLOUD_DB_RUNTIME_SECRET_ARN,
    database: env.CLOUD_DB_NAME || "paige_cloud",
    ...(dependencies.recordsDependencies ?? {}),
  });
  if (!records || typeof records.findIdentity !== "function" || typeof records.readApplications !== "function") {
    throw new TypeError("Expected Ask authorizer identity and membership records");
  }
  const verifier = dependencies.identity ?? createAskOwnerIdentity({
    poolId: cfg.poolId, clientId: cfg.clientId,
    ...(dependencies.identityDependencies ?? {}),
  });
  if (!verifier || typeof verifier.verify !== "function") {
    throw new TypeError("Expected the Ask Cognito identity verifier");
  }
  const reportDenial = dependencies.reportDenial ?? (reason => {
    console.warn(JSON.stringify({ event: "ask_conversation_authorizer_denied", reason }));
  });
  return createAskProductionConversationAuthorizer({
    conversation: { apiId, functionArn, origin, scope: cfg.scope, edgeKey },
    identity: { verify: verifier.verify, findIdentity: records.findIdentity },
    isEligible: email => email === ownerEmail,
    sessionFingerprintKey,
    readApplications: records.readApplications,
    reportDenial,
  });
}

let configured;
export async function handler(event, context) {
  try {
    configured ??= createAskOwnerAuthorizer();
    return await configured(event, context);
  } catch {
    return { isAuthorized: false };
  }
}

export { askOwnerSessionCookieName };
