import { DescribeExecutionCommand, SFNClient, StartExecutionCommand } from "@aws-sdk/client-sfn";

const contract = "paige.cloud.production-website-work.v1";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const versionArn = /^arn:aws:lambda:us-east-2:([0-9]{12}):function:[A-Za-z0-9_-]{1,64}:([1-9][0-9]{0,9})$/;
const workflowArn = /^arn:aws:states:us-east-2:([0-9]{12}):stateMachine:([A-Za-z0-9_-]{1,65}):[1-9][0-9]{0,9}$/;
const scopeKeys = ["organization", "project", "application", "environment"];
const findWork = `SELECT CAST(private.read_github_production_website_job_v1(
  CAST(:tenant AS uuid),:project,:application,CAST(:operation AS uuid),CAST(:work AS uuid)) AS text)`;
const findObservedWork = `SELECT CAST(private.read_github_production_website_observer_job_v1(
  CAST(:tenant AS uuid),:project,:application,CAST(:operation AS uuid),CAST(:work AS uuid)) AS text)`;

function matches(pattern, value) {
  return typeof value === "string" && pattern.exec(value)?.[0] === value;
}

function sameScope(left, right) {
  return Boolean(left && right && scopeKeys.every(key => left[key] === right[key]));
}

function workPointer(input) {
  const { scope, workId, operationId } = input ?? {};
  if (Object.keys(input ?? {}).length !== 3 || !scope || Object.keys(scope).length !== scopeKeys.length ||
      !matches(uuid, scope.organization) || !matches(slug, scope.project) || !matches(slug, scope.application) ||
      scope.environment !== "production" || !matches(uuid, workId) || !matches(uuid, operationId)) return null;
  const { organization, project, application, environment } = scope;
  return Object.freeze({ scope: Object.freeze({ organization, project, application, environment }), operationId, workId });
}

// GitHub redelivery and Mission Control retry reopen the same Standard
// execution. The workflow waits between independent HTTPS observations.
export function createProductionWebsiteWorkWake({ stateMachineArn, accountId,
  client = new SFNClient({ region: "us-east-2", maxAttempts: 1 }) }) {
  const version = typeof stateMachineArn === "string" && workflowArn.exec(stateMachineArn);
  if (!version || version[0] !== stateMachineArn || version[1] !== accountId || typeof client?.send !== "function") {
    throw new TypeError("Exact same-account website workflow version required");
  }
  return async function wake(input) {
    const pointer = workPointer(input);
    if (!pointer) return false;
    const operation = `work-${pointer.workId}`;
    const envelope = JSON.stringify({ contract, pointer });
    const executionArn = `arn:aws:states:us-east-2:${accountId}:execution:${version[2]}:${operation}`;
    try {
      const reply = await client.send(new StartExecutionCommand({ stateMachineArn, name: operation, input: envelope }),
        { abortSignal: AbortSignal.timeout(2_000) });
      if (reply?.executionArn !== executionArn) return false;
    } catch {
      // The create request may have reached AWS. Read the exact execution
      // instead of asking it to create another execution.
    }
    // An idempotent success can name an execution started on an older version.
    const retained = await client.send(new DescribeExecutionCommand({ executionArn }),
      { abortSignal: AbortSignal.timeout(2_000) }).catch(() => null);
    return retained?.executionArn === executionArn && retained.stateMachineVersionArn === stateMachineArn &&
      retained.input === envelope && ["RUNNING", "SUCCEEDED"].includes(retained.status);
  };
}

// The runner and observer are mounted under different immutable functions.
// The observer only reconciles an already claimed release. It cannot execute.
export function createProductionWebsiteWorkHandler({ functionArn, mode, queryWork, openCarrier }) {
  if (!matches(versionArn, functionArn) || !["execute", "observe"].includes(mode) ||
      [queryWork, openCarrier].some(port => typeof port !== "function")) throw new TypeError("Protected website job configuration required");
  const version = versionArn.exec(functionArn)[2];
  return async function handle(event, context) {
    const pointer = workPointer(event?.pointer);
    if (event?.contract !== contract || Object.keys(event).length !== 2 || !pointer ||
        context?.invokedFunctionArn !== functionArn || context.functionVersion !== version) {
      throw new Error("Invalid protected website job");
    }
    const remaining = context.getRemainingTimeInMillis();
    if (!Number.isSafeInteger(remaining) || remaining < 1000) throw new Error("Website job unavailable");
    const signal = AbortSignal.timeout(Math.min(remaining - 500, 55_000));
    const { scope, operationId: operation, workId: work } = pointer;
    const { organization: tenant, project, application } = scope;
    try {
      const state = await queryWork(mode === "observe" ? findObservedWork : findWork,
        { tenant, project, application, operation, work }, signal);
      if (!state) return { status: "ineligible" };
      if (state.operationId !== operation || state.workId !== work || !sameScope(state.scope, scope) ||
          !sameScope(state.target?.scope, scope) || !Number.isSafeInteger(state.attempt) || state.attempt < 1 ||
          !["publish", "rollback"].includes(state.action) || signal.aborted) throw new Error("Website Work binding changed");
      if (["settled", "closed"].includes(state.state)) return { status: state.state };
      if (mode === "execute" && state.state === "observing") return { status: "observing" };
      if (mode === "observe" && state.state === "ready") return { status: "not_claimed" };
      if (state.state !== (mode === "execute" ? "ready" : "observing")) throw new Error("Website Work state unavailable");

      const carrier = await openCarrier(structuredClone(state.target), signal, Object.freeze({ ...pointer, attempt: state.attempt }));
      const entry = Object.freeze({ workId: work, attempt: state.attempt });
      if (mode === "observe") {
        const result = await carrier.observe(entry, signal);
        return { status: result?.status === "live" ? "settled" : "observing" };
      }
      const result = await carrier[state.action](entry, signal);
      if (result?.status === "accepted") return { status: "observing" };
      // The next pass consults the journal before either retrying an incomplete
      // change-set preparation or observing an already claimed provider send.
      if (result?.status === "reconcile") return { status: "retry" };
      if (["waiting_for_checks", "checks_failed", "awaiting_promotion", "promotion_paused", "stale", "unavailable"].includes(result?.status)) {
        return { status: result.status };
      }
      throw new Error("Unexpected website Work receipt");
    } catch {
      throw new Error("Protected website job outcome unconfirmed");
    }
  };
}
