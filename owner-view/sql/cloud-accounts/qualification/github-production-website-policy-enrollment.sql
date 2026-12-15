-- Governed enrollment of the production website artifact policy. The ordinary
-- Mission Control runtime configures the enrolled repository; the release
-- path only reads the result. Limits are configuration, validated against the
-- schema's hard structural bounds, never chosen by the release.
CREATE FUNCTION cloud_accounts.enroll_github_production_website_policy_v1(
  _actor uuid,_tenant uuid,_project text,_app text,_binding uuid,
  _evidence_installation_id text,_workflow_id text,_workflow_path text,_workflow_sha256 text,
  _review_mode text,_site_artifact_prefix text,_package_limits jsonb,_valid_until timestamp with time zone
) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $enroll$
DECLARE
  binding cloud_accounts.repository_bindings%ROWTYPE;
  receipt cloud_accounts.github_repository_installation_receipts%ROWTYPE;
  prior cloud_accounts.github_production_website_event_policies%ROWTYPE;
  revision uuid := gen_random_uuid();
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR session_user<>'paige_cloud_app'
    OR pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_actor,_tenant,_project,_app,_binding,_evidence_installation_id,_workflow_id,
      _workflow_path,_workflow_sha256,_review_mode,_site_artifact_prefix,_package_limits,_valid_until)<>13
    OR _project !~ '^[a-z0-9][a-z0-9-]{0,47}$' OR _app !~ '^[a-z0-9][a-z0-9-]{0,47}$'
    OR _evidence_installation_id !~ '^[1-9][0-9]{0,15}$' OR _workflow_id !~ '^[1-9][0-9]{0,15}$'
    OR _workflow_path !~ '^\.github/workflows/[A-Za-z0-9][A-Za-z0-9_.-]{0,119}\.ya?ml$'
    OR _workflow_sha256 !~ '^[a-f0-9]{64}$' OR _review_mode NOT IN ('agent','github')
    OR _site_artifact_prefix !~ '^[a-z0-9][a-z0-9-]{0,62}$'
    OR _valid_until<=clock_timestamp() OR _valid_until>clock_timestamp()+interval '90 days'
    OR NOT EXISTS (SELECT FROM pg_roles r WHERE r.rolname=session_user AND r.rolcanlogin
      AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication))
    OR (SELECT count(*) FROM pg_auth_members m WHERE m.member='paige_cloud_app'::regrole)<>1
    OR NOT EXISTS (SELECT FROM pg_auth_members m WHERE m.roleid='paige_cloud_account_runtime'::regrole
      AND m.member='paige_cloud_app'::regrole AND m.grantor=to_regrole('rdsadmin')
      AND m.inherit_option AND m.set_option AND NOT m.admin_option)
  THEN RETURN 'denied'; END IF;

  SELECT * INTO binding FROM cloud_accounts.repository_bindings b
  WHERE (b.id,b.organization_id,b.project_id,b.application_id,b.environment_id)
      =(_binding,_tenant,_project,_app,'production') AND b.revoked_at IS NULL
    AND EXISTS (SELECT FROM cloud_accounts.registry_targets t
      WHERE (t.organization_id,t.project_id,t.application_id,t.environment_id)=
        (b.organization_id,b.project_id,b.application_id,b.environment_id)
        AND lower(t.production_repository)=lower(b.repository))
    AND EXISTS (SELECT FROM cloud_accounts.memberships m
      WHERE (m.organization_id,m.account_id)=(_tenant,_actor) AND m.revoked_at IS NULL)
    AND EXISTS (SELECT FROM cloud_accounts.registry_grants g
      WHERE (g.organization_id,g.project_id,g.account_id)=(_tenant,_project,_actor) AND g.role='owner')
  FOR SHARE;
  IF NOT FOUND THEN RETURN 'denied'; END IF;
  SELECT * INTO receipt FROM cloud_accounts.github_repository_installation_receipts i
  WHERE i.id=binding.github_installation_receipt_id AND i.installation_id=_evidence_installation_id
    AND i.repository_id=binding.repository_id;
  IF NOT FOUND THEN RETURN 'denied'; END IF;

  SELECT * INTO prior FROM cloud_accounts.github_production_website_event_policies p
  WHERE p.binding_id=_binding FOR UPDATE;
  IF FOUND THEN
    IF prior.revoked_at IS NULL THEN
      RETURN CASE WHEN (prior.evidence_installation_id,prior.workflow_id,prior.workflow_path,
        prior.workflow_sha256,prior.review_mode,prior.site_artifact_prefix,prior.package_limits,prior.valid_until)
        IS NOT DISTINCT FROM (_evidence_installation_id,_workflow_id,_workflow_path,_workflow_sha256,
          _review_mode,_site_artifact_prefix,_package_limits,_valid_until) THEN 'same' ELSE 'denied' END;
    END IF;
  END IF;

  INSERT INTO cloud_accounts.github_production_website_event_policies
    (binding_id,revision,evidence_installation_id,workflow_id,workflow_path,workflow_sha256,review_mode,
     valid_until,revoked_at,site_artifact_prefix,package_limits)
  VALUES (_binding,revision,_evidence_installation_id,_workflow_id,_workflow_path,_workflow_sha256,_review_mode,
     _valid_until,NULL,_site_artifact_prefix,_package_limits)
  ON CONFLICT (binding_id) DO UPDATE SET revision=EXCLUDED.revision,
    evidence_installation_id=EXCLUDED.evidence_installation_id,workflow_id=EXCLUDED.workflow_id,
    workflow_path=EXCLUDED.workflow_path,workflow_sha256=EXCLUDED.workflow_sha256,review_mode=EXCLUDED.review_mode,
    valid_until=EXCLUDED.valid_until,revoked_at=NULL,site_artifact_prefix=EXCLUDED.site_artifact_prefix,
    package_limits=EXCLUDED.package_limits;
  RETURN 'recorded';
END
$enroll$;

REVOKE ALL ON FUNCTION cloud_accounts.enroll_github_production_website_policy_v1(
  uuid,uuid,text,text,uuid,text,text,text,text,text,text,jsonb,timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cloud_accounts.enroll_github_production_website_policy_v1(
  uuid,uuid,text,text,uuid,text,text,text,text,text,text,jsonb,timestamp with time zone) TO paige_cloud_app;
