import { readSavedPasteResult } from './knowledge-paste-history.mjs';

// Internal receiving boundary only. The original Accounts/Work transaction owns
// the account-wide fence, effective grants, intent lookup, resource reservation,
// immutable Work and Rail/measurement observations, and durable commit. This
// module is not a ledger, public route, billing action, or execution authority.
const AUTOMATION = 'cloud.event-job';
const AGENT = 'cloud.agent-execution';
const CATALOG_REVISION = '2026-12-16.3';
const limits = Object.freeze({
  [AUTOMATION]: Object.freeze({ completedJobs:5000, workflowActions:50000,
    computeGbMs:5000000, logBytes:500000000, resultBytes:1000000000 }),
  [AGENT]: Object.freeze({ completedWorkItems:500, executionMs:36000000,
    logBytes:500000000, resultBytes:1000000000 })
});
const offerIds = {[AUTOMATION]:'automation',[AGENT]:'agent-execution'};
const meterMap = {
  [AUTOMATION]: {
    completedJobs: { meter:'automation.completedJobs', unit:'count', scale:1 },
    workflowActions: { meter:'automation.workflowActions', unit:'count', scale:1 },
    computeGbMs: { meter:'automation.gbSeconds', unit:'gb-seconds', scale:1000 },
    logBytes: { meter:'automation.logBytes', unit:'bytes', scale:1 },
    resultBytes: { meter:'automation.resultBytes', unit:'bytes', scale:1 }
  },
  [AGENT]: {
    completedWorkItems: { meter:'agents.completedWork', unit:'count', scale:1 },
    executionMs: { meter:'agents.aggregateHours', unit:'hours', scale:3600000 },
    logBytes: { meter:'agents.logBytes', unit:'bytes', scale:1 },
    resultBytes: { meter:'agents.resultBytes', unit:'bytes', scale:1 }
  }
};
const fields = ['organization','project','application','environment'];
const keys = ['operationId','intentId','intentDigest','workId','actorId','tenantId','serviceId','workload'];
const uuid = x => typeof x === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const periodKey = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const validPeriodId = x => typeof x === 'string' && periodKey.exec(x)?.[0] === x;
const sha = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const mark = x => typeof x === 'string' && /^[1-9][0-9]{0,18}$/.test(x) && BigInt(x)<=9223372036854775807n;
const count = x => Number.isSafeInteger(x) && x>=0;
const positive = x => count(x) && x>0;
const record = x => x!==null && typeof x==='object' && !Array.isArray(x);
const slug = x => typeof x==='string' && /^[a-z0-9][a-z0-9-]{0,47}$/.test(x);
const sameScope = (a,b) => record(a) && record(b) && fields.every(k=>a[k]===b[k]);
const sameBinding = (a,b) => record(a) && record(b) && keys.every(k=>a[k]===b[k]) && sameScope(a.scope,b.scope);
const validScope = s => uuid(s?.organization) && fields.slice(1).every(k=>slug(s[k]));
const allowedWorkload = b => b.serviceId===AUTOMATION
  ? ['workflow-job','knowledge-paste'].includes(b.workload)
  : b.serviceId===AGENT && b.workload==='agent-work';
const validBinding = b => record(b) && validScope(b.scope) &&
  ['operationId','intentId','workId','actorId','tenantId'].every(k=>uuid(b[k])) &&
  sha(b.intentDigest) && allowedWorkload(b);
const utc = x => {
  if(typeof x!=='string' || x.length!==24) return NaN;
  const t=Date.parse(x);
  return Number.isFinite(t) && new Date(t).toISOString()===x ? t : NaN;
};
const unavailable = () => ({state:'unavailable'});
const reconcile = () => ({state:'reconciliation-required'});
const meterKeys = id => Object.keys(limits[id]);
const completedKey = id => id===AUTOMATION?'completedJobs':'completedWorkItems';
const executionKey = id => id===AUTOMATION?'computeGbMs':'executionMs';
const validAmounts = (id,a) => record(a) && Object.keys(a).length===meterKeys(id).length &&
  meterKeys(id).every(k=>Object.hasOwn(a,k) && count(a[k]));
