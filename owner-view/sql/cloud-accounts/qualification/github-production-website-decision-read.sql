-- Authoritative saved production review decision for the confined admission
-- runtime. It projects the original Trust decision row; it does not create or
-- extend authority, and the caller must still verify the run evidence.
CREATE FUNCTION paige_trust.read_github_production_website_decision_for_accounts_v1(
  _actor uuid,_tenant uuid,_project text,_app text,_review uuid,_operation uuid
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $read$
DECLARE
  decision jsonb;
BEGIN
  IF current_user<>'paige_cloud_trust_owner' OR session_user<>'paige_cloud_website_admit_runtime'
    OR pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_actor,_tenant,_project,_app,_review,_operation)<>6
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

  SELECT jsonb_build_object('status','current','actor',r.requester_id,
    'reviewId',r.authority->>'reviewId','operationId',r.operation_id,'grantId',r.id,
    'scope',jsonb_build_object('organization',r.tenant_id,'project',r.projection->>'project',
      'application',r.projection->>'application','environment','production'),
    'validUntil',to_char(r.valid_until AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'source',r.projection,'approval',r.authority)
  INTO decision
  FROM paige_trust.cloud_source_dispatch_decisions r
  WHERE (r.requester_id,r.sponsor_id,r.tenant_id,r.operation_id)=(_actor,_actor,_tenant,_operation)
    AND r.decision_family='github-production-review.v1'
    AND r.authority->>'reviewId'=_review::text
    AND (r.projection->>'project',r.projection->>'application',r.projection->>'environment')=(_project,_app,'production')
    AND r.withdrawn_at IS NULL AND r.valid_until>statement_timestamp() AND isfinite(r.valid_until)
    AND jsonb_typeof(r.authority->'evidence')='object'
  LIMIT 1;

  RETURN decision;
END
$read$;

REVOKE ALL ON FUNCTION paige_trust.read_github_production_website_decision_for_accounts_v1(
  uuid,uuid,text,text,uuid,uuid) FROM PUBLIC;
