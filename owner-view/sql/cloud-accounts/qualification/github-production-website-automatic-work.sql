-- The completed-run event path reuses the original reviewed-Work registrar.
-- When the finalized run evidence carries an automatic pin, the pin's cutoff
-- replaces the customer-selected review admission; the original registrar
-- still enforces the exact native review, authority and evidence. This file
-- restores the automatic variant required by the reviewed event adapter.
DO $preimage$
BEGIN
  IF current_user<>'paige_native_work_owner' OR pg_is_in_recovery() OR NOT EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid=to_regprocedure('private.register_github_production_website_reviewed_work_v1(uuid,uuid,uuid,jsonb,text,text,timestamptz)')
      AND p.proowner=n.nspowner AND p.proowner=current_user::regrole
      AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND NOT p.prosecdef AND p.provolatile='v'
      AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)]
      AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='fe5f0202923eec147709ab48bbfb45e9f2226b6969544d6652f1d3779b9789ab'
  ) OR NOT EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid=to_regprocedure('cloud_accounts.lock_github_production_website_review_admission_v1(uuid,uuid,uuid,jsonb)')
      AND p.proowner=n.nspowner AND r.rolname='paige_cloud_accounts_owner'
      AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND p.prosecdef AND p.provolatile='v' AND NOT p.proretset AND p.prorettype='timestamptz'::regtype
      AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='501e4e139be28a44a009d3dfd732724d714b13729154ba57bc2fa02066d02fe9'
  ) OR NOT EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid=to_regprocedure('cloud_accounts.read_github_production_website_automatic_admission_v1(uuid,uuid,text,text,uuid,uuid)')
      AND p.proowner=n.nspowner AND r.rolname='paige_cloud_accounts_owner'
      AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND p.prosecdef AND p.provolatile='v' AND NOT p.proretset AND p.prorettype='jsonb'::regtype
      AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='184295c01a7a04dfeb07876be63c963941c02ee5768647a24083fa185e4e83be'
  ) THEN RAISE EXCEPTION 'Original website event, reviewed and automatic admission preimages required'; END IF;
END
$preimage$;

CREATE FUNCTION private.register_github_production_website_automatic_work_v1(
  _viewer uuid,_review uuid,_operation uuid,_claim jsonb,_review_sha256 text,_ci_sha256 text,_provider_until timestamptz
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $website$
DECLARE
  tenant uuid;
  actor uuid;
  cutoff timestamptz;
  automatic jsonb;
  callback oid;
BEGIN
  IF current_user<>'paige_native_work_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_viewer,_review,_operation,_claim,_review_sha256,_ci_sha256,_provider_until)<>7
    OR jsonb_typeof(_claim) IS DISTINCT FROM 'object' OR pg_column_size(_claim)>4096
    OR _claim->>'environment' IS DISTINCT FROM 'production'
    OR (_claim->>'organization' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') IS DISTINCT FROM true
    OR _review_sha256 !~ '^[a-f0-9]{64}$' OR _ci_sha256 !~ '^[a-f0-9]{64}$'
    OR (isfinite(_provider_until) AND _provider_until>clock_timestamp()) IS DISTINCT FROM true
  THEN RETURN NULL; END IF;

  IF NOT EXISTS (SELECT FROM pg_namespace n WHERE n.nspname='cloud_accounts' AND has_schema_privilege(n.oid,'USAGE'))
  THEN RETURN NULL; END IF;
  callback := to_regprocedure('cloud_accounts.lock_github_production_website_review_admission_v1(uuid,uuid,uuid,jsonb)');
  IF NOT EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid=callback AND p.proowner=n.nspowner AND r.rolname='paige_cloud_accounts_owner'
      AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls) AND p.prokind='f' AND p.prosecdef
      AND p.provolatile='v' AND NOT p.proretset AND p.prorettype='timestamptz'::regtype
      AND has_function_privilege(p.oid,'EXECUTE')
      AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE a.grantee NOT IN (p.proowner,current_user::regrole) OR a.is_grantable))
    OR has_function_privilege(to_regprocedure(
      'cloud_accounts.read_github_production_website_automatic_admission_v1(uuid,uuid,text,text,uuid,uuid)')::oid,'EXECUTE') IS DISTINCT FROM true
    OR has_function_privilege(to_regprocedure(
      'cloud_accounts.read_github_standing_work_principal_v1(uuid,jsonb)')::oid,'EXECUTE') IS DISTINCT FROM true
  THEN RETURN NULL; END IF;

  tenant := (_claim->>'organization')::uuid;
  PERFORM pg_advisory_xact_lock(hashtextextended('cloud_github_build:'||tenant::text||':'||_operation::text,0));
  actor := cloud_accounts.read_github_standing_work_principal_v1(_operation,_claim);
  IF actor IS DISTINCT FROM _viewer OR private.lock_github_standing_native_identity_v1(tenant,actor) IS DISTINCT FROM true
  THEN RETURN NULL; END IF;

  -- The event finalizer retains the automatic pin with the run evidence. Its
  -- cutoff bounds admission; absent a pin the customer-selected review path
  -- remains the only admission source.
  automatic := cloud_accounts.read_github_production_website_automatic_admission_v1(
    actor,tenant,_claim->>'project',_claim->>'application',_review,_operation);
  IF automatic IS NULL THEN
    cutoff := cloud_accounts.lock_github_production_website_review_admission_v1(actor,_review,_operation,_claim);
  ELSE
    cutoff := (automatic->>'cutoff')::timestamptz;
  END IF;
  IF (isfinite(cutoff) AND cutoff>clock_timestamp()) IS DISTINCT FROM true THEN RETURN NULL; END IF;

  RETURN private.register_github_production_reviewed_work_v1(
    _viewer,_review,_operation,_claim,_review_sha256,_ci_sha256,least(_provider_until,cutoff));
END
$website$;

REVOKE ALL ON FUNCTION private.register_github_production_website_automatic_work_v1(uuid,uuid,uuid,jsonb,text,text,timestamptz)
  FROM PUBLIC,anon,authenticated,service_role,paige_cloud_account_runtime;

DO $acl$
BEGIN
  IF current_user<>'paige_native_work_owner' OR pg_is_in_recovery() OR NOT EXISTS (
    SELECT FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner WHERE p.oid=
      'private.register_github_production_website_automatic_work_v1(uuid,uuid,uuid,jsonb,text,text,timestamptz)'::regprocedure
      AND p.proowner=current_user::regrole AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND NOT p.prosecdef AND p.provolatile='v'
      AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])
  THEN RAISE EXCEPTION 'Production website automatic Work entry requires the original owner-only ACL'; END IF;
END
$acl$;
