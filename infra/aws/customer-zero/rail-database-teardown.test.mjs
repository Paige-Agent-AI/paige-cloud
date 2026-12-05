import assert from "node:assert/strict";
import test from "node:test";
import { readRailDatabaseIdentity, readVerifiedRailDatabaseTeardown } from "./rail-database-teardown.mjs";

const scope = { accountId: "123456789012", region: "us-east-2", now: Date.parse("2026-12-04T13:00:00Z") };
const executionAttemptId = "4311fb73-aaa9-4dbd-a701-221d693f134d";
const cleanupAttemptId = "0b34fb73-aaa9-4dbd-a701-221d693f134d";
const cluster = "rail-q-" + executionAttemptId;
const stackArn = `arn:aws:cloudformation:${scope.region}:${scope.accountId}:stack/${cluster}/1f9106ca-0189-493a-8f85-4cfc210ef028`;
const clusterArn = `arn:aws:rds:${scope.region}:${scope.accountId}:cluster:${cluster}`;
const instanceArn = `arn:aws:rds:${scope.region}:${scope.accountId}:db:${cluster}-writer`;
const resourceId = "cluster-EXAMPLEAB12";
const resources = [
  { LogicalResourceId: "TestDatabase", ResourceType: "AWS::RDS::DBCluster", PhysicalResourceId: cluster },
  { LogicalResourceId: "TestDatabaseInstance", ResourceType: "AWS::RDS::DBInstance", PhysicalResourceId: cluster + "-writer" },
];
const approved = {
  operation: "delete_disposable_stack", stackArn, attemptId: cleanupAttemptId,
  executionRoleArn: `arn:aws:iam::${scope.accountId}:role/paige-cloud/qualification/${cluster}-stack`,
  cleanupBefore: "2026-12-04T12:55:00Z",
};
const database = { executionAttemptId, arn: clusterArn, resourceId, captureReadId: "before-delete" };
const dispatch = {
  startedAt: Date.parse("2026-12-04T12:51:00Z"), resources, database,
  request: { StackName: stackArn, RoleARN: approved.executionRoleArn, ClientRequestToken: "cleanup-" + cleanupAttemptId },
};
const stackReads = {
  DescribeStacks: {
    Stacks: [{ StackId: stackArn, StackStatus: "DELETE_COMPLETE", DeletionTime: Date.parse("2026-12-04T12:52:00Z") }],
  },
  DescribeStackEvents: {
    StackEvents: [{
      StackId: stackArn, PhysicalResourceId: stackArn, ResourceType: "AWS::CloudFormation::Stack",
      ResourceStatus: "DELETE_COMPLETE", Timestamp: Date.parse("2026-12-04T12:53:00Z"), EventId: "exact-deletion",
      ClientRequestToken: dispatch.request.ClientRequestToken,
    }],
  },
  ListStackResources: {
    StackResourceSummaries: resources.map(resource => ({ ...resource, ResourceStatus: "DELETE_COMPLETE" })),
  },
};
async function readStack(operation, params) {
  assert.deepEqual(params, { StackName: stackArn });
  return stackReads[operation];
}
function providerError(name, requestId, httpStatusCode = 404) {
  return Object.assign(new Error(name), { name, $metadata: { requestId, httpStatusCode } });
}
async function readRds(operation, params) {
  switch (operation) {
    case "DescribeDBClusters":
      assert.deepEqual(params, { DBClusterIdentifier: clusterArn });
      throw providerError("DBClusterNotFoundFault", "cluster");
    case "DescribeDBInstances":
      assert.deepEqual(params, { DBInstanceIdentifier: instanceArn });
      throw providerError("DBInstanceNotFound", "instance");
    case "DescribeDBClusterSnapshots":
      assert.deepEqual(params, { DbClusterResourceId: resourceId });
      return { DBClusterSnapshots: [], $metadata: { requestId: "snapshots" } };
    case "DescribeDBClusterAutomatedBackups":
      assert.deepEqual(params, { DbClusterResourceId: resourceId });
      throw providerError("DBClusterAutomatedBackupNotFoundFault", "backups");
    default:
      assert.fail("Unexpected RDS call");
  }
}

test("captures the provider-owned cluster resource ID before cleanup", async () => {
  const row = { DBClusterIdentifier: cluster, DBClusterArn: clusterArn, Engine: "aurora-postgresql", DbClusterResourceId: resourceId };
  const execution = { stackArn, attemptId: executionAttemptId };
  assert.deepEqual(await readRailDatabaseIdentity(scope, execution, resources, async (operation, params) => {
    assert.equal(operation, "DescribeDBClusters");
    assert.deepEqual(params, { DBClusterIdentifier: clusterArn });
    return { DBClusters: [row], $metadata: { requestId: database.captureReadId } };
  }), database);
  await assert.rejects(readRailDatabaseIdentity(scope, execution, resources, async () => ({
    DBClusters: [{ ...row, DBClusterArn: clusterArn + "-replacement" }], $metadata: { requestId: "capture" },
  })), /exact Rail cluster/);
});

