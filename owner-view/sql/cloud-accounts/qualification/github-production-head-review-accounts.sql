-- Confined delivery of one authenticated reviewer's head decision. The
-- original scoped writer still locks the exact grant and records the vote;
-- this wrapper only supplies the fixed session boundary.
CREATE FUNCTION paige_trust.record_github_production_head_review_for_accounts_v1(
  _grant uuid,_tenant uuid,_review uuid,_head jsonb,_class text,_actor uuid,_role text,_decision text,
  _observed_at timestamp with time zone
) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $record$
BEGIN
  IF current_user<>'paige_cloud_trust_owner' OR session_user<>'paige_cloud_website_admit_runtime'
    OR pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_grant,_tenant,_review,_head,_class,_actor,_role,_decision,_observed_at)<>9
    OR jsonb_typeof(_head) IS DISTINCT FROM 'object' OR pg_column_size(_head)>4096
    OR _head->>'environment' IS DISTINCT FROM 'production' OR _head->>'organization' IS DISTINCT FROM _tenant::text
    OR NOT EXISTS (SELECT FROM pg_roles r WHERE r.rolname=session_user AND r.rolcanlogin
      AND NOT (r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication))
    OR (SELECT CASE count(*)
      WHEN 0 THEN true
      WHEN 1 THEN bool_and(m.roleid=session_user::regrole
        AND m.member=to_regrole('cloud_migration_admin') AND m.grantor=to_regrole('rdsadmin')
        AND m.admin_option AND NOT (m.set_option OR m.inherit_option)
        AND NOT pg_has_role(m.member,m.roleid,'SET') AND NOT pg_has_role(m.member,m.roleid,'USAGE'))
      ELSE false END FROM pg_auth_members m WHERE session_user::regrole IN (m.member,m.roleid)) IS DISTINCT FROM true
  THEN RETURN 'denied'; END IF;
  RETURN paige_trust.record_github_production_scoped_head_review_v1(
    _grant,_tenant,_review,_head,_class,_actor,_role,_decision,_observed_at);
END
$record$;

REVOKE ALL ON FUNCTION paige_trust.record_github_production_head_review_for_accounts_v1(
  uuid,uuid,uuid,jsonb,text,uuid,text,text,timestamp with time zone) FROM PUBLIC;
