-- Install as the original Work owner. No runtime grants are made here.
-- The launch writer is called inside the exact Work/Trust/funding transaction.
DO $owner$
BEGIN
  IF current_user <> 'paige_native_work_owner' OR pg_is_in_recovery()
    OR NOT EXISTS (SELECT FROM pg_class c JOIN pg_roles r ON r.oid=c.relowner
      WHERE c.oid='public.paige_durable_work'::regclass AND c.relowner=current_user::regrole
        AND c.relrowsecurity AND c.relforcerowsecurity AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls))
  THEN RAISE EXCEPTION 'Original confined Work owner required'; END IF;
END
$owner$;

-- A protected registry import binds the existing HTTPS host and its verified
-- incumbent release before customer publishing is eligible. Each provider
-- resource has one owner. The customer request never supplies this binding.
CREATE TABLE private.github_production_website_targets (
  organization_id uuid NOT NULL,
  project_id text NOT NULL,
  application_id text NOT NULL,
  provider_target jsonb NOT NULL,
  production_ref text NOT NULL CHECK (production_ref ~ '^refs/heads/[^[:space:][:cntrl:]]+$'),
  policy_revision uuid NOT NULL,
  automatic boolean NOT NULL,
  paused boolean NOT NULL DEFAULT false,
  incumbent jsonb NOT NULL,
  PRIMARY KEY (organization_id,project_id,application_id),
  CHECK (provider_target->'scope' IS NOT DISTINCT FROM jsonb_build_object('organization',organization_id,
    'project',project_id,'application',application_id,'environment','production')),
  CHECK (provider_target ?& ARRAY['stackId','hostname','distributionId']),
  CHECK (incumbent ?& ARRAY['releaseId','commit','revision','workId'])
);
CREATE UNIQUE INDEX github_production_website_target_stack
  ON private.github_production_website_targets((provider_target->>'stackId'));
CREATE UNIQUE INDEX github_production_website_target_distribution
  ON private.github_production_website_targets((provider_target->>'distributionId'));
CREATE UNIQUE INDEX github_production_website_target_hostname
  ON private.github_production_website_targets((provider_target->>'hostname'));

CREATE TABLE private.github_production_website_effects (
  work_id uuid NOT NULL REFERENCES public.paige_durable_work(id),
  attempt integer NOT NULL CHECK (attempt > 0),
  operation_id uuid NOT NULL UNIQUE,
  stack_id text NOT NULL,
  selection jsonb NOT NULL,
  inventory jsonb NOT NULL,
  change_set_id text NOT NULL UNIQUE,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  serving jsonb,
  observed_at timestamptz,
  PRIMARY KEY(work_id,attempt),
  CHECK ((serving IS NULL) = (observed_at IS NULL))
);

-- An unknown provider outcome holds the same stack for reconciliation, even
-- when another deposit arrives or the original Work lease has expired.
CREATE UNIQUE INDEX github_production_website_one_active_stack
  ON private.github_production_website_effects(stack_id) WHERE serving IS NULL;

