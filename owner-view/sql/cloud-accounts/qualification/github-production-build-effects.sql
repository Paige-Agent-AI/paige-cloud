-- Install with the original Accounts owner in a reviewed transaction. This
-- adds production records to the existing one-effect journal. No caller grant.
DO $owner$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR NOT EXISTS (SELECT FROM pg_class c WHERE c.oid='cloud_accounts.github_build_effects'::regclass
      AND c.relowner=current_user::regrole AND coalesce(c.relacl,acldefault('r',c.relowner))=acldefault('r',c.relowner))
    OR (SELECT count(*) FROM pg_proc p WHERE p.oid IN (
      'cloud_accounts.lock_github_standing_work_dispatch_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb)'::regprocedure,
      'cloud_accounts.record_github_standing_work_start_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb,timestamptz)'::regprocedure)
      AND p.proowner=current_user::regrole AND p.prosecdef)<>2
  THEN RAISE EXCEPTION 'Original build effect owner required'; END IF;
END
$owner$;

ALTER TABLE cloud_accounts.github_build_effects
  ADD COLUMN production_target jsonb,
  ADD COLUMN production_terminal jsonb,
  ADD COLUMN production_capacity_released_at timestamptz,
  ADD CONSTRAINT github_production_capacity_has_terminal CHECK (
    (production_capacity_released_at IS NULL AND production_terminal IS NULL)
    OR (production_capacity_released_at IS NOT NULL AND production_terminal IS NOT NULL
      AND production_target IS NOT NULL AND disposition IS NOT DISTINCT FROM 'acknowledged')
  );

-- The pinned runner has one slot. A sender with unknown transport still owns
-- it. Only proven pre-transport refusal or verified terminal releases it.
CREATE UNIQUE INDEX github_build_one_production_project_sender
  ON cloud_accounts.github_build_effects((production_target->>'projectArn'))
  WHERE production_target IS NOT NULL AND send_id IS NOT NULL
    AND disposition IS DISTINCT FROM 'not_sent' AND production_capacity_released_at IS NULL;

CREATE FUNCTION cloud_accounts.lock_github_production_effect_v1(
  _tenant uuid,_actor uuid,_operation uuid,_work uuid,_version bigint,_attempt integer,_claim jsonb,_marked_launch jsonb
) RETURNS timestamptz LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $guard$
DECLARE
  native_until timestamptz;
  verified jsonb;
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation')<>'read committed'
    OR _claim->>'environment' IS DISTINCT FROM 'production' OR _claim->>'organization' IS DISTINCT FROM _tenant::text
    OR NOT EXISTS (SELECT FROM pg_namespace n WHERE n.nspname='private' AND has_schema_privilege(n.oid,'USAGE'))
    OR has_function_privilege(to_regprocedure(
      'private.lock_github_build_effect_lease_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb)')::oid,'EXECUTE')
      IS DISTINCT FROM true THEN RETURN NULL; END IF;
  native_until := private.lock_github_build_effect_lease_v1(_tenant,_actor,_operation,_work,_version,_attempt,_claim,_marked_launch);
  IF native_until IS NULL THEN RETURN NULL; END IF;
  verified := cloud_accounts.lock_github_production_work_authority_v1(_operation,_claim);
  IF verified IS NULL OR verified->>'actor' IS DISTINCT FROM _actor::text
    OR native_until<=clock_timestamp() OR (verified->>'validUntil')::timestamptz<=clock_timestamp() THEN RETURN NULL; END IF;
  RETURN least(native_until,(verified->>'validUntil')::timestamptz);
END
$guard$;