const sameAmounts = (id,a,b) => validAmounts(id,a) && validAmounts(id,b) &&
  meterKeys(id).every(k=>a[k]===b[k]);
const freezeBinding = b => Object.freeze({...Object.fromEntries(keys.map(k=>[k,b[k]])),
  scope:Object.freeze(Object.fromEntries(fields.map(k=>[k,b.scope[k]])))});
const freezeAmounts = (id,a) => Object.freeze(Object.fromEntries(meterKeys(id).map(k=>[k,a[k]])));

// Consume the original scoped commercial account reader's includedOfferIds
// and exact catalog limits (Accounts #161 revision 2026-12-16.3). Its expanded
// baseline/overlap semantics are authoritative, not names or purchase input.
// The same-primary authority must supply this result; it is NOT a public DTO
// that can be replayed as an execution grant.
export function executionCoverage(catalog, scope, account) {
  if(catalog?.schema!=='paige.cloud.environment-service-catalog.v1' || catalog.catalogVersion!==1 ||
      !validScope(scope) || !sameScope(catalog.scope,scope) || !Array.isArray(catalog.services) ||
      !catalog.services.every(x=>record(x) && typeof x.id==='string') ||
      new Set(catalog.services.map(x=>x.id)).size!==catalog.services.length ||
      ![AUTOMATION,AGENT].every(id=>catalog.services.some(s=>s.id===id && s.family==='intelligence-automation')) ||
      account?.schema!=='paige.cloud.commercial-account.v1'||account.catalogRevision!==CATALOG_REVISION||
      account.state!=='authorized'||!sameScope(account.scope,scope)||!uuid(account.billingAccountId)||
      !Array.isArray(account.includedOfferIds)||account.includedOfferIds.some(x=>typeof x!=='string')||
      new Set(account.includedOfferIds).size!==account.includedOfferIds.length||!Array.isArray(account.balances)||
      account.balances.some(x=>!record(x)||typeof x.meter!=='string')||
      new Set(account.balances.map(x=>x.meter)).size!==account.balances.length) return null;
  const included=new Set(account.includedOfferIds);
  if(included.has('automation-agents')&&(!included.has(offerIds[AUTOMATION])||!included.has(offerIds[AGENT])))return null;
  const result={};
  for(const id of [AUTOMATION,AGENT]){
    result[id]=null;
    if(!included.has(offerIds[id])) continue;
    for(const k of meterKeys(id)){
      const {meter,unit,scale}=meterMap[id][k], row=account.balances.find(x=>x.meter===meter);
      if(row?.unit!==unit||row.timing!=='month'||!count(row.limit)||row.limit*scale!==limits[id][k])return null;
    }
    if(id===AGENT){
      const concurrent=account.balances.find(x=>x.meter==='agents.concurrent');
      if(concurrent?.unit!=='count'||concurrent.timing!=='capacity'||concurrent.limit!==1)return null;
    }
    result[id]=limits[id];
  }
  return result;
}

// Account reader currently exposes whole GB-seconds and aggregate hours;
// original locked ledger additionally must supply exact integer subunits.
// Never round a customer into eligibility: take the smaller verified bound.
function remainingAccountUnits(account,id){
  const result={};
  for(const k of meterKeys(id)){
    const {meter,scale}=meterMap[id][k],row=account.balances.find(x=>x.meter===meter);
    if(!count(row?.used)||!count(row.held)||!count(row.used+row.held)||
      !count(row.remaining)||row.remaining!==Math.max(0,row.limit-row.used-row.held)||
      !count(row.remaining*scale))return null;
    result[k]=row.remaining*scale;
  }
  if(id===AGENT){
    const row=account.balances.find(x=>x.meter==='agents.concurrent');
    if(!count(row?.used)||!count(row.held)||!count(row.used+row.held)||!count(row.remaining)||
       row.remaining!==Math.max(0,1-row.used-row.held))return null;
    result.agentSlots=row.remaining;
  }
  return result;
}

