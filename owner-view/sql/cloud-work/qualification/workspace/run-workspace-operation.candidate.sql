BEGIN;
DO $preimage$
BEGIN
  IF current_user <> 'paige_native_work_owner' OR pg_is_in_recovery() OR NOT EXISTS (
    SELECT FROM pg_class c JOIN pg_roles r ON r.oid=c.relowner
    WHERE c.oid='public.paige_durable_work'::regclass AND c.relowner=current_user::regrole
      AND c.relrowsecurity AND c.relforcerowsecurity AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
  ) THEN RAISE EXCEPTION 'Original confined Work owner required'; END IF;
END
$preimage$;

CREATE POLICY native_workspace_work_read ON public.paige_durable_work FOR SELECT TO paige_native_work_owner
  USING (work_kind='workspace_operation' AND capability_key='cloud.workspace_operation');
CREATE POLICY native_workspace_work_insert ON public.paige_durable_work FOR INSERT TO paige_native_work_owner
  WITH CHECK (work_kind='workspace_operation' AND capability_key='cloud.workspace_operation' AND thread_id IS NULL
    AND authority_context->>'tenant_id'=tenant_id::text AND authority_context->>'actor_user_id'=initiating_user_id::text
    AND authority_context#>>'{workspaceIntent,scope,organization}'=tenant_id::text
    AND authority_context#>>'{workspaceIntent,operationId}'=intent_id::text
    AND scope_epoch='workspace-operation:'||(authority_context#>>'{workspaceIntent,workspaceId}'));
CREATE POLICY native_workspace_work_update ON public.paige_durable_work FOR UPDATE TO paige_native_work_owner
  USING (work_kind='workspace_operation' AND capability_key='cloud.workspace_operation')
  WITH CHECK (work_kind='workspace_operation' AND capability_key='cloud.workspace_operation');

CREATE FUNCTION private.run_workspace_work_admission_v1(_phase text,_tenant uuid,_actor uuid,_intent jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $workspace$
DECLARE
  operation_id uuid;
  action text;
  scope jsonb;
  epoch text;
  context jsonb;
  w public.paige_durable_work%ROWTYPE;
  authority jsonb;
  plan jsonb;
  mark jsonb;
  read_until timestamptz;
  allow_until timestamptz;
  resource_until timestamptz;
  cutoff timestamptz;
  created record;
  uuid_re constant text := '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$';
  slug_re constant text := '^[a-z0-9][a-z0-9-]{0,63}$';
BEGIN
  IF current_user<>'paige_native_work_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_phase,_tenant,_actor,_intent)<>4 OR _phase NOT IN ('read','claim')
    OR jsonb_typeof(_intent) IS DISTINCT FROM 'object' OR pg_column_size(_intent)>2048
    OR _intent-ARRAY['scope','action','operationId','workspaceId','expectedVersion']<>'{}'::jsonb
    OR NOT EXISTS (SELECT FROM pg_namespace WHERE nspname='cloud_accounts' AND has_schema_privilege(oid,'USAGE'))
  THEN RETURN NULL; END IF;
  scope := _intent->'scope';
  action := _intent->>'action';
  IF jsonb_typeof(scope) IS DISTINCT FROM 'object'
    OR scope-ARRAY['organization','project','application','environment']<>'{}'::jsonb
    OR scope->'organization' IS DISTINCT FROM to_jsonb(_tenant)
    OR (SELECT count(*) FROM jsonb_each(scope) WHERE jsonb_typeof(value)='string')<>4
    OR (scope->>'project' ~ slug_re AND scope->>'application' ~ slug_re AND scope->>'environment' ~ slug_re
      AND _intent->>'operationId' ~ uuid_re AND _intent->>'workspaceId' ~ uuid_re
      AND action IN ('create','resume','stop','terminate')) IS DISTINCT FROM true
    OR jsonb_typeof(_intent->'expectedVersion') IS DISTINCT FROM 'number'
    OR (CASE WHEN action='create' THEN _intent->>'expectedVersion'='0'
        ELSE _intent->>'expectedVersion' ~ '^[1-9][0-9]{0,15}$' END) IS DISTINCT FROM true
  THEN RETURN NULL; END IF;
  IF (_intent->>'expectedVersion')::bigint>9007199254740991 THEN RETURN NULL; END IF;

  IF NOT EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid=to_regprocedure('cloud_accounts.lock_workspace_work_authority_v1(text,uuid,uuid,jsonb)')
      AND p.proowner=n.nspowner AND r.rolname='paige_cloud_accounts_owner'
      AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls) AND p.prokind='f' AND p.prosecdef
      AND p.provolatile='v' AND NOT p.proretset AND p.prorettype='jsonb'::regtype AND has_function_privilege(p.oid,'EXECUTE')
      AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE a.grantee NOT IN (p.proowner,current_user::regrole) OR a.grantor<>p.proowner OR a.is_grantable)
  ) THEN RETURN NULL; END IF;

  operation_id := (_intent->>'operationId')::uuid;
  epoch := 'workspace-operation:'||(_intent->>'workspaceId');
  PERFORM pg_advisory_xact_lock(hashtextextended('workspace_operation:'||_tenant||':'||operation_id,0));
  IF private.lock_github_standing_native_identity_v1(_tenant,_actor) IS DISTINCT FROM true THEN RETURN NULL; END IF;
  authority := cloud_accounts.lock_workspace_work_authority_v1('read',_tenant,_actor,_intent);
  IF jsonb_typeof(authority) IS DISTINCT FROM 'object' OR authority-ARRAY['cutoff']<>'{}'::jsonb
    OR pg_input_is_valid(authority->>'cutoff','timestamptz') IS DISTINCT FROM true THEN RETURN NULL; END IF;
  read_until := (authority->>'cutoff')::timestamptz;
  IF NOT isfinite(read_until) OR read_until<=clock_timestamp() THEN RETURN NULL; END IF;

  BEGIN
    SELECT t.* INTO STRICT w FROM public.paige_durable_work t
    WHERE (t.tenant_id,t.intent_id,t.work_kind,t.capability_key)=(_tenant,operation_id,'workspace_operation','cloud.workspace_operation')
    FOR UPDATE;
  EXCEPTION WHEN no_data_found THEN NULL;
    WHEN too_many_rows THEN RETURN NULL;
  END;
  IF read_until<=clock_timestamp() THEN RETURN NULL; END IF;
  context := jsonb_build_object('tenant_id',_tenant,'actor_user_id',_actor,'workspaceIntent',_intent);
  IF w.id IS NOT NULL THEN
    IF w.initiating_user_id IS DISTINCT FROM _actor OR w.scope_epoch IS DISTINCT FROM epoch
      OR w.authority_context-'workspacePlan' IS DISTINCT FROM context THEN RETURN NULL; END IF;
    mark := w.request_payload->'workspaceMark';
    IF jsonb_typeof(mark) IS DISTINCT FROM 'object' OR mark-ARRAY['workId','workVersion','workAttempt']<>'{}'::jsonb
      OR w.request_payload IS DISTINCT FROM jsonb_build_object('workspaceMark',mark)
      OR mark->'workId' IS DISTINCT FROM to_jsonb(w.id) OR mark->'workAttempt' IS DISTINCT FROM to_jsonb(w.attempt_count)
      OR w.dispatch_started_attempt<>w.attempt_count OR jsonb_typeof(mark->'workVersion') IS DISTINCT FROM 'string'
      OR (mark->>'workVersion' ~ '^[1-9][0-9]{0,18}$') IS DISTINCT FROM true
      OR pg_input_is_valid(mark->>'workVersion','bigint') IS DISTINCT FROM true THEN RETURN NULL; END IF;
    IF (mark->>'workVersion')::bigint>w.version THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('state','found','intent',_intent,'work',mark||jsonb_build_object('status',
      CASE WHEN w.status IN ('succeeded','failed','cancelled') THEN 'settled' ELSE 'accepted' END));
  END IF;
  IF _phase='read' THEN RETURN '{"state":"absent"}'::jsonb; END IF;

  -- The original Accounts/Compute port reserves the exact resource incarnation under its lifecycle lock.
  authority := cloud_accounts.lock_workspace_work_authority_v1('claim',_tenant,_actor,_intent);
  IF authority IS NULL THEN RETURN NULL; END IF;
  plan := authority->'plan';
  IF jsonb_typeof(authority) IS DISTINCT FROM 'object' OR authority-ARRAY['cutoff','plan']<>'{}'::jsonb
    OR pg_input_is_valid(authority->>'cutoff','timestamptz') IS DISTINCT FROM true
    OR jsonb_typeof(plan) IS DISTINCT FROM 'object' OR pg_column_size(plan)>1024
    OR plan-ARRAY['carrierId','incarnation','profileSha256','resourceUntil']<>'{}'::jsonb
    OR (SELECT count(*) FROM jsonb_each(plan) WHERE jsonb_typeof(value)='string')<>4
    OR (plan->>'carrierId' ~ uuid_re AND plan->>'incarnation' ~ uuid_re
      AND plan->>'profileSha256' ~ '^[a-f0-9]{64}$') IS DISTINCT FROM true
    OR pg_input_is_valid(plan->>'resourceUntil','timestamptz') IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Workspace reservation preimage invalid' USING ERRCODE='42501'; END IF;
  allow_until := (authority->>'cutoff')::timestamptz;
  resource_until := (plan->>'resourceUntil')::timestamptz;
  IF NOT isfinite(allow_until) OR NOT isfinite(resource_until)
  THEN RAISE EXCEPTION 'Workspace reservation cutoff invalid' USING ERRCODE='42501'; END IF;
  cutoff := least(read_until,allow_until);
  IF action IN ('create','resume') THEN cutoff := least(cutoff,resource_until); END IF;
  IF cutoff<=clock_timestamp() THEN RAISE EXCEPTION 'Workspace reservation expired' USING ERRCODE='42501'; END IF;

  SELECT * INTO STRICT created FROM public.create_paige_durable_work(_tenant,_actor,operation_id,NULL,
    'cloud.workspace_operation','workspace_operation',context||jsonb_build_object('workspacePlan',plan),epoch,3600,1);
  IF created.resumed_existing THEN RAISE EXCEPTION 'Workspace Work already existed' USING ERRCODE='42501'; END IF;
  SELECT t.* INTO STRICT w FROM public.paige_durable_work t WHERE t.id=created.work_id FOR UPDATE;
  cutoff := least(cutoff,w.lease_until);
  mark := jsonb_build_object('workId',w.id,'workVersion',(w.version+1)::text,'workAttempt',w.attempt_count);
  UPDATE public.paige_durable_work SET request_payload=jsonb_build_object('workspaceMark',mark),
    dispatch_started_attempt=w.attempt_count,version=w.version+1,lease_until=cutoff,
    heartbeat_at=clock_timestamp(),updated_at=clock_timestamp()
  WHERE id=w.id AND status='claimed' AND version=w.version AND request_payload IS NULL
    AND dispatch_started_attempt=0 AND attempt_count=1 AND cutoff>clock_timestamp();
  IF NOT FOUND OR cutoff<=clock_timestamp() THEN RAISE EXCEPTION 'Workspace mark expired' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('state','fresh','intent',_intent,'work',mark||'{"status":"accepted"}'::jsonb,
    'plan',plan,'cutoff',cutoff);
END
$workspace$;

REVOKE ALL ON FUNCTION private.run_workspace_work_admission_v1(text,uuid,uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role,paige_cloud_account_runtime;
DO $acl$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid='private.run_workspace_work_admission_v1(text,uuid,uuid,jsonb)'::regprocedure
    AND p.proowner=current_user::regrole AND NOT p.prosecdef
    AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])
  THEN RAISE EXCEPTION 'Workspace Work requires owner-only ACLs'; END IF;
END
$acl$;
COMMIT;
