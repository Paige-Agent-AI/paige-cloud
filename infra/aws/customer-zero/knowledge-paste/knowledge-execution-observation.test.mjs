import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { readKnowledgeExecutionObservation } from "./knowledge-execution-observation.mjs";

const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const scope={organization:id(1),project:'cedar',application:'knowledge',environment:'production'};
const a={scope,operationId:id(2),workId:id(3),actorId:id(4),tenantId:id(5),documentId:id(6),
  workVersion:'9007199254740993',attempt:1,revision:2,sourceKind:'paste'};
const b={...a,operationId:id(7),workId:id(8),documentId:id(9),workVersion:'9007199254740995',attempt:2};
const row=(mark,content,receiptId)=>({status:'authorized',binding:structuredClone(mark),pending:{
  contract_version:1,tenant_id:mark.tenantId,document_id:mark.documentId,revision:mark.revision,
  title:'Saved extraction',record_state:'draft',review_available:true,extraction_work_id:mark.workId,
  source_binding:null,extraction_source_binding:null,extraction_outcome:'capability_succeeded',
  pending_review:{schema_version:1,extracted_content:content,reviewed_content:null,extraction_version:'utf8-v1',coverage:'complete'},
  work:{work_id:mark.workId,work_kind:'knowledge_extract',capability_key:'knowledge.extract',work_status:'succeeded',attempt_count:mark.attempt,max_attempts:3}},
  terminal_outcome:{verified_readback:true,document_id:mark.documentId,revision:mark.revision,work_id:mark.workId,
    phase:'awaiting_review',outcome:'capability_succeeded',receipt_id:receiptId,receipt_attempt:mark.attempt,
    result_sha256:createHash('sha256').update(content,'utf8').digest('hex')},
  receipt:{id:receiptId,tenant_id:mark.tenantId,actor_id:mark.actorId,source_kind:'capability_run',source_id:mark.workId,
    source_revision:0,capability_key:'knowledge_extract',outcome:'capability_succeeded',job_attempt_id:`${mark.workId}:${mark.attempt}`,
    detail:{document_id:mark.documentId,revision:mark.revision,phase:'awaiting_review',
      result_sha256:createHash('sha256').update(content,'utf8').digest('hex')}},
  raw_input:'never disclose',measured:999});

const markA = { ...a, workVersion: "3" };
const markB = { ...b, workVersion: "5" };
const source = "f".repeat(40);
const current = () => true;
const scopeKey = scope => [scope.organization, scope.project, scope.application, scope.environment].join("/");

function original(mark = markA, receiptId = id(10)) {
  const response = row(mark, "Project Cedar. Review due Friday.", receiptId);
  const common = {
    operationId: mark.operationId,
    workId: mark.workId,
    workVersion: Number(mark.workVersion),
    workAttempt: mark.attempt,
    scopeKey: scopeKey(mark.scope),
    sourceRevision: source,
    phase: "execution",
    source: "fixture-original-clock"
  };
  response.executionObservation = {
    terminalReceiptId: receiptId,
    sourceRevision: source,
    boundaries: [
      { ...common, boundary: "start", receiptId: id(20), observedAt: "2026-12-15T16:00:00.000Z" },
      { ...common, boundary: "end", receiptId: id(21), observedAt: "2026-12-15T16:00:00.250Z" }
    ]
  };
  return response;
}

test("A/B/reopen A preserves immutable attribution and makes one protected retained read each time", async () => {
  const calls = [];
  async function jointRead(mark) {
    calls.push([mark.workId, mark.workVersion, mark.attempt]);
    assert.ok(Object.isFrozen(mark));
    assert.ok(Object.isFrozen(mark.scope));
    return original(mark, mark.workId === markA.workId ? id(10) : id(11));
  }
  const first = await readKnowledgeExecutionObservation(markA, source, jointRead, current);
  const other = await readKnowledgeExecutionObservation(markB, source, jointRead, current);
  const reopened = await readKnowledgeExecutionObservation(markA, source, jointRead, current);
  assert.deepEqual(first, reopened);
  assert.notEqual(first.receipt.receiptId, other.receipt.receiptId);
  assert.equal(first.elapsedExecution.state, "observed");
  assert.equal(first.elapsedExecution.milliseconds, 250);
  assert.deepEqual(first.consumption, { state: "unverified" });
  assert.equal(Object.hasOwn(first, "result"), false);
  assert.deepEqual(calls, [[markA.workId, "3", 1], [markB.workId, "5", 2], [markA.workId, "3", 1]]);
});

test("a verified terminal receipt alone supplies neither duration nor usage", async () => {
  const response = original();
  delete response.executionObservation;
  const view = await readKnowledgeExecutionObservation(markA, source, async () => response, current);
  assert.equal(view.receipt.state, "verified");
  assert.deepEqual(view.elapsedExecution, { state: "unverified" });
  assert.deepEqual(view.consumption, { state: "unverified" });
});

test("a blank original source revision preserves the verified receipt and withholds timing", async () => {
  for (const blank of ["", " \t "]) {
    const response = original();
    response.executionObservation.sourceRevision = blank;
    for (const boundary of response.executionObservation.boundaries) boundary.sourceRevision = blank;
    const view = await readKnowledgeExecutionObservation(markA, blank, async () => response, current);
    assert.deepEqual(view.receipt, { state: "verified", receiptId: id(10) });
    assert.deepEqual(view.elapsedExecution, { state: "unverified" });
    assert.deepEqual(view.consumption, { state: "unverified" });
  }
});

test("never attribute observations across terminal receipt, work, attempt, scope or source revision", async () => {
  for (const change of [
    proof => { proof.terminalReceiptId = id(11); },
    proof => { proof.sourceRevision = "e".repeat(40); },
    proof => { proof.boundaries[0].workId = markB.workId; },
    proof => { proof.boundaries[0].operationId = markB.operationId; },
    proof => { proof.boundaries[1].workAttempt = markB.attempt; },
    proof => { proof.boundaries[1].scopeKey = scopeKey({ ...markA.scope, environment: "development" }); },
    proof => { proof.boundaries[0].workVersion++; }
  ]) {
    const response = original();
    change(response.executionObservation);
    const view = await readKnowledgeExecutionObservation(markA, source, async () => response, current);
    assert.deepEqual(view.elapsedExecution, { state: "unverified" });
  }
});

test("native bigint marks beyond safe JS precision keep the receipt but withhold elapsed timing", async () => {
  const view = await readKnowledgeExecutionObservation(a, source, async () => original(a), current);
  assert.equal(view.receipt.state, "verified");
  assert.deepEqual(view.elapsedExecution, { state: "unverified" });
});

test("ambiguous receipt clocks and current authorization changes withhold the observation", async () => {
  const mismatchedClock = original();
  mismatchedClock.executionObservation.boundaries[1].source = "different-fixture-clock";
  const view = await readKnowledgeExecutionObservation(markA, source, async () => mismatchedClock, current);
  assert.deepEqual(view.elapsedExecution, { state: "unverified" });

  let active = true;
  const unavailable = await readKnowledgeExecutionObservation(markA, source, async () => {
    active = false;
    return original();
  }, () => active);
  assert.deepEqual(unavailable, { status: "unavailable" });
});

test("the public observation is withheld when the local context ends after the history reader resolves", async () => {
  let checks = 0;
  const view = await readKnowledgeExecutionObservation(markA, source, async () => original(), () => ++checks < 3);
  assert.equal(checks, 3);
  assert.deepEqual(view, { status: "unavailable" });
});