const sameHold = (a,b,id) => record(a) && record(b) && sameBinding(a.binding,b.binding) &&
  a.billingAccount===b.billingAccount && a.planRevision===b.planRevision &&
  a.catalogRevision===b.catalogRevision &&
  a.periodId===b.periodId && a.validUntil===b.validUntil &&
  uuid(a.reservationId) && uuid(b.reservationId) && a.reservationId===b.reservationId &&
  sameAmounts(id,a.amounts,b.amounts) &&
  a.agentSlots===b.agentSlots && a.vcpuMilli===b.vcpuMilli && a.memoryBytes===b.memoryBytes;
const validHold = (h,b,a,id) => record(h) && sameBinding(h.binding,b) &&
  h.billingAccount===a.billingAccount && h.planRevision===a.planRevision &&
  h.catalogRevision===CATALOG_REVISION &&
  h.periodId===a.periodId && uuid(h.reservationId) && Number.isFinite(utc(h.validUntil)) &&
  validAmounts(id,h.amounts) && h.amounts[completedKey(id)]===1 &&
  positive(h.amounts[executionKey(id)]) &&
  meterKeys(id).every(k=>h.amounts[k]<=limits[id][k]) &&
  (id===AGENT ? h.agentSlots===1 && positive(h.vcpuMilli) && h.vcpuMilli<=1000 &&
    positive(h.memoryBytes) && h.memoryBytes<=2000000000 :
    h.agentSlots===0 && h.vcpuMilli===null && h.memoryBytes===null);
const settled = s => Object.freeze({state:'settled',reservationId:s.reservationId,
  receiptId:s.settlement.receiptId,usageReceiptId:s.settlement.usageReceiptId});
const validSettlement = (id,s,h) => record(s) && uuid(s.receiptId) && uuid(s.usageReceiptId) &&
  mark(s.workVersion) && positive(s.attempt) && s.attempt<=25 && sha(s.resultSha256) &&
  validAmounts(id,s.amounts) && s.amounts[completedKey(id)]===1 &&
  positive(s.amounts[executionKey(id)]) &&
  meterKeys(id).every(k=>s.amounts[k]<=h.amounts[k]);
const sameSettlement = (id,a,b) => record(a) && record(b) &&
  ['receiptId','usageReceiptId','workVersion','attempt','resultSha256'].every(k=>a[k]===b[k]) &&
  sameAmounts(id,a.amounts,b.amounts);

