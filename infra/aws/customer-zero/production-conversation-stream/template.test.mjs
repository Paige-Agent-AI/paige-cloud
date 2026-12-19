import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const template = readFileSync(new URL("template.yaml", import.meta.url), "utf8").replaceAll("\r\n", "\n");

test("the events function URL streams and is reachable only through the named distribution", () => {
  // A function URL is required: an API Gateway HTTP API proxy buffers SSE.
  assert.match(template, /Type: AWS::Lambda::Url/);
  assert.match(template, /InvokeMode: RESPONSE_STREAM/);
  assert.match(template, /AuthType: NONE/);
  // Anonymous function URL is fenced to exactly one CloudFront distribution.
  assert.match(template, /Action: lambda:InvokeFunctionUrl/);
  assert.match(template, /FunctionUrlAuthType: NONE/);
  assert.match(template, /Principal: cloudfront\.amazonaws\.com/);
  assert.match(template, /SourceArn: !Ref DistributionArn/);
  assert.match(template, /TargetFunctionArn: !Ref EventsFunctionVersion/);
});

test("the streaming function is pinned, bounded and holds only durable-read authority", () => {
  // Immutable, checksum-pinned published version, not $LATEST.
  assert.match(template, /Qualifier: !Ref EventsFunctionVersion/);
  assert.match(template, /CodeSha256: !Ref ArtifactChecksum/);
  assert.match(template, /S3ObjectVersion: !Ref ArtifactVersion/);
  // Bounded runtime and stream window.
  assert.match(template, /Timeout: 60/);
  assert.match(template, /MaxValue: 55000/);
  // Only the definer-backed read path: no inference, dispatch, storage write, or secrets sprawl.
  const actions = [...template.matchAll(/Action: \[?([A-Za-z:,.-]+)\]?/g)].map(m => m[1]);
  const allow = actions.join(",");
  assert.match(allow, /rds-data:ExecuteStatement/);
  assert.match(allow, /logs:CreateLogStream/);
  assert.doesNotMatch(template, /lambda:InvokeFunction\b/);
  assert.doesNotMatch(template, /s3:PutObject|s3:DeleteObject/);
  assert.doesNotMatch(template, /rds-data:BatchExecute|dms:|iam:/);
  assert.doesNotMatch(template, /Action: \*/);
  // The only secret read is the provisioned runtime login.
  assert.match(template, /Resource: !Ref RuntimeSecretArn/);
  assert.doesNotMatch(template, /Resource: !Sub 'arn:aws:secretsmanager/);
});

test("identity is verified at the function and the edge secret is injected, never inlined", () => {
  // The function performs its own Ask owner verification (no authorizer context on a URL).
  assert.match(template, /ASK_OWNER_EMAIL: !Ref AskOwnerEmail/);
  assert.match(template, /ASK_CONVERSATION_EDGE_KEY: !Sub '\{\{resolve:secretsmanager:\$\{ConversationEdgeSecretArn\}/);
  assert.match(template, /ASK_OWNER_SESSION_FINGERPRINT_KEY: !Sub '\{\{resolve:secretsmanager:\$\{SessionFingerprintSecretArn\}/);
  // No secret value is hard-coded anywhere in the template.
  assert.doesNotMatch(template, /[A-Za-z0-9]{40,}={0,1}\n/);
});
