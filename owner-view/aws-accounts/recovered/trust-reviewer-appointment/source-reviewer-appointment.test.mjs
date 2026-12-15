import assert from "node:assert/strict";
import test from "node:test";
import { createSourceReviewerAppointment, createSourceReviewerAppointmentWorker } from "./source-reviewer-appointment.mjs";

const functionArn = "arn:aws:lambda:us-west-2:123456789012:function:trust-appointment:17";
const intent = {
  actor: "20000000-0000-4000-8000-000000000001",
  scope: { organization: "20000000-0000-4000-8000-000000000010", project: "demo", application: "files", environment: "preview" },
  action: "appoint", reviewer: "20000000-0000-4000-8000-000000000002", expectedVersion: 0
};
const encode = object => new TextEncoder().encode(JSON.stringify(object));
const response = (result, version = "17") => ({
  StatusCode: 200, ExecutedVersion: version, Payload: encode({ contract: "paige.cloud.trust-reviewer-appointment.v1", result })
});

test("uses one pinned worker version and only the scoped, verified Accounts intent", async () => {
  let call;
  const checked = createSourceReviewerAppointmentWorker(async query => {
    call = query;
    return { records: [[{ stringValue: '{"version":1}' }]] };
  });
  const access = createSourceReviewerAppointment({ functionArn, async invoke(invocation) {
    assert.equal(invocation.functionArn, functionArn);
    return { ...response(null), Payload: encode(await checked(invocation.event)) };
  } });
  assert.deepEqual(await access(intent), { version: 1 });
  assert.match(call.sql, /cloud_accounts\.change_source_reviewer_appointment\(/);
  assert.doesNotMatch(call.sql, /20000000|preview|appoint'/);
  assert.deepEqual(Object.fromEntries(call.parameters.map(p => [p.name, p.value.stringValue])), {
    actor: intent.actor, ...intent.scope, reviewer: intent.reviewer, action: "appoint", expected: "0"
  });
});

test("refuses unknown worker results and attempts no automatic retry", async () => {
  for (const reply of [response(null, "16"), response({ version: 2 }),
    response({ version: 1, secret: "unexpected" }), { ...response(null), FunctionError: "Unhandled" }]) {
    let count = 0;
    const access = createSourceReviewerAppointment({ functionArn, invoke: async () => { count++; return reply; } });
    await assert.rejects(access(intent), /unavailable|invalid/i);
    assert.equal(count, 1);
  }
  assert.throws(() => createSourceReviewerAppointment({ functionArn: functionArn.replace(/:17$/, ":live"), invoke() {} }),
    /immutable/);
  const access = createSourceReviewerAppointment({ functionArn, invoke: async () => response({ error: "reviewer_appointment_changed" }) });
  assert.deepEqual(await access(intent), { error: "reviewer_appointment_changed" });
});

test("rejects client provider fields and foreign envelope shapes before SQL", async () => {
  let calls = 0;
  const worker = createSourceReviewerAppointmentWorker(async () => { calls++; return { records: [[{ isNull: true }]] }; });
  const event = { contract: "paige.cloud.trust-reviewer-appointment.v1", intent };
  await assert.rejects(worker({ ...event, intent: { ...intent, providerPrincipal: "external" } }), /envelope/);
  await assert.rejects(worker({ ...event, intent: { ...intent, reviewer: intent.actor } }), /envelope/);
  await assert.rejects(worker({ ...event, contract: "other" }), /envelope/);
  assert.equal(calls, 0);
  assert.equal((await worker(event)).result, null);
  assert.equal(calls, 1);
});
