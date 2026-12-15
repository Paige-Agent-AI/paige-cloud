import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { readSavedPasteResult } from './knowledge-paste-history.mjs';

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
const one=()=>row(a,'Cedar Caf\u00e9',id(10));
const two=()=>row(b,'Maple',id(11));
const current=()=>true;
const read=(r,mark=a)=>readSavedPasteResult(mark,async()=>r,current);
const closed={status:'unavailable'};

test('same-attempt receipt binds the retained original UTF-8 bytes',async()=>{
  const legacy=one();
  delete legacy.receipt.detail.result_sha256;
  assert.deepEqual((await read(legacy)).receipt,{state:'unverified'});
  const drift=one();
  drift.pending.pending_review.extracted_content='Cedar Cafe';
  assert.deepEqual(await read(drift),closed);
  const otherDigest=one();
  otherDigest.receipt.detail.result_sha256=two().receipt.detail.result_sha256;
  assert.deepEqual(await read(otherDigest),closed);
});

function removeTerminalLink(r) {
  for(const k of ['receipt_id','receipt_attempt','result_sha256'])delete r.terminal_outcome[k];
}

test('a matching original Rail row cannot establish a terminal Work receipt alone',async()=>{
  for(const alter of [r=>delete r.terminal_outcome,r=>r.terminal_outcome=null,removeTerminalLink]){
    const r=one();alter(r);const got=await read(r);
    assert.equal(got.result.content,'Cedar Caf\u00e9');
    assert.deepEqual(got.receipt,{state:'unverified'});
    assert.deepEqual(got.consumption,{state:'unverified'});
  }
});

test('contradictory or partial original terminal linkage withholds the projection',async()=>{
  for(const alter of [r=>r.terminal_outcome.work_id=b.workId,r=>r.terminal_outcome.document_id=b.documentId,
    r=>r.terminal_outcome.revision=3,r=>r.terminal_outcome.verified_readback=false,
    r=>r.terminal_outcome.phase='published',r=>r.terminal_outcome.outcome='capability_completed_unrecorded',
    r=>r.terminal_outcome.receipt_id=id(99),r=>r.receipt.id=id(99),r=>r.terminal_outcome.receipt_attempt=2,
    r=>r.terminal_outcome.result_sha256=two().receipt.detail.result_sha256,
    r=>delete r.terminal_outcome.receipt_attempt,r=>r.terminal_outcome.result_sha256=null,
    r=>r.terminal_outcome.receipt_id=null,r=>r.terminal_outcome=[]]){
    const r=one();alter(r);assert.deepEqual(await read(r),closed);
  }
});

test('terminal links do not upgrade an unrecorded completion or missing Rail evidence',async()=>{
  const conflict=one();conflict.pending.extraction_outcome='capability_completed_unrecorded';
  conflict.terminal_outcome.outcome='capability_completed_unrecorded';
  assert.deepEqual(await read(conflict),closed);
  const absent=one();absent.receipt=null;
  const got=await read(absent);assert.equal(got.result.content,'Cedar Caf\u00e9');
  assert.deepEqual(got.receipt,{state:'unverified'});assert.deepEqual(got.consumption,{state:'unverified'});
});

test('A/B/reopen A: exact original marked identities, returning session, only retained reads',async()=>{
  const records=new Map([[a.workId,one()],[b.workId,two()]]);
  const calls=[];
  const earlier=()=>async mark=>{calls.push(mark);return structuredClone(records.get(mark.workId));};
  const first=await readSavedPasteResult(a,earlier(),current);
  const second=await readSavedPasteResult(b,earlier(),current);
  const reopened=await readSavedPasteResult(a,earlier(),current);
  assert.equal(first.result.content,'Cedar Caf\u00e9');
  assert.equal(second.result.content,'Maple');
  assert.equal(second.attempt,2);
  assert.deepEqual(first,reopened);
  assert.deepEqual(first.receipt,{state:'verified',receiptId:id(10)});
  assert.deepEqual(second.receipt,{state:'verified',receiptId:id(11)});
  assert.deepEqual(calls.map(x=>x.workId),[a.workId,b.workId,a.workId]);
  assert.equal(calls[0].workVersion,'9007199254740993');
  assert.equal(records.size,2);
  assert.deepEqual(first.consumption,{state:'unverified'});
  assert.equal(JSON.stringify(first).includes('never disclose'),false);
});

test('missing joint authority, ended local context and native refusal fail closed',async()=>{
  let calls=0;
  const joint=async()=>{calls++;return one();};
  assert.deepEqual(await readSavedPasteResult(a,null,current),closed);
  assert.deepEqual(await readSavedPasteResult(a,joint,()=>false),closed);
  assert.equal(calls,0);
  assert.deepEqual(await read({status:'denied',pending:one().pending}),closed);
  assert.deepEqual(await readSavedPasteResult(a,async()=>{throw new Error('private native error');},current),closed);
  let active=true;
  assert.deepEqual(await readSavedPasteResult(a,async()=>{active=false;return one();},()=>active),closed);
});

