const uuid = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
const name = "[A-Za-z][A-Za-z0-9-]{0,127}";
const stackPattern = new RegExp("^arn:aws:cloudformation:([a-z0-9-]+):(\\d{12}):stack/" + name + "/" + uuid + "$");
const changeSetPattern = new RegExp("^arn:aws:cloudformation:([a-z0-9-]+):(\\d{12}):changeSet/(" + name + ")/" + uuid + "$");
const rolePattern = /^arn:aws:iam::(\d{12}):role\/(?:[A-Za-z0-9+=,.@_-]+\/)*[A-Za-z0-9+=,.@_-]+$/;
const attemptPattern = new RegExp("^" + uuid + "$");
const utcInstant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const policy = Statement => ({ Version: "2012-10-17", Statement });

// Call from trusted dispatch using the already verified original Work approval.
function checkedStack(approved, accountId, region) {
  const stackArn = approved?.stackArn;
  const roleArn = approved?.executionRoleArn;
  const stack = typeof stackArn === "string" && stackPattern.exec(stackArn);
  const role = typeof roleArn === "string" && rolePattern.exec(roleArn);
  if (!stack || !role || stack[1] !== region || stack[2] !== accountId || role[1] !== accountId) {
    throw new Error("The stack and role must match the registered AWS scope");
  }
  if (typeof approved.attemptId !== "string" || !attemptPattern.test(approved.attemptId)) {
    throw new Error("An original Work attempt ID is required");
  }
  return stackArn;
}

function checkedDeadline(value, now) {
  if (typeof value !== "string" || !utcInstant.test(value) || !Number.isFinite(now)) {
    throw new Error("A current UTC operation deadline is required");
  }
  const instant = new Date(value);
  const normalized = value.length === 20 ? value.replace(/Z$/, ".000Z") : value;
  if (!(instant.getTime() > now) || instant.toISOString() !== normalized) {
    throw new Error("A current UTC operation deadline is required");
  }
  return { "aws:CurrentTime": normalized };
}

// The dispatcher must read back the exact change-set ARN and StackId, the stack
// service role, rollback behavior, and any nested or sibling effects before execution.
export function planScopedStackExecution(approved, { accountId, region, now = Date.now() } = {}) {
  if (approved?.operation !== "execute_change_set") throw new Error("A change-set execution approval is required");
  const stackArn = checkedStack(approved, accountId, region);
  const { changeSetArn, attemptId, executeBefore } = approved;
  const changeSet = typeof changeSetArn === "string" && changeSetPattern.exec(changeSetArn);
  if (!changeSet || changeSet[1] !== region || changeSet[2] !== accountId) {
    throw new Error("The change set must match the registered AWS scope");
  }
  return {
    request: { StackName: stackArn, ChangeSetName: changeSetArn, ClientRequestToken: "execute-" + attemptId },
    sessionPolicy: policy([{
      Effect: "Allow",
      Action: "cloudformation:ExecuteChangeSet",
      Resource: stackArn,
      Condition: {
        StringEquals: { "aws:RequestedRegion": region, "cloudformation:ChangeSetName": changeSet[3] },
        DateLessThan: checkedDeadline(executeBefore, now)
      }
    }])
  };
}

// A cleanup attempt has separate Work authority and may be issued while that
// authority is current, regardless of the original execution deadline.
export function planScopedStackCleanup(approved, { accountId, region, now = Date.now() } = {}) {
  if (approved?.operation !== "delete_disposable_stack") throw new Error("A disposable stack cleanup approval is required");
  const stackArn = checkedStack(approved, accountId, region);
  const { executionRoleArn, attemptId, cleanupBefore } = approved;
  const DateLessThan = checkedDeadline(cleanupBefore, now);
  return {
    request: { StackName: stackArn, RoleARN: executionRoleArn, ClientRequestToken: "cleanup-" + attemptId },
    sessionPolicy: policy([
      {
        Effect: "Allow",
        Action: "cloudformation:DeleteStack",
        Resource: stackArn,
        Condition: { StringEquals: { "aws:RequestedRegion": region, "cloudformation:RoleArn": executionRoleArn }, DateLessThan }
      },
      {
        Effect: "Allow",
        Action: ["cloudformation:DescribeStacks", "cloudformation:ListStackResources", "cloudformation:DescribeStackEvents"],
        Resource: stackArn,
        Condition: { StringEquals: { "aws:RequestedRegion": region } }
      },
      {
        Effect: "Allow",
        Action: "iam:PassRole",
        Resource: executionRoleArn,
        Condition: { StringEquals: { "iam:PassedToService": "cloudformation.amazonaws.com" }, DateLessThan }
      }
    ])
  };
}
