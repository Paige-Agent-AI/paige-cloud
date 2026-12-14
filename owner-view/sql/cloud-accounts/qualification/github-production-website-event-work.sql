-- Scoped website event adapters. Customer recovery and publisher transports
-- remain on their own functions and no login grants are installed here.
CREATE FUNCTION private.is_github_production_website_event_v1()
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $identity$
  SELECT session_user='paige_cloud_website_admit_runtime'
    AND current_user='paige_native_work_owner' AND NOT pg_is_in_recovery()
    AND current_setting('transaction_isolation')='read committed'
    AND EXISTS (SELECT FROM pg_roles r WHERE r.rolname=session_user AND r.rolcanlogin
      AND NOT (r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication))
    AND (SELECT CASE count(*)
      WHEN 0 THEN true
      WHEN 1 THEN bool_and(m.roleid=session_user::regrole
        AND m.member=to_regrole('cloud_migration_admin') AND m.grantor=to_regrole('rdsadmin')
        AND m.admin_option AND NOT (m.set_option OR m.inherit_option)
        AND NOT pg_has_role(m.member,m.roleid,'SET') AND NOT pg_has_role(m.member,m.roleid,'USAGE'))
      ELSE false END FROM pg_auth_members m WHERE session_user::regrole IN (m.member,m.roleid)) IS TRUE
$identity$;

CREATE FUNCTION private.read_github_production_website_event_work_v1(
  _viewer uuid,_review uuid,_tenant uuid,_native_actor uuid,_operation uuid,_source jsonb
) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $read$
  SELECT CASE WHEN private.is_github_production_website_event_v1()
    THEN private.read_github_production_work_status_v1(_viewer,_review,_tenant,_native_actor,_operation,_source) END
$read$;

CREATE FUNCTION private.register_github_production_website_event_work_v1(
  _viewer uuid,_review uuid,_operation uuid,_claim jsonb,_review_sha256 text,_ci_sha256 text,_provider_until timestamptz
) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $admit$
  SELECT CASE WHEN private.is_github_production_website_event_v1()
    THEN private.register_github_production_website_reviewed_work_v1(
      _viewer,_review,_operation,_claim,_review_sha256,_ci_sha256,_provider_until) END
$admit$;

REVOKE ALL ON FUNCTION private.is_github_production_website_event_v1(),
  private.read_github_production_website_event_work_v1(uuid,uuid,uuid,uuid,uuid,jsonb),
  private.register_github_production_website_event_work_v1(uuid,uuid,uuid,jsonb,text,text,timestamptz) FROM PUBLIC;

DO $acl$
BEGIN
  IF current_user<>'paige_native_work_owner' OR pg_is_in_recovery() OR (SELECT count(*) FROM pg_proc p
    JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner JOIN (VALUES
      ('private.is_github_production_website_event_v1()'::regprocedure,false),
      ('private.read_github_production_website_event_work_v1(uuid,uuid,uuid,uuid,uuid,jsonb)'::regprocedure,true),
      ('private.register_github_production_website_event_work_v1(uuid,uuid,uuid,jsonb,text,text,timestamptz)'::regprocedure,true)
    ) expected(entry,definer) ON p.oid=expected.entry
    WHERE p.proowner=n.nspowner AND p.proowner=current_user::regrole AND p.prosecdef=expected.definer
      AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])<>3
  THEN RAISE EXCEPTION 'Original Work event carrier owner and ACL required'; END IF;
END
$acl$;