test('refuse mismatched operation, mark, attempt, scope, tenant, actor, result and version',async()=>{
  for(const change of [
    r=>r.binding.operationId=b.operationId,r=>r.binding.workId=b.workId,r=>r.binding.attempt=2,
    r=>r.binding.scope.environment='other',r=>r.binding.scope.organization=id(40),r=>r.binding.scope.project='other',
    r=>r.binding.scope.application='other',r=>r.binding.tenantId=id(41),r=>r.binding.actorId=id(42),
    r=>r.binding.documentId=b.documentId,r=>r.binding.workVersion='9007199254740992',r=>r.binding.revision=3,
    r=>r.pending.tenant_id=id(43),r=>r.pending.document_id=b.documentId,r=>r.pending.revision=3,
    r=>r.pending.extraction_work_id=b.workId,r=>r.pending.work.work_id=b.workId,r=>r.pending.work.attempt_count=2]) {
    const r=one();change(r);assert.deepEqual(await read(r),closed);
  }
  for(const workVersion of [9007199254740992,'0','01','9223372036854775808']) {
    let calls=0;
    assert.deepEqual(await readSavedPasteResult({...a,workVersion},async()=>{calls++;return one();},current),closed);
    assert.equal(calls,0);
  }
});

test('legacy receipt with null attempt is NOT immutable attempt evidence',async()=>{
  const r=one();r.receipt.job_attempt_id=null;removeTerminalLink(r);
  const got=await read(r);
  assert.equal(got.extractionOutcome,'capability_succeeded');
  assert.equal(got.result.content,'Cedar Caf\u00e9');
  assert.deepEqual(got.receipt,{state:'unverified'});
  assert.deepEqual(got.consumption,{state:'unverified'});
});

test('wrong or absent native Rail evidence is never exposed or inferred',async()=>{
  for(const change of [r=>r.receipt=null,r=>r.receipt.tenant_id=id(80),r=>r.receipt.actor_id=id(81),
    r=>r.receipt.source_id=b.workId,r=>r.receipt.source_kind='other',r=>r.receipt.source_revision=1,
    r=>r.receipt.job_attempt_id=`${a.workId}:2`,r=>r.receipt.capability_key='knowledge_publish',
    r=>r.receipt.detail.document_id=b.documentId,r=>r.receipt.detail.revision=3,r=>r.receipt.detail.phase='published',
    r=>r.receipt.outcome='capability_failed',r=>r.receipt.id='not-an-id']) {
    const r=one();change(r);const got=await read(r);
    assert.deepEqual(got.receipt,{state:'unverified'});
    assert.deepEqual(got.consumption,{state:'unverified'});
  }
});

test('completed but unrecorded retains exact result without receipt or measured consumption',async()=>{
  const r=one();r.pending.extraction_outcome='capability_completed_unrecorded';r.receipt=null;
  r.terminal_outcome.outcome='capability_completed_unrecorded';removeTerminalLink(r);
  const got=await read(r);
  assert.equal(got.status,'succeeded');assert.equal(got.result.content,'Cedar Caf\u00e9');
  assert.equal(got.extractionOutcome,'capability_completed_unrecorded');
  assert.deepEqual(got.receipt,{state:'unrecorded'});
  assert.deepEqual(got.consumption,{state:'unverified'});
});

test('nonterminal and unsuccessful Work never display a result or receipt',async()=>{
  for(const state of ['claimed','failed','blocked','cancelled','expired','outcome_unknown']) {
    const r=one();r.pending.work.work_status=state;r.pending.extraction_outcome='unknown';
    r.pending.review_available=false;r.pending.pending_review=null;r.receipt=null;
    const got=await read(r);assert.equal(got.status,state);assert.equal(got.result,null);
    assert.deepEqual(got.receipt,{state:'unverified'});
    r.pending.pending_review=one().pending.pending_review;assert.deepEqual(await read(r),closed);
  }
});

test('not a generic history reader: reject changed or missing draft, binaries and invalid completion',async()=>{
  for(const change of [r=>r.pending.review_available=false,r=>r.pending.pending_review=null,
    r=>r.pending.record_state='canonical',r=>r.pending.pending_review.reviewed_content='edited',
    r=>r.pending.source_binding={},r=>r.pending.extraction_source_binding={},r=>r.binding.sourceKind='file',
    r=>r.pending.pending_review.extraction_version='pdf-v1',r=>r.pending.pending_review.coverage='partial',
    r=>r.pending.extraction_outcome='unknown',r=>r.pending.pending_review.extracted_content='\0',
    r=>r.pending.work.max_attempts=0]) {
    const r=one();change(r);assert.deepEqual(await read(r),closed);
  }
});
