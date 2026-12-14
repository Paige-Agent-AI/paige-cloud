-- The event worker verifies the GitHub run and archive before invoking this
-- fixed callback. No browser, generic Work or publisher receives this port.
CREATE FUNCTION cloud_accounts.finalize_github_production_website_event_v1(
  _tenant uuid,_actor uuid,_project text,_app text,_review uuid,_operation uuid,_grant uuid,_binding uuid,
  _source jsonb,_approval jsonb,_website jsonb,_proof jsonb,_review_until timestamptz,_package_until timestamptz
) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $finalize$
DECLARE
  issuer oid;
  project_policy jsonb;
  result text;
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR session_user<>'paige_cloud_website_admit_runtime'
    OR pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_tenant,_actor,_project,_app,_review,_operation,_grant,_binding,
      _source,_approval,_website,_proof,_review_until,_package_until)<>14
    OR NOT EXISTS (SELECT FROM pg_roles r WHERE r.rolname=session_user AND r.rolcanlogin
      AND NOT (r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication))
    OR (SELECT CASE count(*)
      WHEN 0 THEN true
      WHEN 1 THEN bool_and(m.roleid=session_user::regrole
        AND m.member=to_regrole('cloud_migration_admin') AND m.grantor=to_regrole('rdsadmin')
        AND m.admin_option AND NOT (m.set_option OR m.inherit_option)
        AND NOT pg_has_role(m.member,m.roleid,'SET') AND NOT pg_has_role(m.member,m.roleid,'USAGE'))
      ELSE false END FROM pg_auth_members m WHERE session_user::regrole IN (m.member,m.roleid)) IS DISTINCT FROM true
    OR (isfinite(_review_until) AND isfinite(_package_until) AND least(_review_until,_package_until)>clock_timestamp())
      IS DISTINCT FROM true
    OR (_source->>'organization',_source->>'project',_source->>'application',_source->>'environment',_source->>'bindingId')
      IS DISTINCT FROM (_tenant::text,_project,_app,'production',_binding::text)
    OR _approval->>'reviewId' IS DISTINCT FROM _review::text
    OR (_approval->>'reviewEvidenceSha256',_approval->>'ciEvidenceSha256')
      IS DISTINCT FROM (_proof->>'reviewEvidenceSha256',_proof->>'ciEvidenceSha256')
  THEN RETURN 'denied'; END IF;

  issuer := to_regprocedure('paige_trust.publish_github_production_website_review_for_accounts_v1(uuid,uuid,uuid,jsonb,jsonb,timestamptz)');
  IF NOT EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid=issuer AND p.proowner=n.nspowner AND r.rolname='paige_cloud_trust_owner'
      AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND p.prosecdef AND p.provolatile='v' AND p.prorettype='boolean'::regtype AND p.prokind='f' AND NOT p.proretset
      AND has_function_privilege(p.oid,'EXECUTE')
      AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE a.grantee NOT IN (p.proowner,current_user::regrole) OR a.is_grantable))
  THEN RETURN 'denied'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('cloud_github_build:'||_tenant::text||':'||_operation::text,0));
  IF _proof ? 'projectPolicyRevision' THEN
    project_policy := cloud_accounts.read_github_production_website_event_project_v1(
      _approval#>>'{evidence,evidenceInstallationId}',_source->>'repositoryId',_source->>'ref',_approval#>>'{evidence,workflowId}');
    IF (project_policy->>'projectPolicyRevision',project_policy->>'bindingId',project_policy->>'actor',
        project_policy#>>'{scope,organization}',project_policy#>>'{scope,project}',project_policy#>>'{scope,application}',
        project_policy->>'installationId',project_policy->>'workflowPath',project_policy->>'workflowSha256',project_policy->>'reviewMode',
        project_policy->>'connectionMode')
      IS DISTINCT FROM (_proof->>'projectPolicyRevision',_binding::text,_actor::text,_tenant::text,_project,_app,
        _source->>'installationId',_approval#>>'{evidence,workflowPath}',_approval#>>'{evidence,workflowSha256}',
        _approval#>>'{evidence,reviewMode}',_approval#>>'{evidence,connectionMode}')
      OR (greatest(_review_until,_package_until)<=(project_policy->>'validUntil')::timestamptz) IS DISTINCT FROM true
    THEN RETURN 'denied'; END IF;
  END IF;

  BEGIN
    IF paige_trust.publish_github_production_website_review_for_accounts_v1(
      _grant,_operation,_actor,_source,_approval,_review_until) IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Protected website review was denied' USING ERRCODE='42501';
    END IF;
    result := cloud_accounts.record_github_production_website_run_evidence_v1(
      _actor,_tenant,_project,_app,_review,_operation,_binding,_website,_proof-'projectPolicyRevision',_package_until);
    IF result IS NULL OR result NOT IN ('committed','same') THEN
      RAISE EXCEPTION 'Protected website evidence was denied' USING ERRCODE='42501';
    END IF;
    RETURN result;
  EXCEPTION WHEN insufficient_privilege THEN
    RETURN 'denied';
  END;
END
$finalize$;

REVOKE ALL ON FUNCTION cloud_accounts.finalize_github_production_website_event_v1(
  uuid,uuid,text,text,uuid,uuid,uuid,uuid,jsonb,jsonb,jsonb,jsonb,timestamptz,timestamptz) FROM PUBLIC;

DO $acl$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery() OR NOT EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid='cloud_accounts.finalize_github_production_website_event_v1(uuid,uuid,text,text,uuid,uuid,uuid,uuid,jsonb,jsonb,jsonb,jsonb,timestamptz,timestamptz)'::regprocedure
      AND p.proowner=n.nspowner AND p.proowner=current_user::regrole
      AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND p.prosecdef AND p.provolatile='v'
      AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])
  THEN RAISE EXCEPTION 'Original Accounts website finalization owner and ACL required'; END IF;
END
$acl$;
