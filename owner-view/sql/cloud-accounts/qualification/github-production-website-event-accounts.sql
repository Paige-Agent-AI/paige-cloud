-- Install as the original Accounts owner. The event login receives no grant
-- until its separate managed identity and full function roster are verified.
CREATE FUNCTION cloud_accounts.read_github_production_website_event_run_v1(
  _actor uuid,_tenant uuid,_project text,_app text,_review uuid,_operation uuid
) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $state$
  SELECT CASE WHEN session_user='paige_cloud_website_admit_runtime'
    AND current_user='paige_cloud_accounts_owner' AND NOT pg_is_in_recovery()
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
    THEN cloud_accounts.lock_github_production_website_run_state_v1(_actor,_tenant,_project,_app,_review,_operation)
  END
$state$;

REVOKE ALL ON FUNCTION cloud_accounts.read_github_production_website_event_run_v1(uuid,uuid,text,text,uuid,uuid) FROM PUBLIC;
DO $acl$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery() OR NOT EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid='cloud_accounts.read_github_production_website_event_run_v1(uuid,uuid,text,text,uuid,uuid)'::regprocedure
      AND p.proowner=n.nspowner AND p.proowner=current_user::regrole
      AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND p.prosecdef AND p.provolatile='v'
      AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])
  THEN RAISE EXCEPTION 'Original Accounts event carrier owner and ACL required'; END IF;
END
$acl$;
