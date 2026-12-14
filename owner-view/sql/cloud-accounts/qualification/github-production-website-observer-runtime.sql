-- Install under the original Work owner. Bind the observer login separately.
DO $guard$
BEGIN
  IF current_user <> 'paige_native_work_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation') <> 'read committed'
    OR NOT EXISTS (SELECT FROM pg_namespace n JOIN pg_roles r ON r.oid=n.nspowner
      WHERE n.nspname='private' AND n.nspowner=current_user::regrole
        AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls))
    OR (SELECT count(*) FROM pg_proc p WHERE p.oid IN (
      to_regprocedure('private.read_github_production_website_job_v1(uuid,text,text,uuid,uuid)'),
      to_regprocedure('private.read_github_production_website_effect_v1(uuid,integer,uuid,text,text)'),
      to_regprocedure('private.record_github_production_website_serving_v1(uuid,integer,jsonb)'))
      AND p.proowner=current_user::regrole AND p.prokind='f' AND NOT p.prosecdef
      AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])<>3
  THEN RAISE EXCEPTION 'Original production website observation routines required'; END IF;
END
$guard$;

CREATE FUNCTION private.is_github_production_website_observer_v1()
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $identity$
  SELECT session_user='paige_cloud_website_observe_runtime'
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

CREATE FUNCTION private.read_github_production_website_observer_job_v1(
  _tenant uuid,_project text,_app text,_operation uuid,_work uuid
) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $job$
  SELECT CASE WHEN private.is_github_production_website_observer_v1()
    THEN private.read_github_production_website_job_v1(_tenant,_project,_app,_operation,_work) END
$job$;

CREATE FUNCTION private.read_github_production_website_observer_effect_v1(
  _work uuid,_attempt integer,_tenant uuid,_project text,_app text
) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $effect$
  SELECT CASE WHEN private.is_github_production_website_observer_v1()
    THEN private.read_github_production_website_effect_v1(_work,_attempt,_tenant,_project,_app) END
$effect$;

CREATE FUNCTION private.record_github_production_website_observer_serving_v1(
  _work uuid,_attempt integer,_tenant uuid,_project text,_app text,_receipt jsonb
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $serve$
BEGIN
  IF NOT private.is_github_production_website_observer_v1()
    OR jsonb_typeof(_receipt) IS DISTINCT FROM 'object' OR pg_column_size(_receipt)>4096
    OR private.read_github_production_website_effect_v1(_work,_attempt,_tenant,_project,_app) IS NULL
  THEN RETURN false; END IF;
  RETURN private.record_github_production_website_serving_v1(_work,_attempt,_receipt);
END
$serve$;

REVOKE ALL ON FUNCTION private.is_github_production_website_observer_v1(),
  private.read_github_production_website_observer_job_v1(uuid,text,text,uuid,uuid),
  private.read_github_production_website_observer_effect_v1(uuid,integer,uuid,text,text),
  private.record_github_production_website_observer_serving_v1(uuid,integer,uuid,text,text,jsonb) FROM PUBLIC;

DO $acl$
BEGIN
  IF (SELECT count(*) FROM pg_proc p WHERE p.oid IN (
      'private.is_github_production_website_observer_v1()'::regprocedure,
      'private.read_github_production_website_observer_job_v1(uuid,text,text,uuid,uuid)'::regprocedure,
      'private.read_github_production_website_observer_effect_v1(uuid,integer,uuid,text,text)'::regprocedure,
      'private.record_github_production_website_observer_serving_v1(uuid,integer,uuid,text,text,jsonb)'::regprocedure)
      AND p.proowner=current_user::regrole AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])<>4
  THEN RAISE EXCEPTION 'Production website observer installation must remain owner-only'; END IF;
END
$acl$;
