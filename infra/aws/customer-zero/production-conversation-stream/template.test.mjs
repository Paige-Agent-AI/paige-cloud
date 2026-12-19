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
  // The URL is pinned to a streaming ALIAS resolved from the checksum-published version.
  assert.match(template, /Type: AWS::Lambda::Alias/);
  // AWS::Lambda::Alias FunctionVersion must be the numeric version (GetAtt .Version),
  // never the Version Ref (which resolves to the ARN).
  assert.match(template, /FunctionVersion: !GetAtt EventsFunctionVersion\.Version/);
  assert.doesNotMatch(template, /FunctionVersion: !Ref EventsFunctionVersion/);
  // The URL Qualifier is the alias NAME, and TargetFunctionArn is the UNQUALIFIED
  // function ARN (not the alias ARN); the URL depends on the alias existing.
  const urlBlock = template.split("EventsFunctionUrl:")[1].split(/Events\w+Permission:/)[0];
  assert.match(urlBlock, /DependsOn: EventsAlias/);
  assert.match(urlBlock, /Qualifier: streaming/);
  assert.match(urlBlock, /TargetFunctionArn: !GetAtt EventsFunction\.Arn/);
  assert.doesNotMatch(urlBlock, /Qualifier: !Ref EventsAlias/);
  assert.doesNotMatch(urlBlock, /TargetFunctionArn: !GetAtt EventsAlias\.Arn/);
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
    assert.match(block, /FunctionName: !Ref EventsAlias/);
  }
  assert.match(urlPermission, /Action: lambda:InvokeFunctionUrl/);
  assert.match(urlPermission, /FunctionUrlAuthType: AWS_IAM/);
  assert.match(fnPermission, /Action: lambda:InvokeFunction\b/);
  // Outputs: hostname strips scheme and trailing slash; alias output resolves the ARN
  // via Ref (AWS::Lambda::Alias Ref is the alias ARN, and there is no .Arn GetAtt).
  assert.match(template, /Value: !Select \[0, !Split \['\/', !Select \[1, !Split \['\/\/', !GetAtt EventsFunctionUrl.FunctionUrl\]\]\]\]/);
  const aliasOutput = template.split("EventsAliasArn:")[1].split(/\n  Events/)[0];
  assert.match(aliasOutput, /Value: !Ref EventsAlias/);
  assert.doesNotMatch(aliasOutput, /!GetAtt EventsAlias\.Arn/);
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

test("staging identity overrides are optional and preserve production defaults when blank", () => {
  // Blank defaults + runtime `env || production` semantics mean an unset override is byte-identical
  // to today's production identity; the code never hardcodes the override values here.
  for (const [name, pattern] of [
    ["AskOwnerPoolId", /Default: ''[\s\S]*?\|us-east-2_\[A-Za-z0-9\]\+/],
    ["AskOwnerClientId", /Default: ''/],
    ["AskConversationOrigin", /Default: ''[\s\S]*?\|https:\/\/\[a-z0-9-\]/],
  ]) {
    const block = template.split(`  ${name}:`)[1].split(/\n  \w:/)[0];
    assert.match(block, new RegExp(pattern.source), `${name} must default blank`);
  }
  const envBlock = template.split("Environment:")[1].split("EventsFunctionVersion:")[0];
  assert.match(envBlock, /ASK_OWNER_POOL_ID: !Ref AskOwnerPoolId/);
  assert.match(envBlock, /ASK_OWNER_CLIENT_ID: !Ref AskOwnerClientId/);
  assert.match(envBlock, /ASK_CONVERSATION_ORIGIN: !Ref AskConversationOrigin/);
});

test("identity is verified at the function and the edge secret is injected, never inlined", () => {
  // The function performs its own Ask owner verification (no authorizer context on a URL).
  assert.match(template, /ASK_OWNER_EMAIL: !Ref AskOwnerEmail/);
  assert.match(template, /ASK_CONVERSATION_EDGE_KEY: !Sub '\{\{resolve:secretsmanager:\$\{ConversationEdgeSecretArn\}/);
  assert.match(template, /ASK_OWNER_SESSION_FINGERPRINT_KEY: !Sub '\{\{resolve:secretsmanager:\$\{SessionFingerprintSecretArn\}/);
  // No secret value is hard-coded anywhere in the template.
  assert.doesNotMatch(template, /[A-Za-z0-9]{40,}={0,1}\n/);
});