// The settlement input is a joined, original Work/Rail + operation-wide meter
// projection, under the original trusted settlement role (not customer read
// authority). For Journey 01 consume the exact pinned historical receipt
// receiver as well. A fabricated or legacy unlinked receipt cannot settle.
async function readSettlement(id,b,h,observation,isCurrent) {
  const w=observation?.work, m=observation?.measurement;
  if(!record(w)||!record(m)||!sameBinding(w.binding,b)||!sameBinding(m.binding,b)||
      w.outcome!=='succeeded'||w.receiptState!=='verified'||!uuid(w.receiptId)||
      !mark(w.workVersion)||!positive(w.attempt)||w.attempt>25||!sha(w.resultSha256)||
      m.reservationId!==h.reservationId||m.billingAccount!==h.billingAccount||
      m.planRevision!==h.planRevision||m.periodId!==h.periodId||m.catalogRevision!==h.catalogRevision||
      m.terminalReceiptId!==w.receiptId||m.workVersion!==w.workVersion||m.attempt!==w.attempt||
      m.state!=='measured'||m.basis!=='original-operation-total'||!uuid(m.usageReceiptId)) return null;
  if(b.workload==='knowledge-paste'){
    const p=observation.pasteBinding;
    if(!p||!sameScope(p.scope,b.scope)||!['operationId','workId','actorId','tenantId'].every(k=>p[k]===b[k])||
      p.workVersion!==w.workVersion||p.attempt!==w.attempt||p.sourceKind!=='paste') return null;
    // Snapshot response is from the SAME original authorized joined read, not
    // a second RPC or caller-supplied historical data. Do not return content.
    const saved=await readSavedPasteResult(p,async ()=>observation.pasteJointResult,isCurrent);
    if(saved.status!=='succeeded'||saved.receipt.state!=='verified'||saved.receipt.receiptId!==w.receiptId||
      !count(m.amounts?.resultBytes)||m.amounts.resultBytes<new TextEncoder().encode(saved.result.content).length||
      observation.pasteJointResult?.terminal_outcome?.result_sha256!==w.resultSha256) return null;
  }
  const s={receiptId:w.receiptId,usageReceiptId:m.usageReceiptId,workVersion:w.workVersion,
    attempt:w.attempt,resultSha256:w.resultSha256,amounts:m.amounts};
  return validSettlement(id,s,h)?Object.freeze({...s,amounts:freezeAmounts(id,s.amounts)}):null;
}

