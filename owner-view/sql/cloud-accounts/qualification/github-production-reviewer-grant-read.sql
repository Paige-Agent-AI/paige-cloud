-- Confined read of the current reviewer grant for one authenticated seat.
-- The original locker checks the exact class, actor and immutable role ID.
CREATE FUNCTION paige_trust.read_github_production_reviewer_grant_for_accounts_v1(
  _tenant uuid,_project text,_app text,_review uuid,_class text,_actor uuid,_role text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $grant$
BEGIN
  IF current_user<>'paige_cloud_trust_owner' OR session_user<>'paige_cloud_website_admit_runtime'
    OR pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_tenant,_project,_app,_review,_class,_actor,_role)<>7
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
  RETURN paige_trust.lock_github_production_reviewer_grant_v1(
    _tenant,_project,_app,_review,_class,_actor,_role);
END
$grant$;

REVOKE ALL ON FUNCTION paige_trust.read_github_production_reviewer_grant_for_accounts_v1(
  uuid,text,text,uuid,text,uuid,text) FROM PUBLIC;
