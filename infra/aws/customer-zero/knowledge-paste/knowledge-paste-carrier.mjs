import { submitKnowledgeExtraction, runKnowledgeExtraction } from './knowledge-extraction.mjs';

// This internal component is not an HTTP handler or a grant. Accounts/Work
// must supply the existing current-authority native ports; the worker port's
// native start must atomically enforce the same scoped paste admission.
// Never construct these ports from customer-provided IDs or connect generic SQL.
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const isUuid = x => typeof x === 'string' && uuid.test(x);
const isRecord = x => x && typeof x === 'object' && !Array.isArray(x);
const positive = x => Number.isSafeInteger(x) && x > 0;
const denyFile = async () => { throw new Error('file_source_excluded'); };

export async function submitPasteOnly(input, originalCaller, originalSubmitRpc, expectedNativeTenant) {
  // The first Journey accepts a new plain-text source only. Do not admit files,
  // replacing/publishing a document or caller-supplied tenant identity here.
  if (!isRecord(input) || Object.keys(input).sort().join(',') !== 'content,intent_id,title' ||
      !isUuid(expectedNativeTenant) || !originalCaller || typeof originalSubmitRpc?.rpc !== 'function') {
    throw new Error('paste_only_input_required');
  }
  const port = { rpc(name, args) {
    if (name !== 'submit_knowledge_extraction' || args._tenant !== expectedNativeTenant ||
        args._source !== null || args._doc_id !== null || args._expected_revision !== null) {
      throw new Error('paste_only_submit_required');
    }
    return originalSubmitRpc.rpc(name, args);
  } };
  return submitKnowledgeExtraction({ ...input, expected_tenant: expectedNativeTenant, kind: 'paste' },
    originalCaller, port, denyFile);
}

export async function runAdmittedPasteOnly(binding, originalWorkerRpc) {
  // Binding must be produced by original Work/Knowledge, not by this module.
  // Its existence alone grants nothing. The native port must enforce the
  // current grant, lease, scope, Work and attempt inside its dispatch boundary.
  if (!isRecord(binding) || binding.sourceKind !== 'paste' ||
      ![binding.workId,binding.actorId,binding.tenantId,binding.documentId].every(isUuid) ||
      !positive(binding.attempt) || !positive(binding.revision) || typeof originalWorkerRpc?.rpc !== 'function') {
    throw new Error('original_paste_admission_required');
  }
  const target = Object.freeze({ ...binding });
  const verbs = new Set(['start_knowledge_extraction','complete_knowledge_extraction','settle_knowledge_extraction_failure']);
  let startInvoked = false;
  const port = { async rpc(name, args) {
    if (!verbs.has(name) || args._work_id !== target.workId ||
        (name !== 'start_knowledge_extraction' && args._attempt !== target.attempt) ||
        (name === 'complete_knowledge_extraction' && (args._revision !== target.revision || '_evidence' in args))) {
      throw new Error('original_paste_operation_mismatch');
    }
    if (name === 'start_knowledge_extraction') {
      if (startInvoked) throw new Error('original_paste_dispatch_unverified');
      // The native start may commit its dispatch marker before the response
      // arrives. From this boundary onward an exception cannot prove failure.
      startInvoked = true;
    }
    const response = await originalWorkerRpc.rpc(name, args);
    if (response?.error) return response;
    const w = response?.data;
    if (name === 'start_knowledge_extraction' && (w?.work_id !== target.workId ||
        (w.status !== 'blocked' && (w.status !== 'claimed' || w.source !== null ||
        w.actor_id !== target.actorId || w.tenant_id !== target.tenantId ||
        w.document_id !== target.documentId || w.attempt !== target.attempt || w.revision !== target.revision ||
        typeof w.server_key !== 'string' || !w.server_key.trim())))) {
      // A bad acknowledgement is not a second dispatch right. The original
      // Work observer must reconcile it; do not pass data into extraction.
      throw new Error('original_paste_dispatch_unverified');
    }
    // The original Knowledge revision bump is OLD.revision + 1 on completion.
    if (name === 'complete_knowledge_extraction' && (w?.work_id !== target.workId ||
        w.document_id !== target.documentId || !positive(w.revision) || w.revision !== target.revision + 1)) throw new Error('original_paste_completion_unverified');
    return response;
  } };
  let result;
  try {
    result = await runKnowledgeExtraction(port, target.workId, denyFile);
  } catch (error) {
    if (!startInvoked) throw error;
    // No verified start/settlement response: do not retry, claim a failure,
    // or manufacture a settlement from the possibly dispatched attempt.
    // Original Work must reconcile this exact admitted binding before any
    // recovery. Do not expose the raw transport/native exception.
    return { ok:false, status:'outcome_unknown', work_id:target.workId };
  }
  // Never expose raw input, native server keys, arbitrary response fields,
  // or an invented immutable receipt/usage. Read those through original ports.
  if (result.ok === true) return { ok:true, status:'succeeded', work_id:target.workId,
    document_id:result.document_id, revision:result.revision, phase:result.phase,
    verified_readback:result.verified_readback, outcome:result.outcome };
  return { ok:false, status:result.status, work_id:target.workId,
    ...(result.error_code ? {error_code:result.error_code} : {}) };
}
