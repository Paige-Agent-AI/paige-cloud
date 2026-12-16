import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { environmentServiceCatalog } from '../../../../owner-view/aws-accounts/service-catalog.mjs';
import { createExecutionAllowance, executionCoverage } from './commercial-execution-allowance.mjs';
import { readSavedPasteResult } from './knowledge-paste-history.mjs';

const A='cloud.event-job', G='cloud.agent-execution';
const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const hash=s=>createHash('sha256').update(s).digest('hex');
const time='2026-12-16T18:00:00.000Z', cutoff='2026-12-16T19:00:00.000Z';
const scope={organization:uuid(1),project:'acorn',application:'knowledge',environment:'production'};
const selected=(serviceId=A,n=2,extra={})=>({scope,operationId:uuid(n),intentId:uuid(n+100),intentDigest:hash('intent'+n),
  workId:uuid(n+200),actorId:uuid(4),tenantId:uuid(5),serviceId,workload:serviceId===A?'knowledge-paste':'agent-work',...extra});
const catalog=s=>environmentServiceCatalog(s,{revision:0,configuration:null},{binding:null});
const az={completedJobs:0,workflowActions:0,computeGbMs:0,logBytes:0,resultBytes:0};
const gz={completedWorkItems:0,executionMs:0,logBytes:0,resultBytes:0};
const aEstimate={completedJobs:1,workflowActions:2,computeGbMs:2000,logBytes:30,resultBytes:100};
const gEstimate={completedWorkItems:1,executionMs:3000,logBytes:40,resultBytes:200};
const aActual={completedJobs:1,workflowActions:1,computeGbMs:1200,logBytes:12,resultBytes:23};
const gActual={completedWorkItems:1,executionMs:2000,logBytes:17,resultBytes:30};
const ledger={billingAccount:uuid(10),periodId:'cycle:2026-12.beta',periodStartsAt:'2026-12-01T00:00:00.000Z',periodEndsAt:'2027-01-01T00:00:00.000Z',
  encumbered:{[A]:az,[G]:gz},agentActiveSlots:0};
// Exact commercial-account.v1 response shape; the detached cross-source
// script exercises the actual original Accounts reader, not this double.
function account(s,offers,l=ledger){
  const ids=new Set();for(const offer of offers){
    if(offer==='Automation')ids.add('automation');
    else if(offer==='Agent Execution')ids.add('agent-execution');
    else if(offer==='Automation + Agents'){ids.add('automation-agents');ids.add('automation');ids.add('agent-execution');}
    else ids.add(offer);
  }
  const balances=[];
  const add=(meter,limit,used,unit='count',timing='month')=>
    balances.push({meter,timing,unit,limit,used,held:0,remaining:Math.max(0,limit-used)});
  if(ids.has('automation')){const x=l.encumbered[A];add('automation.completedJobs',5000,x.completedJobs);add('automation.workflowActions',50000,x.workflowActions);
    add('automation.gbSeconds',5000,Math.ceil(x.computeGbMs/1000),'gb-seconds');add('automation.logBytes',500000000,x.logBytes,'bytes');add('automation.resultBytes',1000000000,x.resultBytes,'bytes');}
  if(ids.has('agent-execution')){const x=l.encumbered[G];add('agents.completedWork',500,x.completedWorkItems);add('agents.aggregateHours',10,Math.ceil(x.executionMs/3600000),'hours');
    add('agents.concurrent',1,l.agentActiveSlots,'count','capacity');add('agents.logBytes',500000000,x.logBytes,'bytes');add('agents.resultBytes',1000000000,x.resultBytes,'bytes');}
  return {schema:'paige.cloud.commercial-account.v1',catalogRevision:'2026-12-16.3',state:'authorized',scope:s,billingAccountId:l.billingAccount,
    period:{id:l.periodId,startsAt:l.periodStartsAt,endsAt:l.periodEndsAt,verifiedUntil:cutoff},includedOfferIds:[...ids],balances};
}
const plan=uuid(12), content='Deterministic café', digest=hash(content);
const selectedPaste=(b,attempt=1)=>({...b,workVersion:'9007199254740993',attempt,documentId:uuid(333),revision:2,sourceKind:'paste'});
const pending=(p,receiptId)=>({status:'authorized',binding:p,pending:{contract_version:1,tenant_id:p.tenantId,document_id:p.documentId,revision:p.revision,
  title:'Saved paste',record_state:'draft',review_available:true,extraction_work_id:p.workId,source_binding:null,extraction_source_binding:null,
  extraction_outcome:'capability_succeeded',pending_review:{schema_version:1,extracted_content:content,reviewed_content:null,extraction_version:'utf8-v1',coverage:'complete'},
  work:{work_id:p.workId,work_kind:'knowledge_extract',capability_key:'knowledge.extract',work_status:'succeeded',attempt_count:p.attempt,max_attempts:3}},
  terminal_outcome:{verified_readback:true,document_id:p.documentId,revision:p.revision,work_id:p.workId,phase:'awaiting_review',
    outcome:'capability_succeeded',receipt_id:receiptId,receipt_attempt:p.attempt,result_sha256:digest},
  receipt:{id:receiptId,tenant_id:p.tenantId,actor_id:p.actorId,source_kind:'capability_run',source_id:p.workId,source_revision:0,
    capability_key:'knowledge_extract',outcome:'capability_succeeded',job_attempt_id:p.workId+':'+p.attempt,
    detail:{document_id:p.documentId,revision:p.revision,phase:'awaiting_review',result_sha256:digest}}});
