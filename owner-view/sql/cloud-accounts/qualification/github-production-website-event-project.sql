-- Registered website release policy extends the existing repository binding.
-- Accounts owns policy writes. The event login only receives the scoped lookup
-- after the managed role and routine roster have been independently verified.
DO $owner$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR NOT EXISTS (SELECT FROM pg_namespace n JOIN pg_roles r ON r.oid=n.nspowner
      WHERE n.nspname='cloud_accounts' AND r.oid=current_user::regrole
        AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls))
  THEN RAISE EXCEPTION 'Original confined Accounts owner required'; END IF;
END
$owner$;

CREATE TABLE cloud_accounts.github_production_website_event_policies (
  binding_id uuid PRIMARY KEY REFERENCES cloud_accounts.repository_bindings(id),
  revision uuid NOT NULL UNIQUE,
  evidence_installation_id text NOT NULL CHECK (evidence_installation_id ~ '^[1-9][0-9]{0,15}$'),
  workflow_id text NOT NULL CHECK (workflow_id ~ '^[1-9][0-9]{0,15}$'),
  workflow_path text NOT NULL CHECK (workflow_path ~ '^\.github/workflows/[A-Za-z0-9][A-Za-z0-9_.-]{0,119}\.ya?ml$'),
  workflow_sha256 text NOT NULL CHECK (workflow_sha256 ~ '^[a-f0-9]{64}$'),
  review_mode text NOT NULL CHECK (review_mode IN ('agent','github')),
  valid_until timestamptz NOT NULL CHECK (isfinite(valid_until)),
  revoked_at timestamptz CHECK (isfinite(revoked_at))
);

CREATE INDEX github_production_website_event_policies_installation_workflow
  ON cloud_accounts.github_production_website_event_policies(evidence_installation_id,workflow_id)
  WHERE revoked_at IS NULL;

CREATE FUNCTION cloud_accounts.read_github_production_website_event_project_v1(
  _installation text,_repository text,_ref text,_workflow text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $project$
DECLARE
  enrolled record;
  cutoff timestamptz;
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR session_user<>'paige_cloud_website_admit_runtime'
    OR pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_installation,_repository,_ref,_workflow)<>4
    OR _installation !~ '^[1-9][0-9]{0,15}$' OR _repository !~ '^[1-9][0-9]{0,15}$'
    OR _workflow !~ '^[1-9][0-9]{0,15}$' OR _ref !~ '^refs/heads/[A-Za-z0-9][A-Za-z0-9_/-]{0,119}$' OR _ref ~ '//|/$|/-'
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

  -- A shared repository can enroll multiple projects. An event must match
  -- one unambiguous, current production policy before any GitHub API read.
  BEGIN
    SELECT b.organization_id,b.project_id,b.application_id,b.id AS binding_id,b.repository,
      i.requester,i.installation_id,p.revision,p.workflow_path,p.workflow_sha256,p.review_mode,
      p.valid_until,a.funded_until
    INTO STRICT enrolled
    FROM cloud_accounts.github_production_website_event_policies p
    JOIN cloud_accounts.repository_bindings b ON b.id=p.binding_id
    JOIN cloud_accounts.registry_targets t ON (t.organization_id,t.project_id,t.application_id,t.environment_id)=
      (b.organization_id,b.project_id,b.application_id,b.environment_id)
    JOIN cloud_accounts.registry_applications app ON (app.organization_id,app.project_id,app.id)=
      (t.organization_id,t.project_id,t.application_id)
    JOIN cloud_accounts.github_repository_installation_receipts i ON i.id=b.github_installation_receipt_id
      AND (i.organization_id,i.project_id,i.application_id,i.environment_id,i.repository_id,i.repository)=
        (b.organization_id,b.project_id,b.application_id,b.environment_id,b.repository_id,lower(b.repository))
    JOIN cloud_accounts.memberships m ON (m.organization_id,m.account_id)=(b.organization_id,i.requester)
    JOIN cloud_accounts.registry_grants g ON (g.organization_id,g.project_id,g.account_id)=
      (b.organization_id,b.project_id,i.requester)
    JOIN cloud_accounts.github_production_website_allowances a ON (a.organization_id,a.project_id,a.application_id,a.environment_id)=
      (t.organization_id,t.project_id,t.application_id,t.environment_id)
    WHERE (p.evidence_installation_id,b.repository_id,b.ref,p.workflow_id)=(_installation,_repository,_ref,_workflow)
      AND b.environment_id='production' AND b.delivery_method='paige-github-app.v1' AND b.revoked_at IS NULL
      AND lower(app.source_repository)=lower(b.repository) AND i.recorded_at<=b.recorded_at
      AND m.revoked_at IS NULL AND g.role='owner' AND p.revoked_at IS NULL AND a.closed_at IS NULL
      AND least(p.valid_until,a.funded_until)>clock_timestamp()
    FOR SHARE OF p,b,t,app,i,m,g,a;
  EXCEPTION WHEN no_data_found OR too_many_rows THEN RETURN NULL;
  END;
  cutoff := least(enrolled.valid_until,enrolled.funded_until);
  IF cutoff<=clock_timestamp() THEN RETURN NULL; END IF;

  RETURN jsonb_build_object('status','current','actor',enrolled.requester,'bindingId',enrolled.binding_id,
    'projectPolicyRevision',enrolled.revision,'repository',enrolled.repository,'repositoryId',_repository,
    'installationId',enrolled.installation_id,'evidenceInstallationId',_installation,'ref',_ref,
    'workflowId',_workflow,'workflowPath',enrolled.workflow_path,'workflowSha256',enrolled.workflow_sha256,
    'validUntil',cutoff,'scope',jsonb_build_object('organization',enrolled.organization_id,'project',enrolled.project_id,
      'application',enrolled.application_id,'environment','production'))
    || CASE WHEN enrolled.installation_id=_installation THEN '{"connectionMode":"unified"}'::jsonb ELSE '{}'::jsonb END
    || CASE WHEN enrolled.review_mode='agent' THEN '{"reviewMode":"agent"}'::jsonb ELSE '{}'::jsonb END;
END
$project$;

REVOKE ALL ON cloud_accounts.github_production_website_event_policies FROM PUBLIC,anon,authenticated,service_role,paige_cloud_account_runtime;
REVOKE ALL ON FUNCTION cloud_accounts.read_github_production_website_event_project_v1(text,text,text,text) FROM PUBLIC;

DO $acl$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_class c WHERE c.oid='cloud_accounts.github_production_website_event_policies'::regclass
      AND c.relowner=current_user::regrole AND coalesce(c.relacl,acldefault('r',c.relowner))=acldefault('r',c.relowner))
    OR NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid=
        'cloud_accounts.read_github_production_website_event_project_v1(text,text,text,text)'::regprocedure
      AND p.proowner=current_user::regrole AND p.prosecdef
      AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])
  THEN RAISE EXCEPTION 'Original Accounts event policy requires owner-only ACLs'; END IF;
END
$acl$;
