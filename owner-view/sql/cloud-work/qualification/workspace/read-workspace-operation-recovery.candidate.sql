BEGIN;

DO $preimage$
BEGIN
  IF current_user <> 'paige_native_work_owner' OR pg_is_in_recovery() OR NOT EXISTS (
    SELECT FROM pg_proc p
    WHERE p.oid=to_regprocedure('private.run_workspace_work_admission_v1(text,uuid,uuid,jsonb)')
      AND p.proowner=current_user::regrole AND NOT p.prosecdef
      AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)]
  ) THEN RAISE EXCEPTION 'Original confined Workspace admission required'; END IF;
END
$preimage$;

-- The caller is the original protected recovery adapter. The operation ID selects
-- the existing Work; current Accounts authority determines whether it is readable.
CREATE FUNCTION private.read_workspace_operation_recovery_v1(
  _tenant uuid,_actor uuid,_scope jsonb,_operation_id uuid
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $recovery$
DECLARE
  saved_intent jsonb;
  authorized_work jsonb;
  mark jsonb;
BEGIN
  IF current_user<>'paige_native_work_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_tenant,_actor,_scope,_operation_id)<>4
    OR jsonb_typeof(_scope) IS DISTINCT FROM 'object'
    OR pg_column_size(_scope)>512
    OR _scope-ARRAY['organization','project','application','environment']<>'{}'::jsonb
    OR _scope->'organization' IS DISTINCT FROM to_jsonb(_tenant)
  THEN RETURN NULL; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('workspace_operation:'||_tenant||':'||_operation_id,0));
  BEGIN
    SELECT w.authority_context->'workspaceIntent' INTO STRICT saved_intent
    FROM public.paige_durable_work w
    WHERE (w.tenant_id,w.intent_id,w.work_kind,w.capability_key)=
      (_tenant,_operation_id,'workspace_operation','cloud.workspace_operation');
  EXCEPTION WHEN no_data_found OR too_many_rows THEN RETURN NULL;
  END;

  IF saved_intent->'scope' IS DISTINCT FROM _scope
    OR saved_intent->'operationId' IS DISTINCT FROM to_jsonb(_operation_id)
  THEN RETURN NULL; END IF;

  authorized_work := private.run_workspace_work_admission_v1('read',_tenant,_actor,saved_intent);
  IF authorized_work->>'state' IS DISTINCT FROM 'found' THEN RETURN NULL; END IF;
  mark := authorized_work->'work';
  RETURN jsonb_build_object('scope',_scope,'operationId',_operation_id,'workId',mark->'workId',
    'workVersion',mark->'workVersion','workAttempt',mark->'workAttempt');
END
$recovery$;

REVOKE ALL ON FUNCTION private.read_workspace_operation_recovery_v1(uuid,uuid,jsonb,uuid)
  FROM PUBLIC,anon,authenticated,service_role,paige_cloud_account_runtime;

DO $acl$
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_proc p
    WHERE p.oid='private.read_workspace_operation_recovery_v1(uuid,uuid,jsonb,uuid)'::regprocedure
      AND p.proowner=current_user::regrole AND NOT p.prosecdef
      AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)]
  ) THEN RAISE EXCEPTION 'Workspace recovery requires owner-only ACLs'; END IF;
END
$acl$;

COMMIT;