-- Accept only the reviewed Work's archive and project readback from the
-- protected publisher. No browser, provider launch override or upload here.
CREATE FUNCTION cloud_accounts.record_github_production_build_source_v1(
  _tenant uuid,_actor uuid,_operation uuid,_work uuid,_version bigint,_attempt integer,_claim jsonb,
  _publication uuid,_archive jsonb,_target jsonb
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $source$
DECLARE
  cutoff timestamptz;
  region_account text;
BEGIN
  IF num_nonnulls(_tenant,_actor,_operation,_work,_version,_attempt,_claim,_publication,_archive,_target)<>10
    OR jsonb_typeof(_archive) IS DISTINCT FROM 'object' OR pg_column_size(_archive)>4096
    OR _archive-ARRAY['bucket','key','versionId','sha256','bytes']<>'{}'::jsonb
    OR (_archive->>'bucket' ~ '^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$') IS DISTINCT FROM true
    OR _archive->>'key' IS DISTINCT FROM concat('managed-builds/',_tenant,'/',_claim->>'project','/',_claim->>'application',
      '/production/source/',_claim->>'commit','.zip')
    OR jsonb_typeof(_archive->'versionId') IS DISTINCT FROM 'string' OR _archive->>'versionId'='null'
    OR length(_archive->>'versionId')>1024
    OR (_archive->>'versionId' ~ '^[A-Za-z0-9][A-Za-z0-9_./+=:@-]*$') IS DISTINCT FROM true
    OR (_archive->>'sha256' ~ '^[a-f0-9]{64}$') IS DISTINCT FROM true
    OR jsonb_typeof(_archive->'bytes') IS DISTINCT FROM 'number' OR (_archive->>'bytes' ~ '^[1-9][0-9]{0,7}$') IS DISTINCT FROM true
    OR jsonb_typeof(_target) IS DISTINCT FROM 'object' OR pg_column_size(_target)>4096
    OR _target-ARRAY['projectArn','serviceRoleArn','senderRole','recipe']<>'{}'::jsonb
    OR (_target->>'projectArn' ~ '^arn:aws:codebuild:us-east-2:[0-9]{12}:project/[A-Za-z0-9][A-Za-z0-9_-]{1,149}$') IS DISTINCT FROM true
    OR (_target->>'senderRole' ~ '^[A-Za-z0-9_+=,.@-]{1,64}$') IS DISTINCT FROM true
    OR jsonb_typeof(_target->'recipe') IS DISTINCT FROM 'object' OR (_target->'recipe')-ARRAY['kind','sha256']<>'{}'::jsonb
    OR _target#>>'{recipe,kind}' IS DISTINCT FROM 'codebuild-inline-buildspec.v1'
    OR (_target#>>'{recipe,sha256}' ~ '^[a-f0-9]{64}$') IS DISTINCT FROM true THEN RETURN false; END IF;
  region_account := split_part(_target->>'projectArn',':',5);
  IF (_target->>'serviceRoleArn' ~ ('^arn:aws:iam::'||region_account||':role/[A-Za-z0-9_+=,.@/-]+$'))
    IS DISTINCT FROM true THEN RETURN false; END IF;
  cutoff := cloud_accounts.lock_github_production_effect_v1(_tenant,_actor,_operation,_work,_version,_attempt,_claim,NULL);
  IF cutoff IS NULL THEN RETURN false; END IF;
  INSERT INTO cloud_accounts.github_build_effects(tenant_id,operation_id,actor_id,work_id,claim,attempt,premark_version,
    publication_id,source_archive,lease_until,production_target)
  VALUES (_tenant,_operation,_actor,_work,_claim,_attempt,_version,_publication,_archive,cutoff,_target)
  ON CONFLICT DO NOTHING;
  IF FOUND AND cutoff<=clock_timestamp() THEN RAISE EXCEPTION 'Production source lease expired' USING ERRCODE='42501'; END IF;
  PERFORM 1 FROM cloud_accounts.github_build_effects e WHERE
    (e.tenant_id,e.operation_id,e.actor_id,e.work_id,e.attempt,e.premark_version,e.claim,e.publication_id,e.source_archive,e.production_target)
      =(_tenant,_operation,_actor,_work,_attempt,_version,_claim,_publication,_archive,_target)
    AND e.marked_version IS NULL AND e.lease_until>clock_timestamp() FOR SHARE;
  RETURN FOUND AND cutoff>clock_timestamp();
END
$source$;

CREATE FUNCTION cloud_accounts.lock_github_production_start_v1(
  _tenant uuid,_actor uuid,_operation uuid,_work uuid,_version bigint,_attempt integer,_claim jsonb,_launch jsonb
) RETURNS timestamptz LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $start_guard$
DECLARE
  cutoff timestamptz;
  content_until timestamptz;
BEGIN
  cutoff := cloud_accounts.lock_github_production_effect_v1(_tenant,_actor,_operation,_work,_version,_attempt,_claim,NULL);
  IF cutoff IS NULL THEN RETURN NULL; END IF;
  SELECT e.lease_until INTO content_until FROM cloud_accounts.github_build_effects e
  WHERE (e.tenant_id,e.operation_id,e.actor_id,e.work_id,e.premark_version,e.attempt,e.claim)
    =(_tenant,_operation,_actor,_work,_version,_attempt,_claim) AND e.marked_version IS NULL
    AND e.production_target IS NOT NULL AND _launch=jsonb_build_object(
      'artifactOperationId',e.publication_id,'sourceArchive',e.source_archive,'recipe',e.production_target->'recipe') FOR UPDATE;
  IF NOT FOUND OR least(content_until,cutoff)<=clock_timestamp() THEN RETURN NULL; END IF;
  RETURN least(content_until,cutoff);
END
$start_guard$;

CREATE FUNCTION cloud_accounts.record_github_production_start_v1(
  _tenant uuid,_actor uuid,_operation uuid,_work uuid,_marked_version bigint,_attempt integer,
  _claim jsonb,_launch jsonb,_lease_until timestamptz
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $start_record$
DECLARE
  cutoff timestamptz;
BEGIN
  cutoff := cloud_accounts.lock_github_production_effect_v1(_tenant,_actor,_operation,_work,_marked_version,_attempt,_claim,_launch);
  IF cutoff IS NULL OR _lease_until IS NULL OR _lease_until>cutoff OR _lease_until<=clock_timestamp() THEN RETURN false; END IF;
  UPDATE cloud_accounts.github_build_effects e SET
    marked_version=_marked_version,launch=_launch,lease_until=least(e.lease_until,_lease_until)
  WHERE (e.tenant_id,e.operation_id,e.actor_id,e.work_id,e.premark_version+1,e.attempt,e.claim)
    =(_tenant,_operation,_actor,_work,_marked_version,_attempt,_claim) AND e.marked_version IS NULL
    AND e.production_target IS NOT NULL AND e.lease_until>clock_timestamp() AND _launch=jsonb_build_object(
      'artifactOperationId',e.publication_id,'sourceArchive',e.source_archive,'recipe',e.production_target->'recipe');
  RETURN FOUND;
END
$start_record$;

DO $delegate$
DECLARE
  dispatch text := pg_get_functiondef('cloud_accounts.lock_github_standing_work_dispatch_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb)'::regprocedure);
  recorder text := pg_get_functiondef('cloud_accounts.record_github_standing_work_start_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb,timestamptz)'::regprocedure);
  anchor text := $a$BEGIN
  cutoff:=cloud_accounts.lock_ask_preview_build_authority_v1$a$;
BEGIN
  IF (length(dispatch)-length(replace(dispatch,anchor,'')))<>length(anchor)
    OR (length(recorder)-length(replace(recorder,anchor,'')))<>length(anchor)
  THEN RAISE EXCEPTION 'Original Work effect callback differs'; END IF;
  EXECUTE replace(dispatch,anchor,$a$BEGIN
  IF _claim->>'environment'='production' THEN RETURN cloud_accounts.lock_github_production_start_v1(
    _tenant,_actor,_operation,_work,_version,_attempt,_claim,_launch); END IF;
  cutoff:=cloud_accounts.lock_ask_preview_build_authority_v1$a$);
  EXECUTE replace(recorder,anchor,$a$BEGIN
  IF _claim->>'environment'='production' THEN RETURN cloud_accounts.record_github_production_start_v1(
    _tenant,_actor,_operation,_work,_marked_version,_attempt,_claim,_launch,_lease_until); END IF;
  cutoff:=cloud_accounts.lock_ask_preview_build_authority_v1$a$);
END
$delegate$;

CREATE FUNCTION cloud_accounts.claim_github_production_build_send_v1(
  _tenant uuid,_actor uuid,_operation uuid,_work uuid,_version bigint,_attempt integer,
  _claim jsonb,_launch jsonb,_issuer jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $send$
DECLARE
  cutoff timestamptz;
  checked_at bigint;
  deadline bigint;
  e cloud_accounts.github_build_effects%ROWTYPE;
BEGIN
  IF jsonb_typeof(_issuer) IS DISTINCT FROM 'object' OR pg_column_size(_issuer)>2048
    OR _issuer-ARRAY['arn','principalId','accessKeyIdSha256']<>'{}'::jsonb
    OR EXISTS (SELECT FROM jsonb_each(_issuer) WHERE jsonb_typeof(value)<>'string')
    OR (_issuer->>'principalId'~('^AROA[A-Z0-9]+:paige-work-'||_operation||'$')) IS DISTINCT FROM true
    OR (_issuer->>'accessKeyIdSha256'~'^[a-f0-9]{64}$') IS DISTINCT FROM true THEN RETURN NULL; END IF;
  cutoff := cloud_accounts.lock_github_production_effect_v1(_tenant,_actor,_operation,_work,_version,_attempt,_claim,_launch);
  IF cutoff IS NULL THEN RETURN NULL; END IF;
  SELECT b.* INTO e FROM cloud_accounts.github_build_effects b
  WHERE (b.tenant_id,b.operation_id,b.actor_id,b.work_id,b.marked_version,b.attempt,b.claim,b.launch)
    =(_tenant,_operation,_actor,_work,_version,_attempt,_claim,_launch) AND b.send_id IS NULL
    AND b.production_target IS NOT NULL FOR UPDATE;
  IF NOT FOUND OR _issuer->>'arn' IS DISTINCT FROM concat('arn:aws:sts::',split_part(e.production_target->>'projectArn',':',5),
    ':assumed-role/',e.production_target->>'senderRole','/paige-work-',_operation) THEN RETURN NULL; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('cloud_github_production_project:'||(e.production_target->>'projectArn'),0));
  IF EXISTS (SELECT FROM cloud_accounts.github_build_effects b
    WHERE b.production_target->>'projectArn'=e.production_target->>'projectArn' AND b.send_id IS NOT NULL
      AND b.disposition IS DISTINCT FROM 'not_sent' AND b.production_capacity_released_at IS NULL)
  THEN RETURN NULL; END IF;
  checked_at := floor(extract(epoch FROM clock_timestamp())*1000);
  deadline := least(checked_at+15000,floor(extract(epoch FROM least(e.lease_until,cutoff))*1000));
  IF deadline<=checked_at THEN RETURN NULL; END IF;
  UPDATE cloud_accounts.github_build_effects b SET send_id=gen_random_uuid(),issuer=_issuer,sent_not_before=checked_at,
    sent_not_after=deadline,provider_completion_not_after=deadline+60000,idempotency_token=replace(_operation::text,'-','')
  WHERE (b.tenant_id,b.operation_id)=(_tenant,_operation) AND b.send_id IS NULL RETURNING b.* INTO e;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('sendId',e.send_id,'caller',e.issuer,'leaseUntil',e.lease_until,'target',e.production_target,
    'request',jsonb_build_object('projectName',split_part(e.production_target->>'projectArn','/',2),'idempotencyToken',e.idempotency_token),
    'sentNotBefore',e.sent_not_before,'sentNotAfter',e.sent_not_after,'providerCompletionNotAfter',e.provider_completion_not_after);
END
$send$;

CREATE FUNCTION cloud_accounts.can_send_github_production_build_v1(
  _tenant uuid,_actor uuid,_operation uuid,_work uuid,_version bigint,_attempt integer,
  _claim jsonb,_launch jsonb,_send uuid,_issuer jsonb
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $send_guard$
DECLARE
  cutoff timestamptz;
BEGIN
  cutoff := cloud_accounts.lock_github_production_effect_v1(_tenant,_actor,_operation,_work,_version,_attempt,_claim,_launch);
  IF cutoff IS NULL THEN RETURN false; END IF;
  PERFORM 1 FROM cloud_accounts.github_build_effects e
  WHERE (e.tenant_id,e.operation_id,e.actor_id,e.work_id,e.marked_version,e.attempt,e.claim,e.launch,e.send_id,e.issuer)
    =(_tenant,_operation,_actor,_work,_version,_attempt,_claim,_launch,_send,_issuer)
    AND e.production_target IS NOT NULL AND e.disposition IS NULL AND e.sent_not_after>floor(extract(epoch FROM clock_timestamp())*1000)
  FOR SHARE;
  RETURN FOUND AND cutoff>clock_timestamp();
END
$send_guard$;

CREATE FUNCTION cloud_accounts.settle_github_production_build_send_v1(
  _tenant uuid,_actor uuid,_operation uuid,_work uuid,_version bigint,_attempt integer,_send uuid,_build text
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $settle$
DECLARE
  state text;
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR current_setting('transaction_isolation')<>'read committed'
    OR pg_is_in_recovery() OR num_nonnulls(_tenant,_actor,_operation,_work,_version,_attempt,_send)<>7
    OR (_build IS NOT NULL AND _build !~ '^[A-Za-z0-9][A-Za-z0-9_-]{1,149}:[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$')
  THEN RETURN false; END IF;
  state := CASE WHEN _build IS NULL THEN 'not_sent' ELSE 'acknowledged' END;
  UPDATE cloud_accounts.github_build_effects e SET disposition=state,build_id=_build
  WHERE (e.tenant_id,e.operation_id,e.actor_id,e.work_id,e.marked_version,e.attempt,e.send_id)
    =(_tenant,_operation,_actor,_work,_version,_attempt,_send) AND e.production_target IS NOT NULL
    AND (_build IS NULL OR split_part(_build,':',1)=split_part(e.production_target->>'projectArn','/',2))
    AND (e.disposition IS NULL OR (e.disposition=state AND e.build_id IS NOT DISTINCT FROM _build));
  RETURN FOUND;
END
$settle$;

-- The protected provider observer correlates the immutable build and hashes
-- the actual terminal readback. Caller grants are separate from the sender.
CREATE FUNCTION cloud_accounts.release_github_production_build_capacity_v1(
  _tenant uuid,_actor uuid,_operation uuid,_work uuid,_version bigint,_attempt integer,_send uuid,_build text,_terminal jsonb
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $terminal$
DECLARE
  e cloud_accounts.github_build_effects%ROWTYPE;
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR current_setting('transaction_isolation')<>'read committed'
    OR pg_is_in_recovery() OR num_nonnulls(_tenant,_actor,_operation,_work,_version,_attempt,_send,_build)<>8
    OR jsonb_typeof(_terminal) IS DISTINCT FROM 'object' OR pg_column_size(_terminal)>2048
    OR NOT (_terminal ?& ARRAY['status','evidenceSha256']) OR _terminal-ARRAY['status','evidenceSha256']<>'{}'::jsonb
    OR (_terminal->>'status' IN ('SUCCEEDED','FAILED','FAULT','STOPPED','TIMED_OUT')) IS DISTINCT FROM true
    OR (_terminal->>'evidenceSha256' ~ '^[a-f0-9]{64}$') IS DISTINCT FROM true
  THEN RETURN false; END IF;
  SELECT b.* INTO e FROM cloud_accounts.github_build_effects b
  WHERE (b.tenant_id,b.actor_id,b.operation_id,b.work_id,b.marked_version,b.attempt,b.send_id,b.build_id)
    =(_tenant,_actor,_operation,_work,_version,_attempt,_send,_build)
    AND b.production_target IS NOT NULL AND b.disposition='acknowledged' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF e.production_capacity_released_at IS NOT NULL THEN RETURN e.production_terminal=_terminal; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('cloud_github_production_project:'||(e.production_target->>'projectArn'),0));
  UPDATE cloud_accounts.github_build_effects b SET production_terminal=_terminal,production_capacity_released_at=clock_timestamp()
  WHERE (b.tenant_id,b.operation_id)=(_tenant,_operation) AND b.production_capacity_released_at IS NULL;
  RETURN FOUND;
END
$terminal$;

CREATE FUNCTION cloud_accounts.read_github_production_build_send_v1(
  _tenant uuid,_actor uuid,_operation uuid,_work uuid,_version bigint,_attempt integer
) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $read$
  SELECT jsonb_build_object('sendId',e.send_id,'caller',e.issuer,'projectArn',e.production_target->>'projectArn',
    'serviceRoleArn',e.production_target->>'serviceRoleArn','sentNotBefore',e.sent_not_before,'sentNotAfter',e.sent_not_after,
    'providerCompletionNotAfter',e.provider_completion_not_after,'sourceArchive',e.source_archive,'recipe',e.launch->'recipe',
    'request',jsonb_build_object('projectName',split_part(e.production_target->>'projectArn','/',2),'idempotencyToken',e.idempotency_token),
    'disposition',e.disposition,'buildId',e.build_id,'terminal',e.production_terminal)
  FROM cloud_accounts.github_build_effects e
  WHERE NOT pg_is_in_recovery() AND e.production_target IS NOT NULL AND e.send_id IS NOT NULL
    AND (e.tenant_id,e.actor_id,e.operation_id,e.work_id,e.marked_version,e.attempt)=(_tenant,_actor,_operation,_work,_version,_attempt)
$read$;

REVOKE ALL ON FUNCTION cloud_accounts.lock_github_production_effect_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb),
  cloud_accounts.record_github_production_build_source_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb,uuid,jsonb,jsonb),
  cloud_accounts.lock_github_production_start_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb),
  cloud_accounts.record_github_production_start_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb,timestamptz),
  cloud_accounts.claim_github_production_build_send_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb,jsonb),
  cloud_accounts.can_send_github_production_build_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb,uuid,jsonb),
  cloud_accounts.settle_github_production_build_send_v1(uuid,uuid,uuid,uuid,bigint,integer,uuid,text),
  cloud_accounts.release_github_production_build_capacity_v1(uuid,uuid,uuid,uuid,bigint,integer,uuid,text,jsonb),
  cloud_accounts.read_github_production_build_send_v1(uuid,uuid,uuid,uuid,bigint,integer)
  FROM PUBLIC,anon,authenticated,service_role,paige_cloud_account_runtime;

DO $acl$
BEGIN
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace='cloud_accounts'::regnamespace
    AND p.proname IN ('lock_github_production_effect_v1','record_github_production_build_source_v1',
      'lock_github_production_start_v1','record_github_production_start_v1','claim_github_production_build_send_v1',
      'can_send_github_production_build_v1','settle_github_production_build_send_v1','release_github_production_build_capacity_v1',
      'read_github_production_build_send_v1')
      AND p.proowner=current_user::regrole AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])<>9
  THEN RAISE EXCEPTION 'Production effect functions require owner-only ACLs'; END IF;
END
$acl$;
