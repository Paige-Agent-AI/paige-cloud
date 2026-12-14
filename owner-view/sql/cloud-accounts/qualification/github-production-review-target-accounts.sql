-- Enrolled production review target for the confined admission runtime. It
-- returns the registered application, repository binding and installation;
-- GitHub state and the reviewer grant are checked by the caller.
CREATE FUNCTION cloud_accounts.read_github_production_review_target_v1(
  _repository_id text,_pull text,_head text,_tree text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $target$
DECLARE
  target jsonb;
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR session_user<>'paige_cloud_website_admit_runtime'
    OR pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed'
    OR (_repository_id ~ '^[1-9][0-9]{0,15}$') IS DISTINCT FROM true
    OR (_pull ~ '^[1-9][0-9]{0,15}$') IS DISTINCT FROM true
    OR (_head ~ '^[a-f0-9]{40}$' AND _head<>repeat('0',40)) IS DISTINCT FROM true
    OR (_tree ~ '^[a-f0-9]{40}$' AND _tree<>repeat('0',40)) IS DISTINCT FROM true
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

  SELECT jsonb_build_object('status','current','scope',t.provider_target->'scope',
    'repository',b.repository,'ref',b.ref,'bindingId',b.id,'installationId',i.installation_id,
    'authorGitHubId',i.github_user_id,'authorActor',i.requester,'repositoryId',b.repository_id)
  INTO target
  FROM cloud_accounts.repository_bindings b
  JOIN private.github_production_website_targets t
    ON (t.organization_id,t.project_id,t.application_id)=(b.organization_id,b.project_id,b.application_id)
  JOIN cloud_accounts.github_repository_installation_receipts i
    ON i.id=b.github_installation_receipt_id AND i.repository_id=b.repository_id
  WHERE b.repository_id=_repository_id AND b.environment_id='production' AND b.revoked_at IS NULL
    AND t.production_ref=b.ref AND t.provider_target->'scope'->>'environment'='production'
  ORDER BY i.recorded_at DESC
  LIMIT 1;

  RETURN target;
END
$target$;

REVOKE ALL ON FUNCTION cloud_accounts.read_github_production_review_target_v1(text,text,text,text) FROM PUBLIC;
