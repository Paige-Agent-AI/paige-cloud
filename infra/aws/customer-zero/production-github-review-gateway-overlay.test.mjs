import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { addProductionGitHubReviewGateway } from "./production-github-review-gateway-overlay.mjs";

const sha = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const original = {
  Parameters: { EngineeringAgentProductionRegistrationScopes: { Type: "String", Default: "" }, HttpsStatusEnabled: { Type: "String" } },
  Conditions: { PublishEvaluatorRoutes: { "Fn::Equals": ["true", "true"] }, EnableProductionGitHubConnection: { "Fn::Equals": ["true", "true"] } },
  Resources: {
    AccountsApi: { Type: "AWS::ApiGatewayV2::Api", Properties: { ProtocolType: "HTTP" } },
    AccountsStage: { Type: "AWS::ApiGatewayV2::Stage", Properties: { ApiId: { Ref: "AccountsApi" }, StageName: "$default" } },
    AccountsRole: { Type: "AWS::IAM::Role", Properties: { Policies: [{ PolicyName: "ExistingOrgConnection" }] } },
  },
};

test("the review route is a disabled-by-default overlay on a pinned Original Accounts template", () => {
  const qualified = addProductionGitHubReviewGateway(original, sha(original));
  const { ProductionGitHubReviewVersion: version, ...parameters } = qualified.Parameters;
  const { EnableProductionGitHubReview: condition, ...conditions } = qualified.Conditions;
  const { ProductionGitHubReviewIntegration: integration, ProductionGitHubReviewRoute: route,
    ProductionGitHubReviewInvoke: invoke, ...resources } = qualified.Resources;
  assert.deepEqual({ Parameters: parameters, Conditions: conditions, Resources: resources }, original);
  assert.equal(version.Default, "");
  assert.deepEqual(condition["Fn::And"], [{ Condition: "PublishEvaluatorRoutes" },
    { Condition: "EnableProductionGitHubConnection" }, { "Fn::Not": [{ "Fn::Equals": [{ Ref: "ProductionGitHubReviewVersion" }, ""] }] }]);
  assert.equal(route.Properties.AuthorizationType, "AWS_IAM");
  assert.equal(route.Properties.RouteKey, "POST /v1/github-production-review");
  assert.equal(integration.Properties.PayloadFormatVersion, "2.0");
  assert.deepEqual(invoke.Properties.FunctionName, integration.Properties.IntegrationUri);
  assert.match(invoke.Properties.SourceArn["Fn::Sub"], /\/\$default\/POST\/v1\/github-production-review$/);
  assert.deepEqual(invoke.Properties.SourceAccount, { Ref: "AWS::AccountId" });
  assert.equal([integration, route, invoke].every(resource => resource.Condition === "EnableProductionGitHubReview"), true);
  assert.equal(Object.hasOwn(original.Parameters, "ProductionGitHubReviewVersion"), false);
});

test("never replace a previously configured review route or apply the overlay to stale or foreign inputs", () => {
  const candidate = addProductionGitHubReviewGateway(original, sha(original));
  assert.throws(() => addProductionGitHubReviewGateway(candidate, sha(candidate)), /Exact live Accounts/);
  assert.throws(() => addProductionGitHubReviewGateway(original, "a".repeat(64)), /Exact live Accounts/);
  const changed = structuredClone(original);
  changed.Resources.AccountsStage.Properties.StageName = "different";
  assert.throws(() => addProductionGitHubReviewGateway(changed, sha(changed)), /Exact live Accounts/);
});
