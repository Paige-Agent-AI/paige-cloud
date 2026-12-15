import { S3Client } from "@aws-sdk/client-s3";
import { createCognitoIdentity } from "./cognito-identity.mjs";
import { createAccountRecords } from "./account-records.mjs";
import { hostedAppConfigFromEnv } from "./hosted-app-config.mjs";
import { createAccountsSessionResolver, createAccountsServingResolver } from "./hosted-app-accounts.mjs";
import { createHostedReleaseStore, createHostedBuildEvidenceReader } from "./hosted-release-store.mjs";
import { createHttpWorkPorts } from "./hosted-work-client.mjs";
import { createHostedDeliveryAuthority } from "./hosted-delivery-authority.mjs";
import { createHostedDelivery } from "./hosted-delivery.mjs";

// Deployment binding shared by the Lambda entry and the container entry.
//
// Everything tenant-specific arrives through the environment: the hosted
// application configuration, the Accounts database and Cognito bindings,
// the versioned release bucket, the delivery authorities, and — for
// askApi deployments — the original Work host endpoint and secret. The
// same code path serves any scope; provisioning a new paid application
// is configuration plus registry grants, never a source change.
export function createHostedAppBindings(env = process.env) {
  const config = hostedAppConfigFromEnv(env);
  const {
    COGNITO_USER_POOL_ID, COGNITO_CLIENT_ID,
    CLOUD_DB_CLUSTER_ARN, CLOUD_DB_RUNTIME_SECRET_ARN, CLOUD_DB_NAME,
    CLOUD_EDGE_KEY, CLOUD_EVALUATORS, CLOUD_ENROLLMENT_MODE,
    CLOUD_HOSTED_RELEASE_BUCKET, HOSTED_DELIVERY_AUTHORITIES_JSON,
    HOSTED_WORK_ENDPOINT, HOSTED_WORK_SECRET,
  } = env;
  if (!COGNITO_USER_POOL_ID || !COGNITO_CLIENT_ID) throw new Error("Cognito binding is required");
  if (!CLOUD_EDGE_KEY) throw new Error("The Cloud edge key is required");
  if (!CLOUD_HOSTED_RELEASE_BUCKET) throw new Error("Hosted release bucket binding is required");
  // Mirror handler.mjs: any mode outside the admitted set is a deployment
  // error at startup, never a silent drop of the evaluator allowlist.
  const enrollmentMode = CLOUD_ENROLLMENT_MODE ?? "evaluator-only";
  if (!["evaluator-only", "members", "public"].includes(enrollmentMode)) {
    throw new Error("Invalid account enrollment mode");
  }

  const identity = createCognitoIdentity({ userPoolId: COGNITO_USER_POOL_ID, clientId: COGNITO_CLIENT_ID });
  const records = createAccountRecords({
    resourceArn: CLOUD_DB_CLUSTER_ARN, secretArn: CLOUD_DB_RUNTIME_SECRET_ARN, database: CLOUD_DB_NAME,
  });

  const evaluators = new Set((CLOUD_EVALUATORS ?? "").split(",").map(value => value.trim().toLowerCase()).filter(Boolean));
  const isEligible = enrollmentMode === "evaluator-only"
    ? email => evaluators.has(email)
    : () => true;

  const resolveSession = createAccountsSessionResolver({
    verify: token => identity.verify(token),
    findIdentity: user => records.findIdentity(user),
    isEligible,
    listApplications: (actor, organization, project) => records.registryApplications(actor, organization, project),
    sessionFingerprintKey: CLOUD_EDGE_KEY,
  });

  const s3 = new S3Client({});
  const store = createHostedReleaseStore(s3, CLOUD_HOSTED_RELEASE_BUCKET);
  const resolveServing = createAccountsServingResolver({
    resolveSession, readServingPin: store.readServingPin,
  });

  const ports = {
    resolveServing,
    readManifest: store.readManifest,
    readObject: store.readObject,
    resolveSession,
  };
  if (config.askApi) {
    if (!HOSTED_WORK_ENDPOINT || !HOSTED_WORK_SECRET) {
      throw new Error("An askApi deployment requires its Work host binding");
    }
    const work = createHttpWorkPorts({ endpoint: HOSTED_WORK_ENDPOINT, secret: HOSTED_WORK_SECRET });
    ports.invokeOriginal = work.invokeOriginal;
    ports.openOriginalEvents = work.openOriginalEvents;
  }

  const delivery = HOSTED_DELIVERY_AUTHORITIES_JSON
    ? createHostedDelivery({
        authorize: createHostedDeliveryAuthority({ authorities: HOSTED_DELIVERY_AUTHORITIES_JSON }),
        readVerifiedBuild: createHostedBuildEvidenceReader(s3, CLOUD_HOSTED_RELEASE_BUCKET),
        readVerifiedHistoricalRelease: store.readVerifiedHistoricalRelease,
        readServing: async actor => ({ scope: actor.scope, serving: await store.readServingPin(actor.scope) }),
        commitCurrentRelease: store.commitCurrentRelease,
      })
    : null;

  return Object.freeze({ config, ports, delivery, store });
}
