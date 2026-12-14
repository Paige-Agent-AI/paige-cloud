-- Work alone selects the retained release from its original observed history.
-- Accounts rechecks the customer, domain and one existing funded reservation.
CREATE FUNCTION cloud_accounts.lock_github_production_website_rollback_inputs_v1(
  _tenant uuid,_actor uuid,_operation uuid,_context jsonb,_target jsonb,_phase text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $rollback$
DECLARE
  request jsonb := _context->'githubWebsiteRollback';
  scope jsonb := request->'scope';
  project text := scope->>'project';
  application text := scope->>'application';
  expected text := request->>'expectedReleaseId';
  destination text := request->>'targetReleaseId';
  cutoff timestamptz;
  reserved_until timestamptz;
  uid constant text := '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$';
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_tenant,_actor,_operation,_context,_target,_phase)<>6
    OR _phase NOT IN ('read','current','reserve_rollback','claim')
    OR jsonb_typeof(_context) IS DISTINCT FROM 'object' OR pg_column_size(_context)>4096
    OR _context-ARRAY['tenant_id','actor_user_id','operation_id','githubWebsiteRollback']<>'{}'::jsonb
    OR (_context->>'tenant_id',_context->>'actor_user_id',_context->>'operation_id')
      IS DISTINCT FROM (_tenant::text,_actor::text,_operation::text)
    OR jsonb_typeof(request) IS DISTINCT FROM 'object'
    OR request-ARRAY['scope','expectedReleaseId','targetReleaseId']<>'{}'::jsonb
    OR scope IS DISTINCT FROM jsonb_build_object('organization',_tenant,'project',project,
      'application',application,'environment','production')
    OR jsonb_typeof(_target) IS DISTINCT FROM 'object' OR pg_column_size(_target)>4096
    OR _target->'scope' IS DISTINCT FROM scope
    OR (project ~ '^[a-z0-9][a-z0-9-]{0,47}$' AND application ~ '^[a-z0-9][a-z0-9-]{0,47}$'
      AND expected ~ uid AND destination ~ uid AND expected<>destination) IS DISTINCT FROM true
  THEN RETURN NULL; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('cloud_github_build:'||_tenant::text||':'||_operation::text,0));
  cutoff := cloud_accounts.lock_github_production_website_rollback_v1(
    _actor,_tenant,project,application,_operation,expected::uuid,destination::uuid);
  IF (isfinite(cutoff) AND cutoff>clock_timestamp()) IS DISTINCT FROM true THEN RETURN NULL; END IF;
  IF NOT EXISTS (
    SELECT FROM cloud_accounts.managed_dns_bindings d
    WHERE (d.organization_id,d.project_id,d.application_id,d.environment_id)=(_tenant,project,application,'production')
      AND (d.domain,d.edge_distribution_id,d.certificate_id::text,d.revision::text)=
        ((_target->>'hostname')||'.',_target->>'distributionId',_target->>'certificateId',_target->>'httpsBindingRevision')
    FOR SHARE OF d
  ) THEN RETURN NULL; END IF;

  IF _phase='reserve_rollback' THEN
    reserved_until := cloud_accounts.reserve_github_production_website_effect_v1(
      _tenant,project,application,_operation,'rollback');
    IF reserved_until IS NULL THEN RETURN NULL; END IF;
    IF reserved_until IS DISTINCT FROM cutoff OR cutoff<=clock_timestamp() THEN
      RAISE EXCEPTION 'Production website rollback authority changed during reservation' USING ERRCODE='42501';
    END IF;
  ELSIF _phase IN ('current','claim') AND NOT EXISTS (
    SELECT FROM cloud_accounts.github_production_website_allowances a
    JOIN cloud_accounts.github_production_website_operation_reservations r ON r.reservation_id=a.reservation_id
    WHERE (a.organization_id,a.project_id,a.application_id,a.environment_id)
      =(_tenant,project,application,'production')
      AND a.closed_at IS NULL AND a.funded_until=cutoff
      AND (r.operation_id,r.action,r.gross_limit_microusd)=(_operation,'rollback',a.rollback_limit_microusd)
    FOR SHARE OF r
  ) THEN RETURN NULL; END IF;

  IF cutoff<=clock_timestamp() THEN
    IF _phase='reserve_rollback' THEN
      RAISE EXCEPTION 'Production website rollback authority expired before reservation receipt' USING ERRCODE='42501';
    END IF;
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('cutoff',cutoff);
END
$rollback$;

-- The qualified native Work owner is the sole intended grantee. Install the
-- bridge without a runtime grant so the managed binding can be reviewed.
CREATE FUNCTION cloud_accounts.lock_github_production_website_rollback_for_work_v1(
  _tenant uuid,_actor uuid,_operation uuid,_context jsonb,_target jsonb,_phase text
) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $work$
  SELECT cloud_accounts.lock_github_production_website_rollback_inputs_v1(_tenant,_actor,_operation,_context,_target,_phase)
$work$;

REVOKE ALL ON FUNCTION cloud_accounts.lock_github_production_website_rollback_inputs_v1(uuid,uuid,uuid,jsonb,jsonb,text),
  cloud_accounts.lock_github_production_website_rollback_for_work_v1(uuid,uuid,uuid,jsonb,jsonb,text) FROM PUBLIC;

DO $acl$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery() OR NOT EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid='cloud_accounts.lock_github_production_website_rollback_inputs_v1(uuid,uuid,uuid,jsonb,jsonb,text)'::regprocedure
      AND p.proowner=n.nspowner AND p.proowner=current_user::regrole
      AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND NOT p.prosecdef AND p.provolatile='v'
      AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])
    OR NOT EXISTS (
      SELECT FROM pg_proc p
      WHERE p.oid='cloud_accounts.lock_github_production_website_rollback_for_work_v1(uuid,uuid,uuid,jsonb,jsonb,text)'::regprocedure
        AND p.proowner=current_user::regrole AND p.prosecdef AND p.provolatile='v'
        AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])
  THEN RAISE EXCEPTION 'Original Accounts rollback helper owner and ACL required'; END IF;
END
$acl$;