-- A queue entry identifies existing Work; it cannot choose an attempt,
-- operation type, artifact, or provider target.
CREATE FUNCTION private.read_github_production_website_job_v1(
  _tenant uuid,_project text,_app text,_operation uuid,_work uuid
) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $job$
  SELECT jsonb_build_object('scope',t.provider_target->'scope','operationId',w.intent_id,'workId',w.id,
    'attempt',w.attempt_count,'action',CASE WHEN w.authority_context ? 'githubWebsiteRollback' THEN 'rollback' ELSE 'publish' END,
    'target',t.provider_target,'state',CASE WHEN e.serving IS NOT NULL THEN 'settled'
      WHEN e.work_id IS NOT NULL THEN 'observing'
      WHEN w.status='claimed' AND w.dispatch_started_attempt<w.attempt_count AND w.request_payload IS NULL
        AND w.lease_until>clock_timestamp() THEN 'ready' ELSE 'closed' END)
  FROM private.github_production_website_targets t
  JOIN public.paige_durable_work w ON w.tenant_id=t.organization_id
  LEFT JOIN private.github_production_website_effects e ON (e.work_id,e.attempt,e.operation_id)=(w.id,w.attempt_count,w.intent_id)
  WHERE (t.organization_id,t.project_id,t.application_id,w.intent_id,w.id)=(_tenant,_project,_app,_operation,_work)
    AND w.work_kind='cloud_github_build' AND w.capability_key='cloud_github_build' AND w.attempt_count>0
    AND ((w.authority_context#>'{githubWebsiteRollback,scope}'=t.provider_target->'scope'
      AND NOT (w.authority_context ? 'githubBuild')) OR (NOT (w.authority_context ? 'githubWebsiteRollback')
      AND (w.authority_context->'githubBuild')-ARRAY['bindingId','installationId','repositoryId','ref','commit']=t.provider_target->'scope'
      AND w.authority_context#>>'{githubBuild,ref}'=t.production_ref))
    AND (e.work_id IS NULL OR (e.selection->'target'=t.provider_target AND e.stack_id=t.provider_target->>'stackId'))
    AND current_user='paige_native_work_owner' AND NOT pg_is_in_recovery()
    AND current_setting('transaction_isolation')='read committed'
$job$;

CREATE FUNCTION private.read_github_production_website_retained_release_v1(
  _tenant uuid,_project text,_app text,_release uuid
) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $retained$
  SELECT jsonb_build_object('releaseId',_release,'commit',history.commit,'revision',history.revision,'inventory',history.inventory)
  FROM private.github_production_website_targets t
  CROSS JOIN LATERAL (
    SELECT t.incumbent->>'releaseId' AS id,t.incumbent->>'commit' AS commit,t.incumbent->>'revision' AS revision,
      t.incumbent->'inventory' AS inventory,NULL::timestamptz AS observed_at
    UNION ALL
    SELECT e.serving->>'releaseId',e.serving->>'commit',e.serving->>'servingRevision',e.inventory,e.observed_at
      FROM private.github_production_website_effects e
      WHERE e.stack_id=t.provider_target->>'stackId' AND e.serving IS NOT NULL AND e.selection->'scope'=t.provider_target->'scope'
  ) history
  WHERE (t.organization_id,t.project_id,t.application_id)=(_tenant,_project,_app) AND history.id=_release::text
    AND current_user='paige_native_work_owner' AND NOT pg_is_in_recovery()
    AND current_setting('transaction_isolation')='read committed'
  ORDER BY history.observed_at DESC NULLS LAST LIMIT 1
$retained$;

CREATE FUNCTION private.claim_github_production_website_effect_v1(
  _work uuid,_attempt integer,_operation uuid,_tenant uuid,_actor uuid,_version bigint,
  _context jsonb,_selection jsonb,_inventory jsonb,_change_set text,_until timestamptz,_promotion jsonb
) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $claim$
DECLARE
  stack text := _selection#>>'{target,stackId}';
  scope jsonb := _selection->'scope';
  region_account text := split_part(stack,':',5);
  target_prefix text := 'arn:aws:cloudformation:us-east-2:'||region_account||':changeSet/paige-release-'||_operation||'/';
  source jsonb := _selection->'source';
  uuid_pattern constant text := '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$';
  cutoff timestamptz;
  prior private.github_production_website_effects%ROWTYPE;
  target private.github_production_website_targets%ROWTYPE;
  live_revision text;
  live_id text;
  retained jsonb;
BEGIN
  IF current_user <> 'paige_native_work_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation') <> 'read committed'
    OR num_nonnulls(_work,_attempt,_operation,_tenant,_actor,_version,_context,
      _selection,_inventory,_change_set,_until,_promotion) <> 12
    OR _attempt<1 OR _version<1 OR NOT isfinite(_until) OR _until<=clock_timestamp()
    OR _selection->>'workId' IS DISTINCT FROM _work::text OR _selection->>'attempt' IS DISTINCT FROM _attempt::text
    OR _selection->>'operationId' IS DISTINCT FROM _operation::text OR _selection->>'actor' IS DISTINCT FROM _actor::text
    OR scope->>'organization' IS DISTINCT FROM _tenant::text OR scope->>'environment' IS DISTINCT FROM 'production'
    OR scope IS DISTINCT FROM _selection#>'{target,scope}'
    OR (_selection->>'action' IN ('publish','rollback')) IS DISTINCT FROM true
    OR (_selection->>'fromRevision' ~ '^[a-f0-9]{64}$') IS DISTINCT FROM true
    OR (_selection->>'toRevision' ~ '^[a-f0-9]{64}$') IS DISTINCT FROM true
    OR _selection->>'fromRevision' = _selection->>'toRevision'
    OR (_selection->>'action'='rollback' AND (_selection->>'releaseId' ~ uuid_pattern) IS DISTINCT FROM true)
    OR (source->>'commit' ~ '^[a-f0-9]{40}$') IS DISTINCT FROM true OR source->>'commit'=repeat('0',40)
    OR (source->>'runId' ~ '^[1-9][0-9]{0,19}$') IS DISTINCT FROM true
    OR (source->>'runAttempt' ~ '^[1-9][0-9]{0,19}$') IS DISTINCT FROM true
    OR (_selection#>>'{artifact,id}' ~ '^[1-9][0-9]{0,19}$') IS DISTINCT FROM true
    OR (_selection#>>'{artifact,sha256}' ~ '^[a-f0-9]{64}$') IS DISTINCT FROM true
    OR (_selection#>>'{target,hostname}' ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$') IS DISTINCT FROM true
    OR (stack ~ '^arn:aws:cloudformation:us-east-2:[0-9]{12}:stack/[A-Za-z][-A-Za-z0-9]{0,127}/[a-f0-9-]{36}$') IS DISTINCT FROM true
    OR left(_change_set,length(target_prefix)) IS DISTINCT FROM target_prefix
    OR substr(_change_set,length(target_prefix)+1) !~ uuid_pattern
    OR jsonb_typeof(_inventory) IS DISTINCT FROM 'array' OR pg_column_size(_inventory)>524288
    OR _inventory='[]'::jsonb OR pg_column_size(_selection)>8192
  THEN RETURN 'unavailable'; END IF;

  -- Match the actual immutable Work and its live lease. Only a caller
  -- holding current Accounts/Trust and operation funding locks may supply _until.
  PERFORM pg_advisory_xact_lock(hashtextextended('cloud_github_build:'||_tenant||':'||_operation,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('cloud_github_website:'||stack,0));
  SELECT * INTO prior FROM private.github_production_website_effects
    WHERE (work_id,attempt)=(_work,_attempt);
  IF FOUND THEN
    RETURN CASE WHEN (prior.operation_id,prior.selection,prior.inventory,prior.change_set_id)=
      (_operation,_selection,_inventory,_change_set) THEN 'prior' ELSE 'unavailable' END;
  END IF;
  SELECT * INTO target FROM private.github_production_website_targets t WHERE
    (t.organization_id,t.project_id,t.application_id)=(_tenant,scope->>'project',scope->>'application')
    AND t.provider_target=_selection->'target' FOR UPDATE;
  IF NOT FOUND OR target.policy_revision::text IS DISTINCT FROM _promotion->>'policyRevision'
    OR target.production_ref IS DISTINCT FROM source->>'ref' THEN RETURN 'unavailable'; END IF;
  SELECT serving->>'servingRevision',serving->>'releaseId' INTO live_revision,live_id FROM private.github_production_website_effects
    WHERE stack_id=stack AND serving IS NOT NULL ORDER BY observed_at DESC LIMIT 1;
  IF coalesce(live_revision,target.incumbent->>'revision') IS DISTINCT FROM _selection->>'fromRevision' THEN
    RETURN 'unavailable';
  END IF;
  IF _selection->>'action'='rollback' THEN
    retained := private.read_github_production_website_retained_release_v1(
      _tenant,scope->>'project',scope->>'application',(_selection->>'releaseId')::uuid);
    IF _promotion->'pauseAutomatic' IS DISTINCT FROM 'true'::jsonb
      OR _context->'githubWebsiteRollback' IS DISTINCT FROM jsonb_build_object('scope',scope,
        'expectedReleaseId',coalesce(live_id,target.incumbent->>'releaseId'),'targetReleaseId',_selection->>'releaseId')
      OR retained->>'revision' IS DISTINCT FROM _selection->>'toRevision'
      OR retained->>'commit' IS DISTINCT FROM source->>'commit'
      OR retained->'inventory' IS DISTINCT FROM _inventory THEN RETURN 'unavailable'; END IF;
  ELSIF (_context->'githubBuild')-ARRAY['bindingId','installationId','repositoryId','ref','commit'] IS DISTINCT FROM scope
    OR _context#>>'{githubBuild,commit}' IS DISTINCT FROM source->>'commit'
    OR _context#>>'{githubBuild,ref}' IS DISTINCT FROM source->>'ref'
    OR _context#>>'{githubBuild,repositoryId}' IS DISTINCT FROM source->>'repositoryId'
    OR ((target.paused OR NOT target.automatic) AND (_promotion->>'approvalId' ~ uuid_pattern) IS DISTINCT FROM true) THEN
    RETURN 'unavailable';
  END IF;
  IF private.lock_github_standing_native_identity_v1(_tenant,_actor) IS DISTINCT FROM true THEN
    RETURN 'unavailable';
  END IF;
  SELECT w.lease_until INTO cutoff FROM public.paige_durable_work w
    WHERE (w.tenant_id,w.initiating_user_id,w.intent_id,w.id,w.version,w.attempt_count)=
      (_tenant,_actor,_operation,_work,_version,_attempt)
      AND w.status='claimed' AND w.work_kind='cloud_github_build' AND w.capability_key='cloud_github_build'
      AND w.authority_context=_context AND w.request_payload IS NULL AND w.dispatch_started_attempt<_attempt
    FOR UPDATE;
  IF (isfinite(cutoff) AND least(cutoff,_until)>clock_timestamp()) IS DISTINCT FROM true THEN
    RETURN 'unavailable';
  END IF;
  INSERT INTO private.github_production_website_effects
    (work_id,attempt,operation_id,stack_id,selection,inventory,change_set_id)
    VALUES (_work,_attempt,_operation,stack,_selection,_inventory,_change_set)
    ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN 'unavailable'; END IF;
  UPDATE public.paige_durable_work SET request_payload=jsonb_build_object('websiteRelease',_selection),
    dispatch_started_attempt=_attempt,lease_until=least(cutoff,_until),heartbeat_at=clock_timestamp(),
    updated_at=clock_timestamp(),version=version+1 WHERE id=_work;
  IF NOT FOUND THEN RAISE EXCEPTION 'Original production Work was not marked' USING ERRCODE='42501'; END IF;
  UPDATE private.github_production_website_targets SET paused=(_selection->>'action'='rollback')
    WHERE (organization_id,project_id,application_id)=(_tenant,scope->>'project',scope->>'application');
  IF least(cutoff,_until)<=clock_timestamp() THEN
    RAISE EXCEPTION 'Production website effect authority expired' USING ERRCODE='42501';
  END IF;
  RETURN 'fresh';
END
$claim$;

CREATE FUNCTION private.read_github_production_website_effect_v1(_work uuid,_attempt integer,_tenant uuid,_project text,_app text)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $read$
  SELECT jsonb_build_object('status','claimed','selection',e.selection,'inventory',e.inventory,
    'changeSetId',e.change_set_id,'serving',e.serving)
  FROM private.github_production_website_effects e
  WHERE (e.work_id,e.attempt) = (_work,_attempt)
    AND e.selection->'scope'=jsonb_build_object('organization',_tenant,'project',_project,
      'application',_app,'environment','production')
    AND current_user='paige_native_work_owner' AND NOT pg_is_in_recovery()
    AND current_setting('transaction_isolation')='read committed'
$read$;

-- A distinct observer matches the exact claimed release. The historical
-- observation survives expiry of the launch lease, and conveys no right to send.
CREATE FUNCTION private.record_github_production_website_serving_v1(_work uuid,_attempt integer,_receipt jsonb)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $record$
DECLARE
  effect private.github_production_website_effects%ROWTYPE;
  selected jsonb;
  work_key text;
  settled record;
BEGIN
  IF current_user <> 'paige_native_work_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation') <> 'read committed' THEN RETURN false; END IF;
  SELECT * INTO effect FROM private.github_production_website_effects
    WHERE (work_id,attempt)=(_work,_attempt);
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('cloud_github_build:'||
    (effect.selection#>>'{scope,organization}')||':'||effect.operation_id,0));
  SELECT * INTO effect FROM private.github_production_website_effects
    WHERE (work_id,attempt)=(_work,_attempt) FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  selected := effect.selection;
  IF _receipt IS DISTINCT FROM jsonb_build_object('workId',_work,'attempt',_attempt,'operationId',effect.operation_id,
    'releaseId',CASE WHEN selected->>'action'='rollback' THEN selected->>'releaseId' ELSE effect.operation_id::text END,
    'commit',selected#>>'{source,commit}','githubRunId',selected#>>'{source,runId}',
    'githubRunAttempt',selected#>>'{source,runAttempt}','artifactId',selected#>>'{artifact,id}',
    'artifactSha256',selected#>>'{artifact,sha256}','servingRevision',selected->>'toRevision',
    'rollbackRevision',selected->>'fromRevision','hostname',selected#>>'{target,hostname}')
    THEN RETURN false; END IF;
  IF effect.serving IS NOT NULL THEN RETURN effect.serving=_receipt; END IF;
  SELECT w.idempotency_key INTO work_key FROM public.paige_durable_work w WHERE w.id=_work AND w.intent_id=effect.operation_id
    AND (w.attempt_count,w.dispatch_started_attempt)=(_attempt,_attempt)
    AND w.request_payload=jsonb_build_object('websiteRelease',selected) FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO STRICT settled FROM public.transition_paige_durable_work(_work,work_key,'succeeded',
    jsonb_build_object('verified_readback',true,'websiteRelease',_receipt),
    CASE WHEN selected->>'action'='rollback' THEN 'Production website restored' ELSE 'Production website serving' END,
    NULL,NULL,300,true);
  IF settled.work_status IS DISTINCT FROM 'succeeded' OR settled.work_attempt_count IS DISTINCT FROM _attempt THEN
    RAISE EXCEPTION 'Original production website Work settlement changed';
  END IF;
  UPDATE private.github_production_website_effects SET serving=_receipt,observed_at=clock_timestamp()
    WHERE (work_id,attempt)=(_work,_attempt);
  RETURN true;
END
$record$;

CREATE FUNCTION private.read_github_production_website_lifecycle_v1(_tenant uuid,_project text,_app text)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $lifecycle$
  SELECT jsonb_build_object('ref',t.production_ref,'mode',CASE WHEN t.automatic THEN 'automatic' ELSE 'manual' END,
    'paused',t.paused,'live',jsonb_build_object('releaseId',live.release_id,'workId',live.work_id,'commit',live.commit,
      'hostname',t.provider_target->>'hostname'),
    'candidate',CASE WHEN pending.selection->>'action'='publish' THEN jsonb_build_object(
      'workId',pending.work_id,'commit',pending.selection#>>'{source,commit}',
      'state','unconfirmed','checks','[]'::jsonb) END,
    'rollback',CASE WHEN previous.release_id IS NOT NULL AND pending.work_id IS NULL THEN jsonb_build_object(
      'expectedReleaseId',live.release_id,'targetReleaseId',previous.release_id,'commit',previous.commit) END,
    'lastRollback',CASE WHEN last_rollback.operation_id IS NOT NULL AND restored.commit IS NOT NULL THEN jsonb_build_object(
      'operationId',last_rollback.operation_id,'workId',last_rollback.work_id,'targetReleaseId',last_rollback.release_id,
      'commit',restored.commit,'state',CASE WHEN last_rollback.serving IS NOT NULL THEN 'restored'
        WHEN last_rollback.work_status='failed' THEN 'failed' ELSE 'unconfirmed' END) END)
  FROM private.github_production_website_targets t
  CROSS JOIN LATERAL (
    SELECT coalesce(e.serving->>'releaseId',t.incumbent->>'releaseId') AS release_id,
      CASE WHEN e.serving IS NULL THEN t.incumbent->>'workId' ELSE e.work_id::text END AS work_id,
      coalesce(e.serving->>'commit',t.incumbent->>'commit') AS commit,
      e.serving->>'rollbackRevision' AS prior_revision
    FROM (SELECT 1) seed LEFT JOIN LATERAL (
      SELECT work_id,serving FROM private.github_production_website_effects
      WHERE stack_id=t.provider_target->>'stackId' AND serving IS NOT NULL ORDER BY observed_at DESC LIMIT 1
    ) e ON true
  ) live
  LEFT JOIN LATERAL (
    SELECT release_id,commit FROM (
      SELECT t.incumbent->>'releaseId' AS release_id,t.incumbent->>'commit' AS commit,
        t.incumbent->>'revision' AS revision,t.incumbent->'inventory' AS inventory,NULL::timestamptz AS observed_at
      UNION ALL
      SELECT serving->>'releaseId',serving->>'commit',serving->>'servingRevision',inventory,observed_at
        FROM private.github_production_website_effects WHERE stack_id=t.provider_target->>'stackId' AND serving IS NOT NULL
    ) history WHERE revision=live.prior_revision AND release_id<>live.release_id
      AND jsonb_typeof(inventory)='array' AND inventory<>'[]'::jsonb ORDER BY observed_at DESC NULLS LAST LIMIT 1
  ) previous ON true
  LEFT JOIN LATERAL (
    SELECT work_id,selection FROM private.github_production_website_effects
      WHERE stack_id=t.provider_target->>'stackId' AND serving IS NULL
  ) pending ON true
  LEFT JOIN LATERAL (
    SELECT w.intent_id AS operation_id,w.id AS work_id,w.status AS work_status,e.serving,
      w.authority_context#>>'{githubWebsiteRollback,targetReleaseId}' AS release_id
    FROM public.paige_durable_work w LEFT JOIN private.github_production_website_effects e ON (e.work_id,e.attempt)=(w.id,w.attempt_count)
      AND e.stack_id=t.provider_target->>'stackId' AND e.selection->>'action'='rollback'
    WHERE w.tenant_id=t.organization_id AND w.work_kind='cloud_github_build' AND w.capability_key='cloud_github_build'
      AND w.authority_context#>'{githubWebsiteRollback,scope}'=t.provider_target->'scope'
    ORDER BY w.created_at DESC,w.id DESC LIMIT 1
  ) last_rollback ON true
  LEFT JOIN LATERAL (
    SELECT commit FROM (
      SELECT t.incumbent->>'releaseId' AS release_id,t.incumbent->>'commit' AS commit
      UNION ALL SELECT serving->>'releaseId',serving->>'commit' FROM private.github_production_website_effects
        WHERE stack_id=t.provider_target->>'stackId' AND serving IS NOT NULL
    ) history WHERE release_id=last_rollback.release_id LIMIT 1
  ) restored ON true
  WHERE (t.organization_id,t.project_id,t.application_id)=(_tenant,_project,_app)
    AND current_user='paige_native_work_owner' AND NOT pg_is_in_recovery()
    AND current_setting('transaction_isolation')='read committed'
$lifecycle$;

CREATE FUNCTION private.register_github_production_website_rollback_v1(
  _actor uuid,_tenant uuid,_project text,_app text,_operation uuid,_expected uuid,_destination uuid
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $register$
DECLARE
  target private.github_production_website_targets%ROWTYPE;
  lifecycle jsonb;
  authority oid;
  cutoff timestamptz;
  context jsonb;
  existing public.paige_durable_work%ROWTYPE;
  created record;
BEGIN
  IF current_user<>'paige_native_work_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_actor,_tenant,_project,_app,_operation,_expected,_destination)<>7 OR _expected=_destination
    OR NOT EXISTS (SELECT FROM pg_namespace n WHERE n.nspname='cloud_accounts' AND has_schema_privilege(n.oid,'USAGE'))
    THEN RETURN NULL; END IF;
  authority := to_regprocedure('cloud_accounts.lock_github_production_website_rollback_v1(uuid,uuid,text,text,uuid,uuid,uuid)');
  IF NOT EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid=authority AND p.proowner=n.nspowner AND r.rolname='paige_cloud_accounts_owner'
      AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls) AND p.prokind='f' AND p.prosecdef
      AND p.provolatile='v' AND NOT p.proretset AND p.prorettype='timestamptz'::regtype
      AND has_function_privilege(p.oid,'EXECUTE') AND NOT EXISTS (
        SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE a.grantee NOT IN (p.proowner,current_user::regrole) OR a.is_grantable)) THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('cloud_github_build:'||_tenant||':'||_operation,0));
  IF private.lock_github_standing_native_identity_v1(_tenant,_actor) IS DISTINCT FROM true THEN RETURN NULL; END IF;
  cutoff := cloud_accounts.lock_github_production_website_rollback_v1(_actor,_tenant,_project,_app,_operation,_expected,_destination);
  IF (isfinite(cutoff) AND cutoff>clock_timestamp()) IS DISTINCT FROM true THEN RETURN NULL; END IF;
  SELECT * INTO target FROM private.github_production_website_targets
    WHERE (organization_id,project_id,application_id)=(_tenant,_project,_app);
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('cloud_github_website:'||(target.provider_target->>'stackId'),0));
  context := jsonb_build_object('tenant_id',_tenant,'actor_user_id',_actor,'operation_id',_operation,
    'githubWebsiteRollback',jsonb_build_object('scope',target.provider_target->'scope',
      'expectedReleaseId',_expected,'targetReleaseId',_destination));
  SELECT * INTO existing FROM public.paige_durable_work WHERE tenant_id=_tenant AND intent_id=_operation
    AND work_kind='cloud_github_build' AND capability_key='cloud_github_build';
  IF FOUND THEN
    IF existing.initiating_user_id<>_actor OR existing.authority_context<>context THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('status','duplicate','workId',existing.id,'operationId',_operation,
      'expectedReleaseId',_expected,'targetReleaseId',_destination);
  END IF;
  lifecycle := private.read_github_production_website_lifecycle_v1(_tenant,_project,_app);
  IF lifecycle#>>'{rollback,expectedReleaseId}' IS DISTINCT FROM _expected::text
    OR lifecycle#>>'{rollback,targetReleaseId}' IS DISTINCT FROM _destination::text THEN
    RETURN jsonb_build_object('status','changed');
  END IF;
  IF EXISTS (SELECT FROM public.paige_durable_work w WHERE w.tenant_id=_tenant AND w.work_kind='cloud_github_build'
      AND w.capability_key='cloud_github_build' AND w.status IN ('claimed','outcome_unknown')
      AND w.authority_context->'githubWebsiteRollback'=context->'githubWebsiteRollback') THEN
    RETURN jsonb_build_object('status','changed');
  END IF;
  SELECT * INTO STRICT created FROM public.create_paige_durable_work(_tenant,_actor,_operation,NULL,'cloud_github_build',
    'cloud_github_build',context,'cloud-github-website-rollback:'||target.policy_revision,300,1);
  IF cutoff<=clock_timestamp() THEN RAISE EXCEPTION 'Production rollback admission expired' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('status','accepted','workId',created.work_id,'operationId',_operation,
    'expectedReleaseId',_expected,'targetReleaseId',_destination);
END
$register$;

REVOKE ALL ON private.github_production_website_effects,private.github_production_website_targets
  FROM PUBLIC,anon,authenticated,service_role,paige_cloud_account_runtime;
REVOKE ALL ON FUNCTION private.claim_github_production_website_effect_v1(uuid,integer,uuid,uuid,uuid,bigint,jsonb,jsonb,jsonb,text,timestamptz,jsonb),
  private.read_github_production_website_job_v1(uuid,text,text,uuid,uuid),
  private.read_github_production_website_retained_release_v1(uuid,text,text,uuid),
  private.read_github_production_website_effect_v1(uuid,integer,uuid,text,text),
  private.record_github_production_website_serving_v1(uuid,integer,jsonb),
  private.read_github_production_website_lifecycle_v1(uuid,text,text),
  private.register_github_production_website_rollback_v1(uuid,uuid,text,text,uuid,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role,paige_cloud_account_runtime;

DO $acl$
BEGIN
  IF (SELECT count(*) FROM pg_class c WHERE c.oid IN ('private.github_production_website_effects'::regclass,
      'private.github_production_website_targets'::regclass)
      AND c.relowner=current_user::regrole AND coalesce(c.relacl,acldefault('r',c.relowner))=acldefault('r',c.relowner))<>2
    OR (SELECT count(*) FROM pg_proc p WHERE p.oid IN (
      'private.claim_github_production_website_effect_v1(uuid,integer,uuid,uuid,uuid,bigint,jsonb,jsonb,jsonb,text,timestamptz,jsonb)'::regprocedure,
      'private.read_github_production_website_job_v1(uuid,text,text,uuid,uuid)'::regprocedure,
      'private.read_github_production_website_retained_release_v1(uuid,text,text,uuid)'::regprocedure,
      'private.read_github_production_website_effect_v1(uuid,integer,uuid,text,text)'::regprocedure,
      'private.record_github_production_website_serving_v1(uuid,integer,jsonb)'::regprocedure,
      'private.read_github_production_website_lifecycle_v1(uuid,text,text)'::regprocedure,
      'private.register_github_production_website_rollback_v1(uuid,uuid,text,text,uuid,uuid,uuid)'::regprocedure)
      AND p.proowner=current_user::regrole AND NOT p.prosecdef
      AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])<>7
  THEN RAISE EXCEPTION 'Website journal requires owner-only ACLs'; END IF;
END
$acl$;
