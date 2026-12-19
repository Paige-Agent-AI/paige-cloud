import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const template = readFileSync(new URL("template.yaml", import.meta.url), "utf8").replaceAll("\r\n", "\n");

test("the events function URL streams and is reachable only through the named distribution", () => {
  // A function URL is required: an API Gateway HTTP API proxy buffers SSE.
  assert.match(template, /Type: AWS::Lambda::Url/);
  assert.match(template, /InvokeMode: RESPONSE_STREAM/);
  // AWS_IAM + CloudFront OAC (the supported private-CloudFront pattern), not a public NONE URL.
  assert.match(template, /AuthType: AWS_IAM/);
  // The URL is pinned to an alias to the published version, not $LATEST.
  assert.match(template, /Type: AWS::Lambda::Alias/);
  assert.match(template, /FunctionVersion: !Ref EventsFunctionVersion/);
  assert.match(template, /Qualifier: !Ref EventsAlias/);
  assert.match(template, /TargetFunctionArn: !GetAtt EventsAlias.Arn/);
  assert.match(template, /CodeSha256: !Ref ArtifactChecksum/);
  // CloudFront OAC signs for the lambda origin.
  assert.match(template, /Type: AWS::CloudFront::OriginAccessControl/);
  assert.match(template, /OriginAccessControlOriginType: lambda/);
  assert.match(template, /SigningBehavior: always/);
  // BOTH required invoke permissions, each scoped to the exact distribution.
  const urlPermission = template.split("EventsUrlInvokePermission:")[1].split("EventsFunctionInvokePermission:")[0];
  const fnPermission = template.split("EventsFunctionInvokePermission:")[1].split(/\nOutputs:/)[0];
  for (const block of [urlPermission, fnPermission]) {
    assert.match(block, /Principal: cloudfront\.amazonaws\.com/);
    assert.match(block, /SourceArn: !Ref DistributionArn/);
  }
  assert.match(urlPermission, /Action: lambda:InvokeFunctionUrl/);
  assert.match(urlPermission, /FunctionUrlAuthType: AWS_IAM/);
  assert.match(fnPermission, /Action: lambda:InvokeFunction\b/);
  // Hostname output strips the scheme and the trailing slash.
  assert.match(template, /Value: !Select \[0, !Split \['\/', !Select \[1, !Split \['\/\/', !GetAtt EventsFunctionUrl.FunctionUrl\]\]\]\]/);
});

test("the streaming function is bounded and holds only durable-read authority", () => {
  assert.match(template, /Timeout: 60/);
  assert.match(template, /MaxValue: 55000/);
  const rolePolicy = template.split("EventsRole:")[1].split("EventsFunction:")[0];
  assert.match(rolePolicy, /rds-data:ExecuteStatement/);
  assert.match(rolePolicy, /Resource: !Ref RuntimeSecretArn/);
  // The execution role itself has no invoke, storage-write, or wildcard authority.
  assert.doesNotMatch(rolePolicy, /lambda:Invoke/);
  assert.doesNotMatch(rolePolicy, /s3:Put|s3:Delete/);
  assert.doesNotMatch(rolePolicy, /Action: \*/);
});

test("identity is verified at the function and the edge secret is injected, never inlined", () => {
  // The function performs its own Ask owner verification (no authorizer context on a URL).
  assert.match(template, /ASK_OWNER_EMAIL: !Ref AskOwnerEmail/);
  assert.match(template, /ASK_CONVERSATION_EDGE_KEY: !Sub '\{\{resolve:secretsmanager:\$\{ConversationEdgeSecretArn\}/);
  assert.match(template, /ASK_OWNER_SESSION_FINGERPRINT_KEY: !Sub '\{\{resolve:secretsmanager:\$\{SessionFingerprintSecretArn\}/);
  // No secret value is hard-coded anywhere in the template.
  assert.doesNotMatch(template, /[A-Za-z0-9]{40,}={0,1}\n/);
});
