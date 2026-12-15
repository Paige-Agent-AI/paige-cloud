-- Candidate for the original Cloud Knowledge completion seam at 79e2f303.
-- Keep the existing Work transition and the single append-only Rail writer.
BEGIN;
SET LOCAL lock_timeout = '3s';

DO $qualification$
DECLARE
  target regprocedure := 'public.complete_knowledge_extraction(uuid,text,integer,integer,text,text,jsonb)'::regprocedure;
  original_body text;
  routine_definition text;
  routine_metadata jsonb;
  declaration constant text := 'result jsonb; stamped jsonb;';
  original_receipt constant text := $original$
 BEGIN
  PERFORM public.record_capability_run(w.tenant_id,w.initiating_user_id,'knowledge_extract','capability_succeeded',w.id,NULL::text,NULL::text,NULL::uuid,NULL::text,jsonb_build_object('document_id',d.id,'revision',d.revision,'phase','awaiting_review'));
 EXCEPTION WHEN OTHERS THEN outcome:='capability_completed_unrecorded'; END;
 result:=jsonb_build_object('verified_readback',true,'document_id',d.id,'revision',d.revision,'work_id',w.id,'phase','awaiting_review','outcome',outcome);
$original$;
  attempt_receipt constant text := $replacement$
 IF d.extraction_source_binding IS NULL AND _evidence IS NULL THEN
  receipt_detail := jsonb_build_object('document_id',d.id,'revision',d.revision,
    'phase','awaiting_review','result_sha256',_hash);
  BEGIN
   PERFORM public.record_capability_run(w.tenant_id,w.initiating_user_id,
     'knowledge_extract','capability_succeeded',w.id,NULL::text,
     w.id::text||':'||w.dispatch_started_attempt::text,NULL::uuid,NULL::text,receipt_detail);
   SELECT e.id INTO STRICT receipt_id FROM public.paige_workspace_events e
    WHERE e.tenant_id=w.tenant_id AND e.actor_id=w.initiating_user_id
      AND e.source_kind='capability_run' AND e.source_id=w.id AND e.source_revision=0
      AND e.outcome='capability_succeeded' AND e.capability_key='knowledge_extract'
      AND e.job_attempt_id=w.id::text||':'||w.dispatch_started_attempt::text
      AND e.detail=receipt_detail;
  EXCEPTION WHEN OTHERS THEN
   receipt_id:=NULL;
   outcome:='capability_completed_unrecorded';
  END;
 ELSE
  BEGIN
   PERFORM public.record_capability_run(w.tenant_id,w.initiating_user_id,'knowledge_extract','capability_succeeded',w.id,NULL::text,NULL::text,NULL::uuid,NULL::text,jsonb_build_object('document_id',d.id,'revision',d.revision,'phase','awaiting_review'));
  EXCEPTION WHEN OTHERS THEN outcome:='capability_completed_unrecorded'; END;
 END IF;
 result:=jsonb_build_object('verified_readback',true,'document_id',d.id,'revision',d.revision,'work_id',w.id,'phase','awaiting_review','outcome',outcome);
 IF receipt_id IS NOT NULL THEN
  result:=result||jsonb_build_object('receipt_id',receipt_id,
    'receipt_attempt',w.dispatch_started_attempt,'result_sha256',_hash);
 END IF;
$replacement$;
  updated_body text;
BEGIN
  SELECT p.prosrc,pg_get_functiondef(p.oid),to_jsonb(p)-'prosrc'
   INTO original_body,routine_definition,routine_metadata
   FROM pg_proc p WHERE p.oid=target AND p.proowner='postgres'::regrole
     AND p.prosecdef AND p.provolatile='v' AND p.prorettype='jsonb'::regtype
     AND p.proconfig=ARRAY['search_path=""']::text[]
     AND p.proacl=ARRAY['postgres=X/postgres','service_role=X/postgres']::aclitem[];
  IF md5(original_body) IS DISTINCT FROM '82406858b84b91cd38171709272611df'
    OR length(original_body)-length(replace(original_body,declaration,''))<>length(declaration)
    OR length(original_body)-length(replace(original_body,original_receipt,''))<>length(original_receipt)
    OR length(routine_definition)-length(replace(routine_definition,original_body,''))<>length(original_body)
  THEN RAISE EXCEPTION 'Knowledge completion preimage changed'; END IF;

  updated_body := replace(replace(original_body,declaration,
    declaration||' receipt_id uuid; receipt_detail jsonb;'),original_receipt,attempt_receipt);
  EXECUTE replace(routine_definition,original_body,updated_body);
  IF NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid=target AND p.prosrc=updated_body
    AND to_jsonb(p)-'prosrc'=routine_metadata) THEN
    RAISE EXCEPTION 'Knowledge completion readback changed';
  END IF;
END
$qualification$;

COMMIT;
