import { readVerifiedDisposableStackDeletion } from "./scoped-stack-evidence.mjs";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const clusterResourceId = /^cluster-[A-Z0-9]{1,128}$/;

function databaseTarget(scope, stackArn, executionAttemptId, resources) {
  const { accountId, region } = scope ?? {};

  if (region !== "us-east-2" || !/^\d{12}$/.test(accountId) || !uuid.test(executionAttemptId)) {
    throw new Error("The exact recorded Ohio Rail database identity is required");
  }

  const cluster = "rail-q-" + executionAttemptId;
  const instance = cluster + "-writer";
  const stackPrefix = `arn:aws:cloudformation:${region}:${accountId}:stack/${cluster}/`;

  if (typeof stackArn !== "string" || !stackArn.startsWith(stackPrefix) ||
      !uuid.test(stackArn.slice(stackPrefix.length)) ||
      !Array.isArray(resources)) {
    throw new Error("The Rail database is outside the reviewed stack");
  }

  const clusters = resources.filter(resource => resource?.ResourceType === "AWS::RDS::DBCluster");
  const instances = resources.filter(resource => resource?.ResourceType === "AWS::RDS::DBInstance");
  // A failed create can leave a cluster before CloudFormation records a
  // physical writer. RDS must still prove the exact writer ID absent later.
  if (clusters.length !== 1 || clusters[0].LogicalResourceId !== "TestDatabase" ||
      clusters[0].PhysicalResourceId !== cluster || instances.length > 1 ||
      (instances.length === 1 && (instances[0].LogicalResourceId !== "TestDatabaseInstance" ||
        instances[0].PhysicalResourceId !== instance))) {
    throw new Error("The original Rail database physical resources are unverified");
  }
  const clusterArn = `arn:aws:rds:${region}:${accountId}:cluster:${cluster}`;
  const instanceArn = `arn:aws:rds:${region}:${accountId}:db:${instance}`;
  return { cluster, clusterArn, instanceArn };
}

// Capture in the Work cleanup record before dispatching DeleteStack. Use the
// provider's immutable resource ID for post-delete backup queries.
export async function readRailDatabaseIdentity(scope, execution, resources, readRds) {
  const { stackArn, attemptId: executionAttemptId } = execution ?? {};
  const { cluster, clusterArn } = databaseTarget(scope, stackArn, executionAttemptId, resources);
  const response = await readRds("DescribeDBClusters", { DBClusterIdentifier: clusterArn });
  const row = response?.DBClusters?.[0];
  const captureReadId = response?.$metadata?.requestId;
  if (response?.DBClusters?.length !== 1 || response.Marker || row?.DBClusterArn !== clusterArn ||
      row.DBClusterIdentifier !== cluster || row.Engine !== "aurora-postgresql" ||
      !clusterResourceId.test(row.DbClusterResourceId) || typeof captureReadId !== "string" || !captureReadId) {
    throw new Error("The provider did not return the exact Rail cluster resource ID");
  }
  return { executionAttemptId, arn: clusterArn, resourceId: row.DbClusterResourceId, captureReadId };
}

function notFoundRequest(error, missingCodes) {
  const metadata = error?.$metadata;
  if (missingCodes.includes(error?.name) && metadata?.httpStatusCode === 404 &&
      typeof metadata.requestId === "string" && metadata.requestId) return metadata.requestId;
}

async function requireMissing(read, operation, input, missingCodes) {
  try {
    await read(operation, input);
  } catch (error) {
    // An authenticated RDS error with this exact code is absence evidence.
    // Access errors, authentication failures and timeouts leave cleanup open.
    const requestId = notFoundRequest(error, missingCodes);
    if (requestId) return requestId;
    throw error;
  }
  throw new Error(operation + " still returns a Rail database resource");
}

async function requireEmpty(read, operation, input, resultKey, missingCodes = []) {
  let result;
  try {
    result = await read(operation, input);
  } catch (error) {
    const requestId = notFoundRequest(error, missingCodes);
    if (requestId) return requestId;
    throw error;
  }
  const requestId = result?.$metadata?.requestId;
  if (!Array.isArray(result?.[resultKey]) || result[resultKey].length !== 0 ||
      result.Marker || typeof requestId !== "string" || !requestId) {
    throw new Error(operation + " returned retained resources or incomplete evidence");
  }
  return requestId;
}

// The control plane persists database identity from DescribeDBClusters before
// teardown. Readers use independent, account-bound CloudFormation and RDS clients.
// This proves database effects only; Work still verifies other provider effects
// and settlement before closing the financial reservation.
export async function readVerifiedRailDatabaseTeardown(approved, scope, dispatch, { readStack, readRds }) {
  const { database } = dispatch ?? {};
  const { clusterArn, instanceArn } = databaseTarget(scope, approved?.stackArn, database?.executionAttemptId, dispatch?.resources);
  if (database.arn !== clusterArn || !clusterResourceId.test(database.resourceId) ||
      typeof database.captureReadId !== "string" || !database.captureReadId) {
    throw new Error("The original Rail cluster resource ID is unverified");
  }
  const { resourceId } = database;
  const stack = await readVerifiedDisposableStackDeletion(approved, scope, dispatch, readStack);
  const [clusterReadId, instanceReadId, snapshotsReadId, backupsReadId] = await Promise.all([
    requireMissing(readRds, "DescribeDBClusters", { DBClusterIdentifier: clusterArn }, ["DBClusterNotFoundFault"]),
    requireMissing(readRds, "DescribeDBInstances", { DBInstanceIdentifier: instanceArn }, ["DBInstanceNotFound", "DBInstanceNotFoundFault"]),
    requireEmpty(readRds, "DescribeDBClusterSnapshots", { DbClusterResourceId: resourceId }, "DBClusterSnapshots"),
    requireEmpty(readRds, "DescribeDBClusterAutomatedBackups", { DbClusterResourceId: resourceId },
      "DBClusterAutomatedBackups", ["DBClusterAutomatedBackupNotFoundFault"]),
  ]);

  return {
    ...stack,
    databaseTeardown: { resourceId, clusterReadId, instanceReadId, snapshotsReadId, backupsReadId },
  };
}
