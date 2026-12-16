// Opt-in disconnected pairing check: retrieve the original reviewed/draft blobs
// from PRs #157/#161 to their original paths in a disposable checkout. No writes
// outside fixture doubles; never execute against original provider or database.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { environmentServiceCatalog } from '../../../../owner-view/aws-accounts/service-catalog.mjs';
import { executionCoverage, createExecutionAllowance } from './commercial-execution-allowance.mjs';
const base = new URL('../../../../owner-view/aws-accounts/',import.meta.url);
async function exact(path,sha){
  const url=new URL(path,base), bytes=await readFile(url);
  assert.equal(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),sha);
  return import(url.href);
}
const {createFreeHostingReservation}=await exact('free-hosting-reservation.mjs','a2fb4c1e077f71d52d77dea0e6e026ac08ae90ee');
const {commercialCatalog,commercialCoverage}=await exact('commercial-catalog-v1.mjs','ca148639b410c482ee385e683eb28291bbe0a126');
const {createCommercialAccountReader}=await exact('commercial-account.mjs','84312391d72f3061e5a11054d10c300812ef420b');
const {previewCommercialBundleTransition}=await exact('qualification/commercial-bundle-coverage.mjs','5e0a4680beddc7d952346a5f2a2460f1806868fa');
const A='cloud.event-job',G='cloud.agent-execution';
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const scope={organization:id(1),project:'neutral',application:'website',environment:'production'};
const c=environmentServiceCatalog(scope,{revision:0,configuration:null},{binding:null});
const actor=id(2),sessionRef=id(3),bindingId=id(4),operationId=id(5),billingAccount=id(6),planRevision=id(7);
const now=Date.parse('2026-12-16T18:00:00.000Z');
const periodId='cycle:2026-12.beta';
const validUntil='2026-12-16T19:00:00.000Z', periodStartsAt='2026-12-01T00:00:00.000Z',periodEndsAt='2027-01-01T00:00:00.000Z';
async function account(offerIds){
  const purchases=offerIds.map((offerId,i)=>({receiptId:id(20+i),offerId,units:1}));
  const coverage=commercialCoverage(purchases,true);
  return createCommercialAccountReader(async req=>({state:'authorized',...req,billingAccountId:billingAccount,validUntil,
    entitlements:{catalogRevision:commercialCatalog.revision,billingAccountId:billingAccount,validUntil,purchases,freeEligible:true,
      firstPaidAt:purchases.length?'2026-12-01T00:00:00.000Z':null},
    usage:{billingAccountId:billingAccount,periodId,periodStartsAt,periodEndsAt,validUntil,
      meters:Object.fromEntries(Object.keys(coverage.limits).map(m=>[m,{used:0,held:0}]))}}),()=>now)({actor,sessionRef,scope});
}
const before={bundle:null,individualCategories:[]};
for(const bundle of ['App','Studio','Complete']){
  const v=previewCommercialBundleTransition(before,{bundle,individualCategories:bundle==='App'?[]:['Automation + Agents']});
  assert.equal(v.state,'review-required');
  const normalized=v.proposed.categoryCoverage.filter(x=>x==='Automation + Agents');
  assert.equal(normalized.length,bundle==='App'?0:1);
  const projected=await account([bundle.toLowerCase(),...(bundle==='App'?[]:['automation-agents'])]);
  const coverage=executionCoverage(c,scope,projected);
  assert.equal(coverage[A]?.completedJobs??0,bundle==='App'?0:5000);
  assert.equal(coverage[G]?.completedWorkItems??0,bundle==='App'?0:500);
}
const cancelled=previewCommercialBundleTransition({bundle:'Studio',individualCategories:['Automation + Agents']},
  {bundle:null,individualCategories:['Automation + Agents']});
assert.equal(cancelled.proposed.categoryCoverage.filter(x=>x==='Automation + Agents').length,1);
for(const [ids,a,g] of [[['automation'],5000,0],[['agent-execution'],0,500],
  [['automation-agents','automation','agent-execution'],5000,500],[[],0,0]]){
  const coverage=executionCoverage(c,scope,await account(ids));
  assert.equal(coverage[A]?.completedJobs??0,a);assert.equal(coverage[G]?.completedWorkItems??0,g);
}