// withLockedOriginal must acquire the original account-wide fence plus original
// Work/intent/receipt locks and return only after the joint transaction commits.
// Find existing by billing account AND original intent/operation (including a
// conflicting changed operation); never reserve a replacement on lost ack.
// persist accepts one reserve or settle transition on that same transaction.
// At cutoff a committed hold remains attributable; no automatic release/retry.
export function createExecutionAllowance(withLockedOriginal,clock=Date.now){
  return async (command,selection)=>{
    // Ordinary hosting, Preview, inference and unknown routes never enter this
    // allowance path. Scope/classification is additionally checked by original authority.
    if(![AUTOMATION,AGENT].includes(selection?.serviceId)) return {state:'not-applicable'};
    if(!['reserve','settle'].includes(command)||!validBinding(selection)) return unavailable();
    if(typeof withLockedOriginal!=='function') return unavailable();
    const b=freezeBinding(selection),id=b.serviceId;
    let verified=null, deadline=NaN;
    try{
      const result=await withLockedOriginal({command,binding:b},async snap=>{
        const a=snap?.authority;
        if(a?.state==='denied') return {state:'denied'};
        if(a?.state!==(command==='reserve'?'eligible':'settlement-authorized')||
          !sameBinding(a.binding,b)||![a.billingAccount,a.planRevision].every(uuid)||!validPeriodId(a.periodId)||
          a.catalogRevision!==CATALOG_REVISION||
          typeof snap.isCurrent!=='function'||snap.isCurrent()!==true) return unavailable();
        deadline=utc(a.cutoffAt);
        if(!(deadline>clock())) return unavailable();
        const existing=snap.existing;
        if(existing!==null && !validHold(existing,b,a,id)) return {state:'conflict'};
        if(command==='settle'){
          if(existing===null||!['held','settled'].includes(existing.state)) return reconcile();
          const s=await readSettlement(id,b,existing,snap.observation,snap.isCurrent);
          if(!s||snap.isCurrent()!==true||!(deadline>clock())) return reconcile();
          if(existing.state==='settled'){
            if(!validSettlement(id,existing.settlement,existing)||!sameSettlement(id,existing.settlement,s)) return reconcile();
            return verified=settled(existing);
          }
          if(typeof snap.persist!=='function') return unavailable();
          const committed=await snap.persist(Object.freeze({kind:'settle',reservationId:existing.reservationId,
            binding:b,record:Object.freeze({...existing,state:'settled',settlement:s})}));
          if(snap.isCurrent()!==true||committed?.state!=='settled'||!sameHold(committed,existing,id)||
              !sameSettlement(id,committed.settlement,s)) return reconcile();
          return verified=settled(committed);
        }

        const account=snap.commercialAccount;
        const coverage=executionCoverage(snap.catalog,b.scope,account);
        if(!coverage) return unavailable();
        if(!coverage[id]) return {state:'not-entitled'};
        const ledger=snap.ledger, period=account.period;
        if(ledger?.billingAccount!==a.billingAccount||ledger.periodId!==a.periodId||
            account.billingAccountId!==a.billingAccount||period?.id!==a.periodId||
            period.startsAt!==ledger.periodStartsAt||period.endsAt!==ledger.periodEndsAt||
            ![AUTOMATION,AGENT].every(service=>validAmounts(service,ledger.encumbered?.[service]))||
            !count(ledger.agentActiveSlots)) return unavailable();
        const start=utc(period.startsAt), end=utc(period.endsAt), verifiedUntil=utc(period.verifiedUntil);
        if(!(verifiedUntil<=end)) return unavailable();
        deadline=Math.min(deadline,verifiedUntil);
        if(!(start<=clock()&&deadline>clock())) return unavailable();
        if(existing!==null){
          if(existing.state==='settled') return {state:'already-settled'};
          if(existing.state!=='held'||!(utc(existing.validUntil)>clock())) return reconcile();
          deadline=Math.min(deadline,utc(existing.validUntil));
          return verified=Object.freeze({state:'held',reservationId:existing.reservationId,validUntil:new Date(deadline).toISOString()});
        }
        const remaining=remainingAccountUnits(account,id);
        if(!remaining)return unavailable();
        const estimate=snap.estimate;
        if(!validAmounts(id,estimate?.amounts)||estimate.amounts[completedKey(id)]!==1||
           !positive(estimate.amounts[executionKey(id)])||
           typeof snap.persist!=='function') return unavailable();
        const exceeded=meterKeys(id).find(k=>estimate.amounts[k]>Math.min(remaining[k],coverage[id][k]-ledger.encumbered[id][k]));
        if(exceeded) return {state:'exhausted',meter:exceeded};
        const agent=id===AGENT;
        if(agent&&(ledger.agentActiveSlots>=1||remaining.agentSlots<1)) return {state:'exhausted',meter:'concurrentExecution'};
        if(agent&&(!positive(estimate.vcpuMilli)||estimate.vcpuMilli>1000||
          !positive(estimate.memoryBytes)||estimate.memoryBytes>2000000000)) return {state:'exhausted',meter:'resourceProfile'};
        if(snap.isCurrent()!==true||!(deadline>clock())) return unavailable();
        const hold=Object.freeze({binding:b,billingAccount:a.billingAccount,planRevision:a.planRevision,
          catalogRevision:CATALOG_REVISION,periodId:a.periodId,validUntil:new Date(deadline).toISOString(),amounts:freezeAmounts(id,estimate.amounts),
          agentSlots:agent?1:0,vcpuMilli:agent?estimate.vcpuMilli:null,memoryBytes:agent?estimate.memoryBytes:null});
        const committed=await snap.persist(Object.freeze({kind:'reserve',binding:b,record:hold}));
        if(snap.isCurrent()!==true||committed?.state!=='held'||!uuid(committed.reservationId)||
           !sameHold(committed,{...hold,reservationId:committed.reservationId},id)) return unavailable();
        return verified=Object.freeze({state:'held',reservationId:committed.reservationId,validUntil:hold.validUntil});
      });
      if(!verified) return ['denied','conflict','not-entitled','exhausted','reconciliation-required','already-settled','unavailable'].includes(result?.state)?result:unavailable();
      // No positive authority after delayed acknowledgment or if outer result
      // is not exactly the verified original receipt. Do not repeat write.
      if(!(deadline>clock())||!record(result)||Object.keys(result).length!==Object.keys(verified).length||
         Object.keys(verified).some(k=>result[k]!==verified[k])) return unavailable();
      return verified;
    }catch{return unavailable();}
  };
}

