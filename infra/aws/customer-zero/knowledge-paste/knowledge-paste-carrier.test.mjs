import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile, mkdir, copyFile, realpath, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { packageKnowledgePaste, revision } from './package-knowledge-paste.mjs';

const inputDir = process.env.PAIGE_KNOWLEDGE_SOURCE_DIR;
assert(inputDir, 'Use the two exact canonical original source files');
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const actor=id(1), tenant=id(2), work=id(3), doc=id(4), intent=id(5);
const body='Project Cedar. Review due Friday. Caf\u00e9.';
const hash=createHash('sha256').update(body).digest('hex');
const binding={sourceKind:'paste',actorId:actor,tenantId:tenant,workId:work,documentId:doc,attempt:1,revision:1};
const ack={status:'claimed',work_id:work,document_id:doc,replayed:false,revision:1};
const start={...ack,source:null,actor_id:actor,tenant_id:tenant,attempt:1,server_key:'fixture-only',input:body,input_hash:hash};
const complete={work_id:work,document_id:doc,revision:2,verified_readback:true,phase:'awaiting_review',outcome:'capability_succeeded'};
const ok=data=>({data,error:null});
const request={intent_id:intent,title:'Cedar',content:body};

test('exact source package and bounded original ports', async t=>{
  const temp=await realpath(tmpdir());
  const root=await mkdtemp(join(temp,'knowledge-paste-package-'));
  try {
    const dest=join(root,'package');
    const manifest=await packageKnowledgePaste(inputDir,dest);
    assert.equal(manifest.revision,revision);
    for(const [name,digest] of Object.entries(manifest.output)) assert.equal(createHash('sha256').update(await readFile(join(dest,name))).digest('hex'),digest);
    assert.equal(typeof (await import(pathToFileURL(join(dest,'knowledge-paste-history.mjs')))).readSavedPasteResult,'function');
    const {submitPasteOnly,runAdmittedPasteOnly}=await import(pathToFileURL(join(dest,'knowledge-paste-carrier.mjs')));
    await t.test('refuse altered canonical intake source before writing any package code',async()=>{
      const wrong=join(root,'wrong'); await mkdir(wrong);
      await copyFile(join(inputDir,'knowledge-extraction.ts'),join(wrong,'knowledge-extraction.ts'));
      await writeFile(join(wrong,'knowledge-ingest-scope.ts'),'export const changed=true;');
      await assert.rejects(packageKnowledgePaste(wrong,join(root,'wrong-package')),/Unreviewed Knowledge source/);
      await assert.rejects(packageKnowledgePaste(inputDir,dest),/must be empty/);
    });
    await t.test('package exact original Operations receiver and C1 helpers, not its fixtures',async()=>{
      const pinned={
        'knowledge-execution-observation.mjs':'ba65e2ec5d3fa23bd197c74dd032c31c4e47527f7faab0a745cea79684315a14',
        'hvises-work-execution-evidence.mjs':'8949cdfe8c0095142dd9545c8f80701f5889d166700b48d5e8e449fd17a21c0c',
        'hvises-utc-evidence.mjs':'7654f7495fb73cd76fb8368595e2f09d17d521f083082a053c5c418e12fca7a9'
      };
      assert.equal(manifest.operationsRevision,'c065eb275e2582baa2e165c5ed5c2f2eedd6acaf');
      assert.deepEqual(manifest.operationsSource,pinned);
      assert.deepEqual(JSON.parse(await readFile(join(dest,'source.json'),'utf8')),manifest);
      for(const [name,digest] of Object.entries(pinned)) {
        assert.equal(manifest.output[name],digest);
        assert.deepEqual(await readFile(join(dest,name)),await readFile(new URL(`./${name}`,import.meta.url)));
      }
      assert.ok(!(await readdir(dest)).some(name=>name.endsWith('.test.mjs')));
      assert.equal(typeof (await import(pathToFileURL(join(dest,'knowledge-execution-observation.mjs')))).readKnowledgeExecutionObservation,'function');
    });
    await t.test('refuse changed original Operations receiving input before writing runtime files',async()=>{
      const altered=join(root,'altered-operations'); await mkdir(altered);
      for(const name of ['package-knowledge-paste.mjs','knowledge-paste-carrier.mjs','knowledge-paste-history.mjs',
        'knowledge-execution-observation.mjs','hvises-work-execution-evidence.mjs','hvises-utc-evidence.mjs']) {
        await copyFile(new URL(`./${name}`,import.meta.url),join(altered,name));
      }
      await writeFile(join(altered,'hvises-utc-evidence.mjs'),'export const changed=true;');
      const changed=await import(pathToFileURL(join(altered,'package-knowledge-paste.mjs')));
      const rejected=join(root,'rejected-operations');
      await assert.rejects(changed.packageKnowledgePaste(inputDir,rejected),/Unreviewed Operations source/);
      assert.deepEqual(await readdir(rejected),[]);
    });
    let accepted=true, calls=[], callsCaller=0;
    const caller={auth:{async getUser(){callsCaller++;return ok({user:{id:actor}})}},
      async readActiveTenant(){return ok({active_tenant_id:tenant})},
      async rpc(name){return ok(name==='is_tenant_member' && accepted)}};
    const submitRpc={async rpc(name,args){calls.push([name,args]);return ok(ack)}};
    await t.test('original intake and exact intent, no extra authority or file calls',async()=>{
      assert.deepEqual(await submitPasteOnly(request,caller,submitRpc,tenant),ack);
      assert.equal(calls.length,1); assert.equal(calls[0][0],'submit_knowledge_extraction');
      assert.deepEqual(calls[0][1],{_actor:actor,_tenant:tenant,_intent:intent,_doc_id:null,_expected_revision:null,_title:'Cedar',_input:body,_source:null});
      assert.equal(callsCaller,2);
    });
    await t.test('files, replacing, publication, spoofed tenant and unavailable authority refused before original submit',async()=>{
      const before=calls.length;
      for(const extra of [{path:'foo.pdf'},{kind:'file'},{doc_id:doc},{publish:true},{expected_tenant:id(9)}]) await assert.rejects(submitPasteOnly({...request,...extra},caller,submitRpc,tenant),/paste_only_input_required/);
      accepted=false; await assert.rejects(submitPasteOnly(request,caller,submitRpc,tenant)); accepted=true;
      assert.equal(calls.length,before);
    });
    await t.test('lost submission remains original same-intent uncertainty; no repeat',async()=>{
      let n=0;
      await assert.rejects(submitPasteOnly(request,caller,{async rpc(){n++;throw new Error('lost response')}},tenant),e=>e.intentId===intent);
      assert.equal(n,1);
    });
    await t.test('same-intent native replay can omit revision and is not a new dispatch grant',async()=>{
      let seen=0;
      const replay={work_id:work,document_id:doc,status:'outcome_unknown',replayed:true};
      const result=await submitPasteOnly(request,caller,{async rpc(name,args){
        seen++; assert.equal(name,'submit_knowledge_extraction'); assert.equal(args._intent,intent); return ok(replay);
      }},tenant);
      assert.deepEqual(result,replay); assert.equal(seen,1);
    });
    function worker({startReply=start,completeReply=complete,throwComplete=false}={}) {
      const seen=[];
      return {seen,async rpc(name,args){seen.push([name,args]);
        if(name==='start_knowledge_extraction') return ok(startReply);
        if(name==='complete_knowledge_extraction'){if(throwComplete) throw new Error('lost response');return ok(completeReply);}
        if(name==='settle_knowledge_extraction_failure') return ok({});
        throw new Error('unexpected port');
      }};
    }
    await t.test('actual canonical paste core runs exact UTF8 and closed completion projection',async()=>{
      const w=worker({completeReply:{...complete,unexpected:'redact'}});
      assert.deepEqual(await runAdmittedPasteOnly(binding,w),{ok:true,status:'succeeded',...complete});
      assert.deepEqual(w.seen.map(x=>x[0]),['start_knowledge_extraction','complete_knowledge_extraction']);
      assert.equal(w.seen[1][1]._hash,hash); assert.equal(w.seen[1][1]._content,body); assert.equal(w.seen[1][1]._attempt,1);
    });
    await t.test('one packaged synthetic attempt, retained receipt and observation share exact Work and never dispatch on reopen',async()=>{
      const w=worker();
      const result=await runAdmittedPasteOnly(binding,w);
      assert.equal(result.outcome,'capability_succeeded');
      const submitted=w.seen[1][1];
      const mark={scope:{organization:id(8),project:'cedar',application:'knowledge',environment:'development'},
        operationId:id(9),workId:work,actorId:actor,tenantId:tenant,documentId:doc,workVersion:'3',
        attempt:submitted._attempt,revision:result.revision,sourceKind:'paste'};
      const receiptId=id(10), sourceRevision='f'.repeat(40);
      const row={status:'authorized',binding:mark,pending:{contract_version:1,tenant_id:tenant,
        document_id:doc,revision:result.revision,title:request.title,record_state:'draft',source_binding:null,
        extraction_source_binding:null,extraction_work_id:work,review_available:true,extraction_outcome:result.outcome,
        pending_review:{schema_version:1,reviewed_content:null,extraction_version:'utf8-v1',coverage:'complete',extracted_content:submitted._content},
        work:{work_id:work,work_kind:'knowledge_extract',capability_key:'knowledge.extract',work_status:'succeeded',attempt_count:mark.attempt,max_attempts:3}},
        terminal_outcome:{...complete,receipt_id:receiptId,receipt_attempt:mark.attempt,result_sha256:submitted._hash},
        receipt:{id:receiptId,tenant_id:tenant,actor_id:actor,source_kind:'capability_run',source_id:work,
          source_revision:0,capability_key:'knowledge_extract',outcome:result.outcome,job_attempt_id:`${work}:${mark.attempt}`,
          detail:{document_id:doc,revision:result.revision,phase:'awaiting_review',result_sha256:submitted._hash}}};
      // These observations are synthetic fixture data, not measured runtime.
      const common={operationId:mark.operationId,workId:work,workVersion:3,workAttempt:mark.attempt,
        scopeKey:Object.values(mark.scope).join('/'),sourceRevision,phase:'execution',source:'fixture-clock'};
      row.executionObservation={terminalReceiptId:receiptId,sourceRevision,boundaries:[
        {...common,boundary:'start',receiptId:id(11),observedAt:'2026-12-15T16:00:00.000Z'},
        {...common,boundary:'end',receiptId:id(12),observedAt:'2026-12-15T16:00:00.250Z'}]};
      const {readSavedPasteResult}=await import(pathToFileURL(join(dest,'knowledge-paste-history.mjs')));
      const {readKnowledgeExecutionObservation}=await import(pathToFileURL(join(dest,'knowledge-execution-observation.mjs')));
      let reads=0; const jointRead=async exact=>{reads++;assert.deepEqual(exact,mark);return structuredClone(row);};
      const first=await readSavedPasteResult(mark,jointRead,()=>true);
      const observed=await readKnowledgeExecutionObservation(mark,sourceRevision,jointRead,()=>true);
      const reopened=await readSavedPasteResult(mark,jointRead,()=>true);
      assert.equal(first.receipt.receiptId,receiptId); assert.deepEqual(first,reopened);
      assert.equal(first.result.content,body); assert.deepEqual(observed.receipt,first.receipt);
      assert.equal(observed.elapsedExecution.milliseconds,250); assert.deepEqual(observed.consumption,{state:'unverified'});
      assert.equal(reads,3); assert.deepEqual(w.seen.map(x=>x[0]),['start_knowledge_extraction','complete_knowledge_extraction']);
    });
    await t.test('invalid binding refuses before dispatch and mismatched native acknowledgement never completes',async()=>{
      let w=worker(); await assert.rejects(runAdmittedPasteOnly({...binding,sourceKind:'file'},w)); assert.equal(w.seen.length,0);
      for(const changed of [{source:{object_name:'different.txt'}},{attempt:2},{actor_id:id(9)},{tenant_id:id(9)},{document_id:id(9)},{work_id:id(9)},{revision:2}]) {
        w=worker({startReply:{...start,...changed}});
        assert.deepEqual(await runAdmittedPasteOnly(binding,w),{ok:false,status:'outcome_unknown',work_id:work});
        assert.equal(w.seen.length,1);
      }
    });
    await t.test('lost, erroneous and incomplete start acknowledgements reconcile the same Work without settlement or retry',async()=>{
      for(const reply of [
        ()=>{throw new Error('lost start acknowledgement with private detail')},
        ()=>({error:{message:'native response could not be reconciled'},data:null}),
        ()=>undefined,
        ()=>ok(null),
        ()=>ok({...start,server_key:undefined}),
        ()=>ok({...start,server_key:' '})
      ]) {
        const seen=[];
        const uncertain=await runAdmittedPasteOnly(binding,{async rpc(name,args){seen.push([name,args]);return reply()}});
        assert.deepEqual(uncertain,{ok:false,status:'outcome_unknown',work_id:work});
        assert.deepEqual(seen,[['start_knowledge_extraction',{_work_id:work}]]);
      }
    });
    await t.test('blocked and recorded/unrecorded are distinct',async()=>{
      const w=worker({startReply:{work_id:work,status:'blocked'}});
      assert.deepEqual(await runAdmittedPasteOnly(binding,w),{ok:false,status:'blocked',work_id:work}); assert.equal(w.seen.length,1);
      const unrecorded=worker({completeReply:{...complete,outcome:'capability_completed_unrecorded'}});
      assert.equal((await runAdmittedPasteOnly(binding,unrecorded)).outcome,'capability_completed_unrecorded');
    });
    await t.test('wrong input hash prevents completion; unknown completion never dispatches again',async()=>{
      const bad=worker({startReply:{...start,input_hash:'bad'}});
      assert.equal((await runAdmittedPasteOnly(binding,bad)).status,'failed');
      assert.deepEqual(bad.seen.map(x=>x[0]),['start_knowledge_extraction','settle_knowledge_extraction_failure']);
      const lost=worker({throwComplete:true});
      assert.equal((await runAdmittedPasteOnly(binding,lost)).status,'outcome_unknown');
      assert.deepEqual(lost.seen.map(x=>x[0]),['start_knowledge_extraction','complete_knowledge_extraction','settle_knowledge_extraction_failure']);
      assert.equal(lost.seen[2][1]._unknown,true);
      const wrong=worker({completeReply:{...complete,work_id:id(9)}});
      assert.equal((await runAdmittedPasteOnly(binding,wrong)).status,'outcome_unknown');
      assert.equal(wrong.seen.filter(x=>x[0]==='start_knowledge_extraction').length,1);
      const revisionDrift=worker({completeReply:{...complete,revision:3}});
      assert.equal((await runAdmittedPasteOnly(binding,revisionDrift)).status,'outcome_unknown');
      assert.equal(revisionDrift.seen.filter(x=>x[0]==='start_knowledge_extraction').length,1);
    });
  } finally {
    const resolved=await realpath(root);
    assert.equal(dirname(resolved).toLowerCase(),temp.toLowerCase());
    assert(basename(resolved).startsWith('knowledge-paste-package-'));
    await rm(resolved,{recursive:true,force:true});
  }
});
