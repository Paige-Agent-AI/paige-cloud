-- Native Work composition for the protected production website publisher.
-- The executor and staged receipt ports are the reviewed client contract; this
-- file restores the missing Work-owned dispatcher and its two read entries.
-- Only the confined publish login may call them, and every state transition is
-- still decided by the original Accounts reservation, Trust evidence and the
-- original Work claim.
CREATE FUNCTION private.read_github_production_website_publisher_job_v1(
  _tenant uuid,_project text,_app text,_operation uuid,_work uuid
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $job$
DECLARE
  state jsonb;
BEGIN
  IF current_user<>'paige_native_work_owner' OR session_user<>'paige_cloud_website_publish_runtime'
    OR pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_tenant,_project,_app,_operation,_work)<>5
    OR NOT EXISTS (SELECT FROM pg_roles r WHERE r.rolname=session_user AND r.rolcanlogin
      AND NOT (r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication))
  THEN RETURN NULL; END IF;

  state := private.read_github_production_website_job_v1(_tenant,_project,_app,_operation,_work);
  IF state IS NULL OR (state->>'action' IN ('publish','rollback')) IS DISTINCT FROM true THEN RETURN NULL; END IF;
  RETURN state;
END
$job$;

CREATE FUNCTION private.run_github_production_website_publisher_v1(
  _mode text,_tenant uuid,_project text,_application text,_operation uuid,_work uuid,
  _attempt integer,_arguments jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $publisher$
DECLARE
  work public.paige_durable_work%ROWTYPE;
  target private.github_production_website_targets%ROWTYPE;
  effect private.github_production_website_effects%ROWTYPE;
  context jsonb;
  scope jsonb;
  request jsonb;
  pin jsonb;
  action text;
  actor uuid;
  consequence jsonb;
  selection jsonb;
  supplied jsonb := _arguments->'selection';
  promotion jsonb;
  inventory jsonb;
  retained jsonb;
  prior_selection jsonb;
  evidence jsonb;
  live_revision text;
  live_release text;
  cutoff timestamptz;
  outcome text;
  uid constant text := '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$';
BEGIN
  IF current_user<>'paige_native_work_owner' OR session_user<>'paige_cloud_website_publish_runtime'
    OR pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed'
    OR _mode IS NULL OR _mode NOT IN ('read_publish','read_rollback','current','reserve_stage','read_promotion',
      'read_execution','read_retained','claim','reserve_rollback')
    OR _attempt IS NULL OR _attempt<1
    OR jsonb_typeof(_arguments) IS DISTINCT FROM 'object' OR pg_column_size(_arguments)>16384
    OR NOT EXISTS (SELECT FROM pg_roles r WHERE r.rolname=session_user AND r.rolcanlogin
      AND NOT (r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication))
    OR (SELECT CASE count(*)
      WHEN 0 THEN true
      WHEN 1 THEN bool_and(m.roleid=session_user::regrole
        AND m.member=to_regrole('cloud_migration_admin') AND m.grantor=to_regrole('rdsadmin')
        AND m.admin_option AND NOT (m.set_option OR m.inherit_option)
        AND NOT pg_has_role(m.member,m.roleid,'SET') AND NOT pg_has_role(m.member,m.roleid,'USAGE'))
      ELSE false END FROM pg_auth_members m WHERE session_user::regrole IN (m.member,m.roleid)) IS DISTINCT FROM true
  THEN RETURN NULL; END IF;

  SELECT w.* INTO work FROM public.paige_durable_work w
  WHERE w.tenant_id=_tenant AND w.id=_work AND w.intent_id=_operation
    AND w.work_kind='cloud_github_build' AND w.capability_key='cloud_github_build'
    AND w.attempt_count=_attempt
  FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  context := work.authority_context;
  actor := work.initiating_user_id;
  IF jsonb_typeof(context) IS DISTINCT FROM 'object'
    OR (context->>'tenant_id') IS DISTINCT FROM _tenant::text
    OR (context->>'operation_id') IS DISTINCT FROM _operation::text
    OR (context->>'actor_user_id') IS DISTINCT FROM actor::text
  THEN RETURN NULL; END IF;
  action := CASE WHEN context ? 'githubWebsiteRollback' THEN 'rollback' ELSE 'publish' END;

  SELECT * INTO target FROM private.github_production_website_targets t
  WHERE (t.organization_id,t.project_id,t.application_id)=(_tenant,_project,_application)
  FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  scope := target.provider_target->'scope';
  IF action='publish' THEN
    IF (context->'githubBuild')-ARRAY['bindingId','installationId','repositoryId','ref','commit'] IS DISTINCT FROM scope
      OR context#>>'{githubBuild,ref}' IS DISTINCT FROM target.production_ref THEN RETURN NULL; END IF;
  ELSE
    request := context->'githubWebsiteRollback';
    IF context-ARRAY['tenant_id','actor_user_id','operation_id','githubWebsiteRollback']<>'{}'::jsonb
      OR jsonb_typeof(request) IS DISTINCT FROM 'object' OR request->'scope' IS DISTINCT FROM scope
      OR (request->>'targetReleaseId' ~ uid) IS DISTINCT FROM true
      OR request->>'targetReleaseId' = request->>'expectedReleaseId' THEN RETURN NULL; END IF;
  END IF;

  -- The automatic pin is retained with the finalized run and only narrows what
  -- the original Accounts callback may admit. A missing pin stays on the
  -- reviewed path, where the callback refuses an automatic promotion.
  IF action='publish' THEN
    pin := cloud_accounts.read_github_production_website_publish_pin_for_work_v1(
      _tenant,_operation,actor,_project,_application);
    IF pin IS NOT NULL AND (pin->>'policyRevision') IS DISTINCT FROM target.policy_revision::text
    THEN RETURN NULL; END IF;
  END IF;

  SELECT e.serving->>'servingRevision', e.serving->>'releaseId' INTO live_revision, live_release
  FROM private.github_production_website_effects e
  WHERE e.stack_id=target.provider_target->>'stackId' AND e.serving IS NOT NULL
  ORDER BY e.observed_at DESC LIMIT 1;
  live_revision := coalesce(live_revision,target.incumbent->>'revision');
  live_release := coalesce(live_release,target.incumbent->>'releaseId');

  IF _mode='read_execution' THEN
    SELECT * INTO effect FROM private.github_production_website_effects e
    WHERE (e.work_id,e.attempt)=(_work,_attempt);
    IF FOUND THEN RETURN '{"status":"prior"}'::jsonb; END IF;
    RETURN '{"status":"unclaimed"}'::jsonb;
  END IF;

  IF _mode='read_retained' THEN
    IF supplied IS NULL OR jsonb_typeof(supplied) IS DISTINCT FROM 'object'
      OR supplied->>'workId' IS DISTINCT FROM _work::text
      OR supplied->>'attempt' IS DISTINCT FROM _attempt::text
      OR supplied->>'operationId' IS DISTINCT FROM _operation::text
      OR (supplied->>'releaseId' ~ uid) IS DISTINCT FROM true THEN RETURN NULL; END IF;
    RETURN private.read_github_production_website_retained_release_v1(
      _tenant,_project,_application,(supplied->>'releaseId')::uuid);
  END IF;

  IF action='publish' THEN
    consequence := cloud_accounts.lock_github_production_website_publisher_inputs_v1(
      _tenant,actor,_operation,_work,work.version,_attempt,
      context||CASE WHEN pin IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('githubWebsiteAutomatic',pin) END,
      CASE _mode WHEN 'read_publish' THEN 'read' WHEN 'reserve_stage' THEN 'reserve_stage'
        WHEN 'read_promotion' THEN 'read_promotion' WHEN 'claim' THEN 'claim' ELSE 'current' END);
    IF consequence IS NULL THEN RETURN NULL; END IF;
    selection := jsonb_build_object('operationId',_operation,'workId',_work,'attempt',_attempt,'actor',actor,
      'action','publish','scope',scope,'target',target.provider_target,
      'source',consequence->'source','artifact',consequence->'artifact','limits',consequence->'limits',
      'fromRevision',live_revision,'toRevision',consequence->>'toRevision');
    IF _mode='read_publish' THEN
      RETURN jsonb_build_object('status','current','selection',selection,
        'policyRevision',target.policy_revision::text);
    END IF;
    IF _mode='reserve_stage' THEN
      cutoff := (consequence->>'cutoff')::timestamptz;
      IF (isfinite(cutoff) AND cutoff>clock_timestamp()) IS DISTINCT FROM true THEN RETURN NULL; END IF;
      RETURN jsonb_build_object('status','stage_reserved','cutoff',cutoff);
    END IF;
    IF _mode='read_promotion' THEN
      evidence := consequence->'promotionEvidence';
      IF jsonb_typeof(evidence->'requiredChecks') IS DISTINCT FROM 'array'
        OR jsonb_typeof(evidence->'checks') IS DISTINCT FROM 'array' THEN RETURN NULL; END IF;
      RETURN jsonb_build_object('status','current','operationId',_operation,'workId',_work,'attempt',_attempt,
        'fromRevision',live_revision,'toRevision',consequence->>'toRevision','scope',scope,
        'policyRevision',target.policy_revision::text,
        'mode',CASE WHEN target.automatic THEN 'automatic' ELSE 'manual' END,'paused',target.paused,
        'requiredChecks',evidence->'requiredChecks','checks',evidence->'checks');
    END IF;
    IF _mode IN ('current','claim') THEN
      IF supplied IS DISTINCT FROM selection THEN RETURN NULL; END IF;
      IF _mode='current' THEN
        IF live_revision IS DISTINCT FROM selection->>'fromRevision' THEN RETURN NULL; END IF;
        RETURN '{"status":"current"}'::jsonb;
      END IF;
      IF work.status<>'claimed' OR work.request_payload IS NOT NULL
        OR work.dispatch_started_attempt>=_attempt THEN RETURN NULL; END IF;
      IF (_arguments#>>'{promotion,status}') IS DISTINCT FROM 'ready'
        OR (_arguments#>>'{promotion,policyRevision}') IS DISTINCT FROM target.policy_revision::text
        OR (_arguments->>'changeSetId') IS NULL THEN RETURN NULL; END IF;
      inventory := (cloud_accounts.access_github_production_website_staged_receipt_for_work_v1(
        'read',_tenant,actor,_operation,_work,work.version,_attempt,context,target.provider_target,NULL))->'inventory';
      IF jsonb_typeof(inventory) IS DISTINCT FROM 'array' OR inventory='[]'::jsonb THEN RETURN NULL; END IF;
      cutoff := (consequence->>'cutoff')::timestamptz;
      promotion := jsonb_build_object('policyRevision',target.policy_revision,
        'approvalId',_arguments#>>'{promotion,approvalId}','pauseAutomatic',false);
    END IF;
  ELSE
    consequence := cloud_accounts.lock_github_production_website_rollback_for_work_v1(
      _tenant,actor,_operation,context,target.provider_target,
      CASE _mode WHEN 'reserve_rollback' THEN 'reserve_rollback'
        WHEN 'claim' THEN 'claim' ELSE 'read' END);
    IF consequence IS NULL THEN RETURN NULL; END IF;
    retained := private.read_github_production_website_retained_release_v1(
      _tenant,_project,_application,(request->>'targetReleaseId')::uuid);
    IF retained IS NULL THEN RETURN NULL; END IF;
    SELECT e.selection INTO prior_selection FROM private.github_production_website_effects e
    WHERE e.stack_id=target.provider_target->>'stackId' AND e.serving->>'releaseId'=request->>'targetReleaseId'
      AND e.serving IS NOT NULL
    ORDER BY e.observed_at DESC LIMIT 1;
    IF prior_selection IS NULL THEN RETURN NULL; END IF;
    selection := jsonb_build_object('operationId',_operation,'workId',_work,'attempt',_attempt,'actor',actor,
      'action','rollback','scope',scope,'target',target.provider_target,'releaseId',request->>'targetReleaseId',
      'source',prior_selection->'source','artifact',prior_selection->'artifact','limits',prior_selection->'limits',
      'fromRevision',live_revision,'toRevision',retained->>'revision');
    IF _mode='read_rollback' THEN
      RETURN jsonb_build_object('status','current','selection',selection,
        'policyRevision',target.policy_revision::text);
    END IF;
    IF _mode='reserve_rollback' THEN
      cutoff := (consequence->>'cutoff')::timestamptz;
      IF (isfinite(cutoff) AND cutoff>clock_timestamp()) IS DISTINCT FROM true THEN RETURN NULL; END IF;
      RETURN jsonb_build_object('status','rollback_reserved','cutoff',cutoff);
    END IF;
    IF _mode IN ('current','claim') THEN
      IF supplied IS DISTINCT FROM selection THEN RETURN NULL; END IF;
      IF _mode='current' THEN
        IF live_revision IS DISTINCT FROM selection->>'fromRevision' THEN RETURN NULL; END IF;
        RETURN '{"status":"current"}'::jsonb;
      END IF;
      IF work.status<>'claimed' OR work.request_payload IS NOT NULL
        OR work.dispatch_started_attempt>=_attempt THEN RETURN NULL; END IF;
      inventory := retained->'inventory';
      IF jsonb_typeof(inventory) IS DISTINCT FROM 'array' OR inventory='[]'::jsonb THEN RETURN NULL; END IF;
      cutoff := (consequence->>'cutoff')::timestamptz;
      promotion := jsonb_build_object('policyRevision',target.policy_revision,'pauseAutomatic',true);
    END IF;
  END IF;

  IF (isfinite(cutoff) AND cutoff>clock_timestamp()) IS DISTINCT FROM true THEN RETURN NULL; END IF;
  outcome := private.claim_github_production_website_effect_v1(_work,_attempt,_operation,_tenant,actor,
    work.version,context,selection,inventory,_arguments->>'changeSetId',cutoff,promotion);
  RETURN CASE outcome WHEN 'fresh' THEN jsonb_build_object('status','fresh','cutoff',cutoff)
    WHEN 'prior' THEN '{"status":"prior"}'::jsonb ELSE '{"status":"unavailable"}'::jsonb END;
END
$publisher$;

CREATE FUNCTION private.access_github_production_website_publisher_staged_receipt_v1(
  _mode text,_tenant uuid,_project text,_application text,_operation uuid,_work uuid,_attempt integer,
  _selection jsonb,_versions jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $staged$
DECLARE
  work public.paige_durable_work%ROWTYPE;
  target private.github_production_website_targets%ROWTYPE;
  context jsonb;
  consequence jsonb;
  receipt jsonb;
BEGIN
  IF current_user<>'paige_native_work_owner' OR session_user<>'paige_cloud_website_publish_runtime'
    OR pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed'
    OR _mode NOT IN ('read','record') OR _attempt<1
    OR jsonb_typeof(_selection) IS DISTINCT FROM 'object' OR pg_column_size(_selection)>16384
  THEN RETURN NULL; END IF;

  SELECT w.* INTO work FROM public.paige_durable_work w
  WHERE w.tenant_id=_tenant AND w.id=_work AND w.intent_id=_operation
    AND w.work_kind='cloud_github_build' AND w.capability_key='cloud_github_build'
    AND w.attempt_count=_attempt
  FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  context := work.authority_context;
  IF jsonb_typeof(context) IS DISTINCT FROM 'object' OR context ? 'githubWebsiteRollback'
    OR (context->>'tenant_id') IS DISTINCT FROM _tenant::text
    OR (context->>'operation_id') IS DISTINCT FROM _operation::text
    OR (context->>'actor_user_id') IS DISTINCT FROM work.initiating_user_id::text
  THEN RETURN NULL; END IF;

  SELECT * INTO target FROM private.github_production_website_targets t
  WHERE (t.organization_id,t.project_id,t.application_id)=(_tenant,_project,_application)
  FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  consequence := cloud_accounts.lock_github_production_website_publisher_inputs_v1(
    _tenant,work.initiating_user_id,_operation,_work,work.version,_attempt,context,'current');
  IF consequence IS NULL THEN RETURN NULL; END IF;
  IF (_selection->>'workId') IS DISTINCT FROM _work::text
    OR (_selection->>'attempt') IS DISTINCT FROM _attempt::text
    OR (_selection->>'operationId') IS DISTINCT FROM _operation::text
    OR _selection->'scope' IS DISTINCT FROM target.provider_target->'scope'
    OR _selection->'target' IS DISTINCT FROM target.provider_target
    OR _selection->>'toRevision' IS DISTINCT FROM consequence->>'toRevision'
    OR _selection->>'action' IS DISTINCT FROM 'publish'
  THEN RETURN NULL; END IF;

  receipt := cloud_accounts.access_github_production_website_staged_receipt_for_work_v1(
    _mode,_tenant,work.initiating_user_id,_operation,_work,work.version,_attempt,context,
    target.provider_target,_versions);
  IF receipt IS NULL THEN RETURN NULL; END IF;
  RETURN receipt;
END
$staged$;

REVOKE ALL ON FUNCTION private.read_github_production_website_publisher_job_v1(uuid,text,text,uuid,uuid),
  private.run_github_production_website_publisher_v1(text,uuid,text,text,uuid,uuid,integer,jsonb),
  private.access_github_production_website_publisher_staged_receipt_v1(text,uuid,text,text,uuid,uuid,integer,jsonb,jsonb)
  FROM PUBLIC,anon,authenticated,service_role,paige_cloud_account_runtime;

DO $acl$
BEGIN
  IF current_user<>'paige_native_work_owner' OR pg_is_in_recovery() OR (SELECT count(*) FROM pg_proc p
    JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner JOIN (VALUES
      ('private.read_github_production_website_publisher_job_v1(uuid,text,text,uuid,uuid)'::regprocedure),
      ('private.run_github_production_website_publisher_v1(text,uuid,text,text,uuid,uuid,integer,jsonb)'::regprocedure),
      ('private.access_github_production_website_publisher_staged_receipt_v1(text,uuid,text,text,uuid,uuid,integer,jsonb,jsonb)'::regprocedure)
    ) expected(entry) ON p.oid=expected.entry
    WHERE p.proowner=n.nspowner AND p.proowner=current_user::regrole
      AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND p.prosecdef AND p.provolatile='v' AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
      AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])<>3
  THEN RAISE EXCEPTION 'Original Work publisher composition owner and ACL required'; END IF;
END
$acl$;