test("combines the original Work cleanup event and complete direct RDS absence proof", async () => {
  const result = await readVerifiedRailDatabaseTeardown(approved, scope, dispatch, { readStack, readRds });
  assert.equal(result.providerEventId, "exact-deletion");
  assert.deepEqual(result.databaseTeardown, {
    resourceId, clusterReadId: "cluster", instanceReadId: "instance", snapshotsReadId: "snapshots", backupsReadId: "backups",
  });
});

test("preserves the cluster identity when the writer never appeared in the stack manifest", async () => {
  const clusterOnly = [resources[0]];
  const captured = await readRailDatabaseIdentity(scope, { stackArn, attemptId: executionAttemptId },
    clusterOnly, async () => ({
      DBClusters: [{ DBClusterArn: clusterArn, DBClusterIdentifier: cluster, Engine: "aurora-postgresql", DbClusterResourceId: resourceId }],
      $metadata: { requestId: database.captureReadId },
    }));
  assert.deepEqual(captured, database);
  const partialRead = async (operation, params) => {
    if (operation === "ListStackResources") {
      assert.deepEqual(params, { StackName: stackArn });
      return { StackResourceSummaries: [{ ...resources[0], ResourceStatus: "DELETE_COMPLETE" }] };
    }
    return readStack(operation, params);
  };
  const partial = { ...dispatch, resources: clusterOnly, database: captured };
  const result = await readVerifiedRailDatabaseTeardown(approved, scope, partial, { readStack: partialRead, readRds });
  assert.equal(result.deletedResourceCount, 1);
  assert.equal(result.databaseTeardown.instanceReadId, "instance");
  await assert.rejects(readVerifiedRailDatabaseTeardown(approved, scope, partial, {
    readStack: partialRead,
    readRds: async (operation, params) => operation === "DescribeDBInstances"
      ? { DBInstances: [{ DBInstanceArn: instanceArn }] }
      : readRds(operation, params),
  }), /still returns/);
});

test("denies wrong physical resources, wrong region and incomplete stack deletion before native readback", async () => {
  const noRead = async () => assert.fail("Unexpected provider read");
  await assert.rejects(readVerifiedRailDatabaseTeardown(approved, { ...scope, region: "us-east-1" }, dispatch,
    { readStack: noRead, readRds: noRead }), /Ohio/);
  await assert.rejects(readVerifiedRailDatabaseTeardown(approved, scope,
    { ...dispatch, resources: [resources[0], { ...resources[1], PhysicalResourceId: "other-writer" }] },
    { readStack: noRead, readRds: noRead }), /physical resources/);
  await assert.rejects(readVerifiedRailDatabaseTeardown(approved, scope, dispatch, {
    readStack: async () => ({ Stacks: [{ StackId: stackArn, StackStatus: "DELETE_IN_PROGRESS" }] }), readRds: noRead,
  }), /deletion is unverified/);
});

test("keeps the proof incomplete on retained backups, snapshots or unauthenticated absence", async () => {
  const metadata = { requestId: "provider-request" };
  const cases = [
    ["DescribeDBClusterSnapshots", () => ({ DBClusterSnapshots: [], Marker: "next", $metadata: metadata }), /incomplete evidence/],
    ["DescribeDBClusterSnapshots", () => ({ DBClusterSnapshots: [{ SnapshotType: "manual" }], $metadata: metadata }), /retained resources/],
    ["DescribeDBClusterAutomatedBackups", () => ({ DBClusterAutomatedBackups: [{ Status: "retained" }], $metadata: metadata }), /retained resources/],
    ["DescribeDBClusters", () => ({ DBClusters: [{ DBClusterArn: clusterArn }] }), /still returns/],
    ["DescribeDBInstances", () => { throw providerError("AccessDenied", "not-authorized", 403); }, /AccessDenied/],
    ["DescribeDBInstances", () => { throw providerError("DBInstanceNotFound", "", 404); }, /DBInstanceNotFound/],
  ];
  for (const [target, override, expected] of cases) {
    await assert.rejects(readVerifiedRailDatabaseTeardown(approved, scope, dispatch, {
      readStack, readRds: async (operation, params) => operation === target ? override() : readRds(operation, params),
    }), expected);
  }
});
