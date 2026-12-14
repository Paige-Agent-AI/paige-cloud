import { createHash } from "node:crypto";

const version = "ProductionGitHubReviewVersion";
const condition = "EnableProductionGitHubReview";
const integration = "ProductionGitHubReviewIntegration";
const route = "ProductionGitHubReviewRoute";
const invoke = "ProductionGitHubReviewInvoke";
const api = "AccountsApi";
const functionArn = 'arn:${AWS::Partition}:lambda:${AWS::Region}:${AWS::AccountId}:function:paige-cloud-production-github-review:${ProductionGitHubReviewVersion}';
const authorizedPath = 'arn:${AWS::Partition}:execute-api:${AWS::Region}:${AWS::AccountId}:${AccountsApi}/$default/POST/v1/github-production-review';

// Apply to the freshly read CloudFormation Original object. The operator pins
// the hash of its serialized form before preparing and evaluating the change.
export function addProductionGitHubReviewGateway(original, expectedSha256) {
  const serialized = JSON.stringify(original);
  if (!original || !/^[a-f0-9]{64}$/.test(expectedSha256 ?? "") ||
      createHash("sha256").update(serialized).digest("hex") !== expectedSha256 ||
      original.Resources?.[api]?.Properties?.ProtocolType !== "HTTP" ||
      original.Resources?.AccountsStage?.Properties?.ApiId?.Ref !== api ||
      original.Resources.AccountsStage.Properties.StageName !== "$default" ||
      !original.Conditions?.PublishEvaluatorRoutes || !original.Conditions.EnableProductionGitHubConnection ||
      !original.Parameters || Object.hasOwn(original.Parameters, version) || Object.hasOwn(original.Conditions, condition) ||
      [integration, route, invoke].some(key => Object.hasOwn(original.Resources, key))) {
    throw new TypeError("Exact live Accounts provider template required");
  }

  const candidate = JSON.parse(serialized);
  candidate.Parameters[version] = { Type: "String", Default: "", AllowedPattern: "(|[1-9][0-9]{0,9})" };
  candidate.Conditions[condition] = { "Fn::And": [
    { Condition: "PublishEvaluatorRoutes" }, { Condition: "EnableProductionGitHubConnection" },
    { "Fn::Not": [{ "Fn::Equals": [{ Ref: version }, ""] }] },
  ] };
  candidate.Resources[integration] = { Type: "AWS::ApiGatewayV2::Integration", Condition: condition, Properties: {
    ApiId: { Ref: api }, IntegrationType: "AWS_PROXY", IntegrationUri: { "Fn::Sub": functionArn },
    PayloadFormatVersion: "2.0", TimeoutInMillis: 10000,
  } };
  candidate.Resources[route] = { Type: "AWS::ApiGatewayV2::Route", Condition: condition, Properties: {
    ApiId: { Ref: api }, RouteKey: "POST /v1/github-production-review", AuthorizationType: "AWS_IAM",
    Target: { "Fn::Sub": 'integrations/${ProductionGitHubReviewIntegration}' },
  } };
  candidate.Resources[invoke] = { Type: "AWS::Lambda::Permission", Condition: condition, Properties: {
    Action: "lambda:InvokeFunction", Principal: "apigateway.amazonaws.com", FunctionName: { "Fn::Sub": functionArn },
    SourceAccount: { Ref: "AWS::AccountId" }, SourceArn: { "Fn::Sub": authorizedPath },
  } };
  return candidate;
}
