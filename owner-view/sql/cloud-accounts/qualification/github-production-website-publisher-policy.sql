-- Authoritative package policy for the confined production website publisher.
-- The admitted run evidence already binds the exact source upload, artifact,
-- limits and cutoff after independent review. This read projects that retained
-- record together with the enrolled repository binding and installation so the
-- publisher can re-fetch the same artifact and verify it against GitHub.
CREATE FUNCTION cloud_accounts.read_github_production_website_publisher_policy_v1(
  _repository_id text,_commit text,_run_id text,_run_attempt text,_artifact_id text,_artifact_sha256 text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $policy$
DECLARE
  policy jsonb;
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR session_user<>'paige_cloud_website_publish_runtime'
    OR pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed'
    OR (_repository_id ~ '^[1-9][0-9]{0,15}$') IS DISTINCT FROM true
    OR (_commit ~ '^[a-f0-9]{40}$' AND _commit<>repeat('0',40)) IS DISTINCT FROM true
    OR (_run_id ~ '^[1-9][0-9]{0,15}$') IS DISTINCT FROM true
    OR (_run_attempt ~ '^[1-9][0-9]{0,15}$') IS DISTINCT FROM true
    OR (_artifact_id ~ '^[1-9][0-9]{0,15}$') IS DISTINCT FROM true
    OR (_artifact_sha256 ~ '^[a-f0-9]{64}$') IS DISTINCT FROM true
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

  SELECT jsonb_build_object(
    'status','current',
    'scope',t.provider_target->'scope',
    'validUntil',to_char(r.valid_until AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'operationId',r.operation_id,
    'policyRevision',t.policy_revision,
    'bindingId',r.binding_id,
    'repository',b.repository,
    'repositoryId',r.website#>>'{source,repositoryId}',
    'ref',r.website#>>'{source,ref}',
    'commit',r.website#>>'{source,commit}',
    'workflowId',r.website#>>'{source,workflowId}',
    'runId',r.website#>>'{source,runId}',
    'runAttempt',r.website#>>'{source,runAttempt}',
    'installationId',i.installation_id,
    'evidenceInstallationId',i.installation_id,
    'connectionMode','unified',
    'artifacts',jsonb_build_object('site',r.website->'artifact'),
    'limits',jsonb_build_object('files',(r.website#>>'{limits,files}')::integer,
      'bytes',(r.website#>>'{limits,bytes}')::bigint,'archiveBytes',67108864)
  ) INTO policy
  FROM cloud_accounts.github_production_website_run_evidence r
  JOIN private.github_production_website_targets t
    ON (t.organization_id,t.project_id,t.application_id)=(r.organization_id,r.project_id,r.application_id)
  JOIN cloud_accounts.repository_bindings b
    ON b.id=r.binding_id AND (b.organization_id,b.project_id,b.application_id,b.environment_id)
      =(r.organization_id,r.project_id,r.application_id,r.environment_id)
    AND b.revoked_at IS NULL AND b.repository_id=r.website#>>'{source,repositoryId}'
  JOIN cloud_accounts.github_repository_installation_receipts i
    ON i.id=b.github_installation_receipt_id AND i.installation_id ~ '^[1-9][0-9]{0,15}$'
  WHERE (r.website#>>'{source,repositoryId}')=_repository_id
    AND (r.website#>>'{source,commit}')=_commit
    AND (r.website#>>'{source,runId}')=_run_id
    AND (r.website#>>'{source,runAttempt}')=_run_attempt
    AND (r.website#>>'{artifact,id}')=_artifact_id
    AND (r.website#>>'{artifact,sha256}')=_artifact_sha256
    AND r.environment_id='production'
    AND r.valid_until>clock_timestamp()
    AND t.production_ref=r.website#>>'{source,ref}'
  ORDER BY r.valid_until DESC
  LIMIT 1;

  RETURN policy;
END
$policy$;

REVOKE ALL ON FUNCTION cloud_accounts.read_github_production_website_publisher_policy_v1(
  text,text,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cloud_accounts.read_github_production_website_publisher_policy_v1(
  text,text,text,text,text,text) TO paige_cloud_website_publish_runtime;

DO $acl$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR has_function_privilege('paige_cloud_website_publish_runtime',
      'cloud_accounts.read_github_production_website_publisher_policy_v1(text,text,text,text,text,text)','EXECUTE')
      IS DISTINCT FROM true
    OR EXISTS (SELECT FROM pg_roles r WHERE r.rolname='paige_cloud_website_publish_runtime'
      AND (r.rolsuper OR r.rolinherit OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb))
  THEN RAISE EXCEPTION 'Production website publisher policy requires the confined publisher login'; END IF;
END
$acl$;