const accountSnapshot=await account(['studio','automation-agents']);
assert.equal(accountSnapshot.period.id,periodId);
assert.equal(accountSnapshot.period.verifiedUntil,validUntil);
const staleSnapshot={...accountSnapshot,catalogRevision:'2026-12-16.1'};
assert.equal(executionCoverage(c,scope,staleSnapshot),null);
const binding={scope,operationId,intentId:id(30),workId:id(31),actorId:actor,tenantId:id(32),
  intentDigest:createHash('sha256').update('synthetic intent').digest('hex'),serviceId:A,workload:'workflow-job'};
let accountForAdmission=accountSnapshot, paidHold=null, paidWrites=0;
const reserve=createExecutionAllowance(async ({binding},accept)=>accept({
  authority:{state:'eligible',binding,billingAccount,planRevision,periodId,catalogRevision:commercialCatalog.revision,cutoffAt:validUntil},
  catalog:c,commercialAccount:accountForAdmission,isCurrent:()=>true,existing:paidHold,
  ledger:{billingAccount,periodId,periodStartsAt,periodEndsAt,agentActiveSlots:0,encumbered:{
    [A]:{completedJobs:0,workflowActions:0,computeGbMs:0,logBytes:0,resultBytes:0},
    [G]:{completedWorkItems:0,executionMs:0,logBytes:0,resultBytes:0}}},
  estimate:{amounts:{completedJobs:1,workflowActions:1,computeGbMs:1000,logBytes:0,resultBytes:0}},
  persist:async ({record})=>{paidWrites++;return paidHold={...record,state:'held',reservationId:id(33)};}
}),()=>now);
accountForAdmission={...accountSnapshot,period:{...accountSnapshot.period,id:'cycle:2026-12.foreign'}};
assert.equal((await reserve('reserve',binding)).state,'unavailable');
assert.equal(paidWrites,0);
for(const conflictingBalance of [{unit:'count'}, {timing:'capacity'}, {unit:'count',timing:'capacity'}]){
  const balances=accountSnapshot.balances.map(row=>row.meter==='automation.gbSeconds'
    ? {...row,...conflictingBalance} : row);
  accountForAdmission={...accountSnapshot,balances};
  assert.equal(executionCoverage(c,scope,accountForAdmission),null);
  assert.equal((await reserve('reserve',binding)).state,'unavailable');
}
assert.equal(paidWrites,0);
accountForAdmission=accountSnapshot;
const paidReceipt=await reserve('reserve',binding);
assert.equal(paidReceipt.state,'held');
assert.deepEqual(await reserve('reserve',binding),paidReceipt);
assert.equal(paidWrites,1);

const input={actor,sessionRef,bindingId,operationId,scope};
let held=null,freeWrites=0,paidCalls=0;
const free=createFreeHostingReservation(async(req,fn)=>fn({
  authority:{state:'eligible',offer:'free-v1',...req,billingAccount,planRevision,cutoffAt:'2026-12-16T19:00:00.000Z'},
  ledger:{billingAccount,site:null,periodStartsAt:'2026-12-01T00:00:00.000Z',periodEndsAt:'2027-01-01T00:00:00.000Z',
    encumbered:{buildSeconds:0,releases:0,transferBytes:0,storageBytes:0}},
  estimate:{buildSeconds:8,releases:1,transferBytes:100,storageBytes:100},existing:held,
  persist:async r=>{freeWrites++;return held={state:'covered',reservationId:id(8),...r}}
}),()=>now);
const paid=createExecutionAllowance(async()=>{paidCalls++;throw Error('must never reach paid port')},()=>now);
const receipt=await free(input);assert.equal(receipt.state,'covered');
assert.deepEqual(await free(input),receipt);assert.equal(freeWrites,1);
assert.equal((await paid('reserve',{serviceId:'cloud.deployment',scope,operationId})).state,'not-applicable');
assert.equal((await paid('settle',{serviceId:'cloud.deployment',scope,operationId})).state,'not-applicable');
assert.equal((await paid('reserve',{serviceId:'cloud.repository-binding',scope,operationId})).state,'not-applicable');
assert.equal(paidCalls,0);
console.log(JSON.stringify({fixtureOnly:true,catalogRevision:commercialCatalog.revision,incumbentServices:c.services.length,bundleCases:4,
  originalAccountCoverageCases:7,mismatchedMeterDeclarationCases:3,paidFixtureReservationWrites:paidWrites,freeReservationWrites:freeWrites,paidPortCalls:paidCalls,hostingReleaseUnits:held.amounts.releases}));
