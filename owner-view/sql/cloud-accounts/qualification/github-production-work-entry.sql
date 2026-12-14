-- Install as the original Work owner. Caller placement and the confined
-- Accounts review/evidence/funding callback are separate managed effects.
DO $owner$
BEGIN
  IF current_user <> 'paige_native_work_owner' OR pg_is_in_recovery()
    OR NOT EXISTS (SELECT FROM pg_class c JOIN pg_roles r ON r.oid=c.relowner
      WHERE c.oid='public.paige_durable_work'::regclass AND c.relowner=current_user::regrole
        AND c.relrowsecurity AND c.relforcerowsecurity AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls))
  THEN RAISE EXCEPTION 'Original confined Work owner required'; END IF;
END
$owner$;

CREATE FUNCTION private.register_github_production_reviewed_work_v1(
  _viewer uuid,_review uuid,_operation uuid,_claim jsonb,_review_sha256 text,_ci_sha256 text,_provider_until timestamptz
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $admit$
DECLARE
  tenant uuid;
  actor uuid;
  cutoff timestamptz;
  callback oid;
  prior uuid;
  receipt jsonb;
BEGIN
  IF current_user <> 'paige_native_work_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation') <> 'read committed'
    OR num_nonnulls(_viewer,_review,_operation,_claim,_review_sha256,_ci_sha256,_provider_until)<>7
    OR jsonb_typeof(_claim) IS DISTINCT FROM 'object' OR pg_column_size(_claim)>4096
    OR _claim->>'environment' IS DISTINCT FROM 'production'
    OR (_claim->>'organization' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') IS DISTINCT FROM true
    OR _review_sha256 !~ '^[a-f0-9]{64}$' OR _ci_sha256 !~ '^[a-f0-9]{64}$'
    OR (isfinite(_provider_until) AND _provider_until>clock_timestamp()) IS DISTINCT FROM true
  THEN RETURN NULL; END IF;

  IF NOT EXISTS (SELECT FROM pg_namespace n WHERE n.nspname='cloud_accounts'
      AND has_schema_privilege(n.oid,'USAGE')) THEN RETURN NULL; END IF;
  callback := to_regprocedure('cloud_accounts.lock_github_production_review_admission_v1(uuid,uuid,uuid,uuid,jsonb,text,text)');
  IF NOT EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid=callback AND p.proowner=n.nspowner AND p.proowner<>current_user::regrole
      AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls) AND p.prokind='f' AND p.prosecdef
      AND p.provolatile='v' AND NOT p.proretset AND p.prorettype='timestamptz'::regtype
      AND has_function_privilege(p.oid,'EXECUTE')
      AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE a.grantee NOT IN (p.proowner,current_user::regrole) OR a.is_grantable))
    OR has_function_privilege(to_regprocedure(
      'cloud_accounts.read_github_standing_work_principal_v1(uuid,jsonb)')::oid,'EXECUTE') IS DISTINCT FROM true
  THEN RETURN NULL; END IF;

  tenant := (_claim->>'organization')::uuid;
  -- The original registrar uses this lock and identity order. The Accounts
  -- callback holds the exact review, evidence and current Work authority.
  PERFORM pg_advisory_xact_lock(hashtextextended('cloud_github_build:'||tenant::text||':'||_operation::text,0));
  actor := cloud_accounts.read_github_standing_work_principal_v1(_operation,_claim);
  IF private.lock_github_standing_native_identity_v1(tenant,actor) IS DISTINCT FROM true THEN RETURN NULL; END IF;

  cutoff := cloud_accounts.lock_github_production_review_admission_v1(
    _viewer,_review,_operation,actor,_claim,_review_sha256,_ci_sha256);
  IF (isfinite(cutoff) AND cutoff>clock_timestamp() AND _provider_until>clock_timestamp()) IS DISTINCT FROM true
  THEN RETURN NULL; END IF;

  BEGIN
    SELECT w.id INTO STRICT prior FROM public.paige_durable_work w
      WHERE w.tenant_id=tenant AND w.intent_id=_operation AND w.work_kind='cloud_github_build'
        AND w.capability_key='cloud_github_build' FOR SHARE;
  EXCEPTION WHEN no_data_found THEN NULL;
    WHEN too_many_rows THEN RETURN NULL;
  END;

  receipt := private.register_github_standing_work_v1(_operation,_claim);
  IF receipt IS NULL THEN RETURN NULL; END IF;
  IF (prior IS NOT NULL AND receipt->>'workId' IS DISTINCT FROM prior::text)
    OR least(cutoff,_provider_until)<=clock_timestamp()
  THEN RAISE EXCEPTION 'Production Work admission no longer current' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('status',CASE WHEN prior IS NULL THEN 'accepted' ELSE 'duplicate' END,'receipt',receipt);
END
$admit$;

REVOKE ALL ON FUNCTION private.register_github_production_reviewed_work_v1(uuid,uuid,uuid,jsonb,text,text,timestamptz)
  FROM PUBLIC,anon,authenticated,service_role,paige_cloud_account_runtime;

DO $acl$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid=
      'private.register_github_production_reviewed_work_v1(uuid,uuid,uuid,jsonb,text,text,timestamptz)'::regprocedure
      AND p.proowner=current_user::regrole AND NOT p.prosecdef
      AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])
  THEN RAISE EXCEPTION 'Production Work entry requires an owner-only ACL'; END IF;
END
$acl$;
