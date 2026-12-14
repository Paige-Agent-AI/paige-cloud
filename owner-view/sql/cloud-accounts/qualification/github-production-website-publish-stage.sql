-- Internal component of the original publisher Accounts callback. The Work
-- owner holds the operation and identity locks before calling its composed
-- callback. This component neither admits a provider send nor marks Work.
CREATE FUNCTION cloud_accounts.lock_github_production_website_publish_stage_v1(
  _tenant uuid,_actor uuid,_operation uuid,_context jsonb,_phase text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $stage$
DECLARE
  build jsonb := _context->'githubBuild';
  retained cloud_accounts.github_production_website_run_evidence%ROWTYPE;
  admitted jsonb;
  cutoff timestamptz;
  funded_until timestamptz;
  uuid_pattern constant text := '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$';
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_tenant,_actor,_operation,_context,_phase)<>5
    OR _phase NOT IN ('read','reserve_stage','current','claim')
    OR jsonb_typeof(_context) IS DISTINCT FROM 'object' OR _context ? 'githubWebsiteRollback'
    OR jsonb_typeof(build) IS DISTINCT FROM 'object' OR pg_column_size(build)>4096
    OR build->>'organization' IS DISTINCT FROM _tenant::text OR build->>'environment' IS DISTINCT FROM 'production'
    OR (build->>'bindingId' ~ uuid_pattern) IS DISTINCT FROM true THEN RETURN NULL; END IF;

  -- Locate the receipt without taking its row lock out of the original order.
  PERFORM pg_advisory_xact_lock(hashtextextended('cloud_github_build:'||_tenant::text||':'||_operation::text,0));
  SELECT * INTO retained FROM cloud_accounts.github_production_website_run_evidence r
  WHERE (r.organization_id,r.operation_id,r.initiating_actor,r.project_id,r.application_id,r.binding_id)
    =(_tenant,_operation,_actor,build->>'project',build->>'application',(build->>'bindingId')::uuid);
  IF NOT FOUND THEN RETURN NULL; END IF;
  admitted := cloud_accounts.lock_github_production_website_run_evidence_v1(
    _actor,_tenant,retained.project_id,retained.application_id,retained.review_id,_operation);
  IF admitted IS NULL OR (admitted#>>'{source,repositoryId}',admitted#>>'{source,ref}',admitted#>>'{source,commit}')
    IS DISTINCT FROM (build->>'repositoryId',build->>'ref',build->>'commit') THEN RETURN NULL; END IF;

  IF _phase='reserve_stage' THEN
    -- The allowance helper takes its exclusive row lock and idempotently
    -- debits only the exact original publish operation. There is no caller amount.
    funded_until := cloud_accounts.reserve_github_production_website_effect_v1(
      _tenant,retained.project_id,retained.application_id,_operation,'publish');
  ELSE
    SELECT a.funded_until INTO funded_until FROM cloud_accounts.github_production_website_allowances a
    WHERE (a.organization_id,a.project_id,a.application_id,a.environment_id)
      =(_tenant,retained.project_id,retained.application_id,'production')
      AND a.closed_at IS NULL AND a.funded_until>clock_timestamp()
      AND (_phase='read' OR EXISTS (
        SELECT FROM cloud_accounts.github_production_website_operation_reservations r
        WHERE (r.reservation_id,r.operation_id,r.action,r.gross_limit_microusd)
          =(a.reservation_id,_operation,'publish',a.publish_limit_microusd)))
    FOR SHARE OF a;
  END IF;
  cutoff := least((admitted->>'cutoff')::timestamptz,funded_until);
  IF (isfinite(funded_until) AND isfinite(cutoff) AND cutoff>clock_timestamp()) IS DISTINCT FROM true THEN
    IF _phase='reserve_stage' AND funded_until IS NOT NULL THEN
      RAISE EXCEPTION 'Production website stage authority expired before reservation' USING ERRCODE='42501';
    END IF;
    RETURN NULL;
  END IF;
  RETURN admitted||jsonb_build_object('cutoff',cutoff);
END
$stage$;

REVOKE ALL ON FUNCTION cloud_accounts.lock_github_production_website_publish_stage_v1(uuid,uuid,uuid,jsonb,text) FROM PUBLIC;
DO $acl$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery() OR NOT EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid='cloud_accounts.lock_github_production_website_publish_stage_v1(uuid,uuid,uuid,jsonb,text)'::regprocedure
      AND p.proowner=n.nspowner AND p.proowner=current_user::regrole
      AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND NOT p.prosecdef AND p.provolatile='v'
      AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])
  THEN RAISE EXCEPTION 'Original Accounts website stage helper owner and ACL required'; END IF;
END
$acl$;
