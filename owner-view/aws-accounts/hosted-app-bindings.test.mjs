import assert from "node:assert/strict";
import { test } from "node:test";
import { createHostedAppBindings } from "./hosted-app-bindings.mjs";

const scope = { organization: "10000000-0000-4000-8000-000000000001", project: "ask-paige", application: "ask-paige", environment: "preview" };

function env(overrides = {}) {
  return {
    HOSTED_APP_CONFIG_JSON: JSON.stringify({
      origin: "https://app.example.test",
      accountsOrigin: "https://accounts.example.test",
      scope, releaseClass: "private-preview", askApi: false,
    }),
    COGNITO_USER_POOL_ID: "us-east-2_fixture",
    COGNITO_CLIENT_ID: "fixture-client",
    CLOUD_DB_CLUSTER_ARN: "arn:aws:rds:us-east-2:123456789012:cluster:fixture",
    CLOUD_DB_RUNTIME_SECRET_ARN: "arn:aws:secretsmanager:us-east-2:123456789012:secret:fixture",
    CLOUD_DB_NAME: "fixture",
    CLOUD_EDGE_KEY: "test-only-edge-key-with-thirty-two-characters",
    CLOUD_HOSTED_RELEASE_BUCKET: "fixture-bucket",
    ...overrides,
  };
}

test("unknown enrollment mode fails construction instead of dropping the evaluator gate", () => {
  assert.throws(() => createHostedAppBindings(env({ CLOUD_ENROLLMENT_MODE: "typo" })), /Invalid account enrollment mode/);
  assert.throws(() => createHostedAppBindings(env({ CLOUD_ENROLLMENT_MODE: "member" })), /Invalid account enrollment mode/);
});

test("admitted enrollment modes construct generic bindings for the configured scope", () => {
  for (const mode of ["evaluator-only", "members", "public"]) {
    const bindings = createHostedAppBindings(env({ CLOUD_ENROLLMENT_MODE: mode }));
    assert.deepEqual(bindings.config.scope, scope);
    assert.equal(bindings.config.askApi, false);
    assert.equal(bindings.delivery, null);
    assert.equal(typeof bindings.ports.resolveServing, "function");
  }
});