const evidence=(b,h,attempt=1)=> {
  const p=selectedPaste(b,attempt), serial=Number(b.operationId.slice(-6))*10+attempt, receiptId=uuid(400+serial);
  return {work:{binding:b,outcome:'succeeded',receiptState:'verified',receiptId,workVersion:p.workVersion,attempt,resultSha256:digest},
    measurement:{binding:b,reservationId:h.reservationId,billingAccount:h.billingAccount,periodId:h.periodId,planRevision:h.planRevision,catalogRevision:h.catalogRevision,
      terminalReceiptId:receiptId,workVersion:p.workVersion,attempt,state:'measured',basis:'original-operation-total',
      usageReceiptId:uuid(500+serial),amounts:structuredClone(b.serviceId===A?aActual:gActual)},
    ...(b.workload==='knowledge-paste'?{pasteBinding:p,pasteJointResult:pending(p,receiptId)}:{})};
};
// Test-only in-memory serialized ORIGINAL-port double. No database, billing,
// provider or execution. It models the required account-wide intent fence,
// not an assertion that the real producer has implemented the transaction.
function harness(effectiveOffers=['Automation + Agents']){
  const h={ledger:structuredClone(ledger),records:new Map(),writes:[],observations:new Map(),calls:0,
    now:Date.parse(time),effectiveOffers,isCurrent:()=>true};
  let tail=Promise.resolve();
  const transaction=({command,binding:b},f)=>{
    h.calls++;
    const work=async()=>{
      const k=b.intentId,existing=h.records.get(k)??null;
      const snap={
        authority:{state:command==='reserve'?'eligible':'settlement-authorized',binding:b,
          billingAccount:h.ledger.billingAccount,periodId:h.ledger.periodId,planRevision:plan,catalogRevision:'2026-12-16.3',cutoffAt:cutoff},
        ledger:h.ledger,catalog:catalog(b.scope),commercialAccount:account(b.scope,h.effectiveOffers,h.ledger),existing,isCurrent:h.isCurrent,
        estimate:{amounts:structuredClone(b.serviceId===A?aEstimate:gEstimate),vcpuMilli:1000,memoryBytes:2000000000},
        observation:h.observations.get(k),
        persist:async({kind,record:r})=>{
          const result=kind==='reserve'?{...r,state:'held',reservationId:uuid(600+h.records.size)}:r;
          if(kind==='reserve'){
            for(const [meter,v] of Object.entries(r.amounts))h.ledger.encumbered[b.serviceId][meter]+=v;
            h.ledger.agentActiveSlots+=r.agentSlots;
          }else{
            for(const [meter,v] of Object.entries(existing.amounts))h.ledger.encumbered[b.serviceId][meter]+=r.settlement.amounts[meter]-v;
            h.ledger.agentActiveSlots-=existing.agentSlots;
          }
          h.records.set(k,structuredClone(result));h.writes.push(kind);
          if(h.lost===kind){h.lost=null;throw Error('lost response');}
          if(h.late===kind)h.now=Date.parse(cutoff);
          return h.corrupt? h.corrupt(structuredClone(result)):result;
        }};
      h.adjust?.(snap);
      const result=await f(snap);
      if(h.outerLate)h.now=Date.parse(cutoff);
      return result;
    };
    const run=tail.then(work);tail=run.catch(()=>{});return run;
  };
  h.apply=createExecutionAllowance(transaction,()=>h.now);
  h.setEvidence=(b,attempt=1)=>h.observations.set(b.intentId,evidence(b,h.records.get(b.intentId),attempt));
  return h;
}
test('exact v1 catalog IDs; separate standalone, combined, overlapping coverage',()=>{
  const c=catalog(scope);
  assert.equal(c.services.length,17);
  assert.equal(executionCoverage(c,scope,account(scope,[]))[A],null);
  assert.equal(executionCoverage(c,scope,account(scope,['Automation']))[G],null);
  assert.equal(executionCoverage(c,scope,account(scope,['Agent Execution']))[A],null);
  const both=executionCoverage(c,scope,account(scope,['Automation + Agents','Automation','Agent Execution','Automation + Agents']));
  assert.deepEqual(both[A],{completedJobs:5000,workflowActions:50000,computeGbMs:5000000,logBytes:500000000,resultBytes:1000000000});
  assert.deepEqual(both[G],{completedWorkItems:500,executionMs:36000000,logBytes:500000000,resultBytes:1000000000});
  assert.equal(executionCoverage(c,{...scope,project:'other'},account(scope,['Automation'])),null);
  assert.equal(executionCoverage({...c,services:[...c.services,c.services[0]]},scope,account(scope,['Automation'])),null);
  assert.equal(executionCoverage(c,scope,account(scope,['launch']))[A],null);
  const wrong=account(scope,['Automation + Agents']);wrong.includedOfferIds=['automation-agents'];
  assert.equal(executionCoverage(c,scope,wrong),null);
});
test('contradictory or missing unit and timing withhold every paid balance',()=>{
  const c=catalog(scope);
  const both=account(scope,['Automation + Agents']);
  assert.ok(executionCoverage(c,scope,both));
  assert.equal(both.balances.length,10);
  for(const balance of both.balances){
    for(const field of ['unit','timing']){
      for(const changedValue of [undefined,field==='unit'?'seconds':'week']){
        const changed=structuredClone(both);
        changed.balances.find(row=>row.meter===balance.meter)[field]=changedValue;
        assert.equal(executionCoverage(c,scope,changed),null,balance.meter+' '+field);
      }
    }
  }
});
test('contradictory units or unknown quantities cannot reserve or replay coverage',async()=>{
  for(const [service,meter] of [[A,'automation.gbSeconds'],[G,'agents.aggregateHours'],[G,'agents.concurrent']]){
    const h=harness(), b=selected(service);
    h.adjust=s=>{
      const row=s.commercialAccount.balances.find(candidate=>candidate.meter===meter);
      row.unit='seconds';
    };
    assert.equal((await h.apply('reserve',b)).state,'unavailable');
    assert.deepEqual(h.writes,[]);
    h.adjust=s=>{
      const row=s.commercialAccount.balances.find(candidate=>candidate.meter===meter);
      Object.assign(row,{used:null,held:null,remaining:null});
    };
    assert.equal((await h.apply('reserve',b)).state,'unavailable');
    assert.deepEqual(h.writes,[]);
    h.adjust=undefined;
    const held=await h.apply('reserve',b);
    assert.equal(held.state,'held');
    h.adjust=s=>{s.commercialAccount.balances.find(row=>row.meter===meter).timing='week';};
    assert.equal((await h.apply('reserve',b)).state,'unavailable');
    assert.deepEqual(h.writes,['reserve']);
    h.setEvidence(b);
    assert.equal((await h.apply('settle',b)).state,'settled');
    assert.deepEqual(h.writes,['reserve','settle']);
  }
});
test('Free hosting, Preview, conditional inference and unknown operations never enter paid path',async()=>{
  const h=harness([]);
  for(const serviceId of ['cloud.deployment','cloud.repository-binding','cloud.model-services','unknown']){
    assert.equal((await h.apply('reserve',selected(serviceId))).state,'not-applicable');
  }
  assert.equal(h.calls,0);
  assert.equal((await h.apply('reserve',selected())).state,'not-entitled');
  assert.equal((await h.apply('reserve',selected(A,2,{workload:'github-hosting'}))).state,'unavailable');
  assert.equal(h.writes.length,0);
});
test('standalone grant and account-wide combined meters remain independent',async()=>{
  const a=selected(),g=selected(G,3),h=harness(['Automation']);
  assert.equal((await h.apply('reserve',a)).state,'held');
  assert.equal((await h.apply('reserve',g)).state,'not-entitled');
  h.effectiveOffers=['Automation + Agents','Automation'];
  assert.equal((await h.apply('reserve',g)).state,'held');
  assert.deepEqual(h.ledger.encumbered,{[A]:aEstimate,[G]:gEstimate});
  assert.equal(h.ledger.agentActiveSlots,1);
  assert.equal((await h.apply('reserve',selected(G,4,{scope:{...scope,project:'elsewhere'}}))).meter,'concurrentExecution');
});
test('last job and independent Agent concurrency across projects are account-wide',async()=>{
  const h=harness();h.ledger.encumbered[A].completedJobs=4999;
  const a=selected(), b=selected(A,3,{scope:{...scope,project:'other'}});
  const r=await Promise.all([h.apply('reserve',a),h.apply('reserve',b)]);
  assert.deepEqual(r.map(x=>x.state),['held','exhausted']);assert.equal(r[1].meter,'completedJobs');
  assert.equal(h.ledger.encumbered[A].completedJobs,5000);
  assert.equal((await h.apply('reserve',selected(G,4))).state,'held');
  assert.equal(h.ledger.encumbered[G].completedWorkItems,1);
});
test('every Automation and Agent meter, profile and no malformed estimate',async()=>{
  for(const [service,amounts] of [[A,aEstimate],[G,gEstimate]]){
    for(const k of Object.keys(amounts)){
      const h=harness();h.ledger.encumbered[service][k]=executionCoverage(catalog(scope),scope,account(scope,['Automation + Agents']))[service][k];
      const r=await h.apply('reserve',selected(service));assert.equal(r.meter,k);assert.equal(h.writes.length,0);
    }
  }
  for (const [key,value] of [['vcpuMilli',1001],['memoryBytes',2000000001],['memoryBytes',0]]){
    const h=harness();h.adjust=s=>s.estimate[key]=value;
    assert.equal((await h.apply('reserve',selected(G))).meter,'resourceProfile');
  }
  const h=harness();h.adjust=s=>s.estimate.amounts.inferenceTokens=2;
  assert.equal((await h.apply('reserve',selected())).state,'unavailable');
  for(const [service,k] of [[A,'computeGbMs'],[G,'executionMs']]){
    const empty=harness();empty.adjust=s=>s.estimate.amounts[k]=0;
    assert.equal((await empty.apply('reserve',selected(service))).state,'unavailable');
  }
});
test('same intent duplicate, altered intent and lost reserve response',async()=>{
  const h=harness(),a=selected();
  h.lost='reserve';assert.equal((await h.apply('reserve',a)).state,'unavailable');
  const r=await h.apply('reserve',a);assert.equal(r.state,'held');
  assert.deepEqual(await h.apply('reserve',a),r);
  assert.equal((await h.apply('reserve',{...a,intentDigest:hash('changed')})).state,'conflict');
  assert.equal((await h.apply('reserve',{...a,operationId:uuid(333),workId:uuid(334)})).state,'conflict');
  assert.deepEqual(h.writes,['reserve']);assert.deepEqual(h.ledger.encumbered[A],aEstimate);
});
test('unknown or unrecorded extraction never settles; original recovery attempt settles once',async()=>{
  const h=harness(),a=selected();
  await h.apply('reserve',a);
  assert.equal((await h.apply('settle',a)).state,'reconciliation-required');
  h.setEvidence(a);
  h.observations.get(a.intentId).work.outcome='outcome_unknown';
  assert.equal((await h.apply('settle',a)).state,'reconciliation-required');
  h.setEvidence(a);
  h.observations.get(a.intentId).pasteJointResult.receipt=null;
  assert.equal((await h.apply('settle',a)).state,'reconciliation-required');
  assert.deepEqual(h.writes,['reserve']);assert.deepEqual(h.ledger.encumbered[A],aEstimate);
  h.setEvidence(a,2); // original reconciled recovery; original intent/hold stays
  h.lost='settle';assert.equal((await h.apply('settle',a)).state,'unavailable');
  const r=await h.apply('settle',a);assert.equal(r.state,'settled');
  assert.deepEqual(await h.apply('settle',a),r);
  assert.equal((await h.apply('reserve',a)).state,'already-settled');
  assert.deepEqual(h.writes,['reserve','settle']);assert.deepEqual(h.ledger.encumbered[A],aActual);
});
test('same-attempt Work/Rail and measured attribution: forged links, wrong account, amount, stale bytes, or late authority refused',async()=>{
  for(const mutate of [o=>o.measurement.terminalReceiptId=uuid(99),o=>o.measurement.billingAccount=uuid(99),
    o=>o.measurement.planRevision=uuid(99),o=>o.measurement.periodId=uuid(99),o=>o.measurement.reservationId=uuid(99),o=>o.measurement.catalogRevision='other',
    o=>o.measurement.attempt++,o=>o.measurement.workVersion='9007199254740994',
    o=>o.measurement.amounts.computeGbMs=2001,o=>o.measurement.amounts.completedJobs=2,
    o=>o.measurement.amounts.computeGbMs=0,o=>o.measurement.amounts.resultBytes=0,
    o=>o.measurement.amounts.inferenceTokens=1,o=>o.pasteJointResult.pending.pending_review.extracted_content='changed',
    o=>o.work.resultSha256=hash('changed'),o=>o.work.binding={...o.work.binding,scope:{...scope,project:'foreign'}},
    o=>delete o.pasteJointResult.terminal_outcome]){
    const h=harness(),a=selected();await h.apply('reserve',a);h.setEvidence(a);mutate(h.observations.get(a.intentId));
    assert.equal((await h.apply('settle',a)).state,'reconciliation-required');
    assert.deepEqual(h.writes,['reserve']);
  }
  const h=harness(),a=selected();await h.apply('reserve',a);h.setEvidence(a);
  h.isCurrent=()=>false;assert.equal((await h.apply('settle',a)).state,'unavailable');
});
test('historical A/B reopen invokes only the original read, no further allowance writes',async()=>{
  const h=harness(), a=selected(),b=selected(A,3);
  for(const x of [a,b]){await h.apply('reserve',x);h.setEvidence(x);await h.apply('settle',x);}
  const first=h.observations.get(a.intentId),second=h.observations.get(b.intentId);
  const read=async x=>readSavedPasteResult(x.pasteBinding,async()=>x.pasteJointResult,()=>true);
  const before=structuredClone(h.ledger);
  assert.equal((await read(first)).receipt.state,'verified');
  assert.equal((await read(second)).receipt.state,'verified');
  assert.deepEqual(await read(first),await read(first));
  assert.deepEqual(h.ledger,before);assert.deepEqual(h.writes,['reserve','settle','reserve','settle']);
  assert.equal(h.ledger.encumbered[A].completedJobs,2);
});
test('Agent execution settlement does not consume Automation, frees reserved slot only on original verified settlement',async()=>{
  const h=harness(),g=selected(G,3);
  await h.apply('reserve',g);h.setEvidence(g);
  assert.equal((await h.apply('settle',g)).state,'settled');
  assert.deepEqual(h.ledger.encumbered[A],az);assert.deepEqual(h.ledger.encumbered[G],gActual);
  assert.equal(h.ledger.agentActiveSlots,0);assert.equal((await h.apply('reserve',selected(G,4))).state,'held');
});
test('Agent uncertainty/recovery keeps one original intent, one slot and one settlement',async()=>{
  const h=harness(),g=selected(G,3);const held=await h.apply('reserve',g);
  assert.deepEqual(await h.apply('reserve',g),held);
  assert.equal((await h.apply('reserve',{...g,serviceId:A,workload:'workflow-job'})).state,'conflict');
  h.setEvidence(g);h.observations.get(g.intentId).work.outcome='outcome_unknown';
  assert.equal((await h.apply('settle',g)).state,'reconciliation-required');
  assert.equal(h.ledger.agentActiveSlots,1);assert.deepEqual(h.ledger.encumbered[G],gEstimate);
  assert.equal((await h.apply('reserve',selected(G,4))).meter,'concurrentExecution');
  h.setEvidence(g,2);h.lost='settle';assert.equal((await h.apply('settle',g)).state,'unavailable');
  const settled=await h.apply('settle',g);assert.equal(settled.state,'settled');
  assert.deepEqual(await h.apply('settle',g),settled);assert.deepEqual(h.writes,['reserve','settle']);
  assert.deepEqual(h.ledger.encumbered[A],az);assert.deepEqual(h.ledger.encumbered[G],gActual);
  h.setEvidence(g,3);assert.equal((await h.apply('settle',g)).state,'reconciliation-required');
  assert.equal(h.ledger.agentActiveSlots,0);assert.deepEqual(h.writes,['reserve','settle']);
});
test('same dates do not make distinct Accounts periods interchangeable',async()=>{
  const b=selected(), h=harness();
  h.adjust=s=>{s.commercialAccount.period.id='cycle:2026-12.foreign';};
  assert.equal((await h.apply('reserve',b)).state,'unavailable');
  assert.deepEqual(h.writes,[]);

  h.adjust=undefined;
  const held=await h.apply('reserve',b);
  assert.equal(held.state,'held');
  h.adjust=s=>{s.commercialAccount.period.id='cycle:2026-12.foreign';};
  assert.equal((await h.apply('reserve',b)).state,'unavailable');
  assert.deepEqual(h.writes,['reserve']);
});
test('the Accounts observation bounds hold authority and late acknowledgments',async()=>{
  const b=selected(), h=harness(), short='2026-12-16T18:01:00.000Z';
  const cases=['2026-12-16T18:00:00.000Z','2027-01-01T00:00:00.001Z','malformed'];
  for (const verifiedUntil of cases) {
    h.adjust=s=>{s.commercialAccount.period.verifiedUntil=verifiedUntil;};
    assert.equal((await h.apply('reserve',b)).state,'unavailable');
  }
  assert.deepEqual(h.writes,[]);
  h.adjust=s=>{s.commercialAccount.period.verifiedUntil=short;};
  const held=await h.apply('reserve',b);
  assert.equal(held.validUntil,short);
  assert.deepEqual(await h.apply('reserve',b),held);
  h.now=Date.parse(short);
  assert.equal((await h.apply('reserve',b)).state,'unavailable');
  assert.deepEqual(h.writes,['reserve']);

  const delayed=harness();
  delayed.adjust=s=>{
    s.commercialAccount.period.verifiedUntil=short;
    const persist=s.persist;
    s.persist=async request=>{
      const held=await persist(request);
      delayed.now=Date.parse(short);
      return held;
    };
  };
  assert.equal((await delayed.apply('reserve',b)).state,'unavailable');
  assert.deepEqual(delayed.writes,['reserve']);
});
test('period/cutoff/ack/fence guards: no positive late coverage or second hold',async()=>{
  for(const field of ['outerLate','late']){
    const h=harness(),a=selected();h[field]=field==='late'?'reserve':true;
    assert.equal((await h.apply('reserve',a)).state,'unavailable');
    assert.deepEqual(h.writes,['reserve']);assert.equal((await h.apply('reserve',a)).state,'unavailable');
  }
  for(const mutate of [s=>s.authority.cutoffAt='2026-02-30T12:00:00.000Z',s=>s.authority.binding={...s.authority.binding,actorId:uuid(99)},
    s=>s.ledger.billingAccount=uuid(99),s=>s.ledger.periodStartsAt='2026-12-32T00:00:00.000Z',s=>s.catalog.scope={...scope,project:'foreign'},
    s=>s.commercialAccount.catalogRevision='old',s=>s.commercialAccount.billingAccountId=uuid(99),
    s=>s.commercialAccount.period=null,s=>s.commercialAccount.balances[0].remaining=null,
    s=>s.commercialAccount.balances[0].limit=5001]){
    const h=harness();h.adjust=mutate;assert.equal((await h.apply('reserve',selected())).state,'unavailable');
    assert.equal(h.writes.length,0);
  }
  const h=harness();h.corrupt=r=>({...r,amounts:{...r.amounts,logBytes:0}});
  assert.equal((await h.apply('reserve',selected())).state,'unavailable');assert.deepEqual(h.writes,['reserve']);
});
