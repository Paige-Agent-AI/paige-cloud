-- An original Accounts release custodian retains independently verified
-- serving and signed-artifact evidence. Work alone enriches its incumbent.
DO $owner$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR NOT EXISTS (SELECT FROM pg_namespace n JOIN pg_roles r ON r.oid=n.nspowner
      WHERE n.nspname='cloud_accounts' AND r.oid=current_user::regrole
        AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls))
  THEN RAISE EXCEPTION 'Original confined Accounts owner required'; END IF;
END
$owner$;

CREATE TABLE cloud_accounts.github_production_website_incumbent_evidence (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  project_id text NOT NULL,
  application_id text NOT NULL,
  environment_id text NOT NULL DEFAULT 'production' CHECK (environment_id='production'),
  actor_id uuid NOT NULL REFERENCES cloud_accounts.accounts(id),
  release_id uuid NOT NULL,
  binding_id uuid NOT NULL REFERENCES cloud_accounts.repository_bindings(id),
  membership_revision uuid NOT NULL,
  project_grant_revision uuid NOT NULL,
  provider_target jsonb NOT NULL,
  incumbent jsonb NOT NULL,
  source jsonb NOT NULL,
  artifact jsonb NOT NULL,
  object_versions jsonb NOT NULL,
  signature_receipt_sha256 text NOT NULL CHECK (signature_receipt_sha256 ~ '^[a-f0-9]{64}$'),
  serving_receipt_sha256 text NOT NULL CHECK (serving_receipt_sha256 ~ '^[a-f0-9]{64}$'),
  evidence_sha256 text NOT NULL CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$'),
  observed_at timestamptz NOT NULL CHECK (isfinite(observed_at)),
  valid_until timestamptz NOT NULL CHECK (isfinite(valid_until) AND valid_until>observed_at),
  withdrawn_at timestamptz CHECK (isfinite(withdrawn_at) AND withdrawn_at>=observed_at),
  FOREIGN KEY (organization_id,project_id,application_id,environment_id) REFERENCES cloud_accounts.registry_targets
);

-- Called only from the original Work owner path. This independently binds
-- the exact provider observation to current membership, source and HTTPS.
CREATE FUNCTION cloud_accounts.lock_github_production_website_incumbent_provenance_v1(
  _actor uuid,_tenant uuid,_project text,_app text,_release uuid,_evidence uuid,_sha text,_target jsonb,_incumbent jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $proof$
DECLARE
  e cloud_accounts.github_production_website_incumbent_evidence%ROWTYPE;
  scope jsonb := jsonb_build_object('organization',_tenant,'project',_project,'application',_app,'environment','production');
  cutoff timestamptz;
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_actor,_tenant,_project,_app,_release,_evidence,_sha,_target,_incumbent)<>9
    OR _sha !~ '^[a-f0-9]{64}$' OR _target->'scope' IS DISTINCT FROM scope
    OR jsonb_typeof(_target) IS DISTINCT FROM 'object' OR pg_column_size(_target)>4096
    OR jsonb_typeof(_incumbent) IS DISTINCT FROM 'object' OR pg_column_size(_incumbent)>524288
    OR _incumbent->>'releaseId' IS DISTINCT FROM _release::text OR _incumbent ?| ARRAY['source','artifact','limits']
    OR jsonb_typeof(_incumbent->'inventory') IS DISTINCT FROM 'array' OR _incumbent->'inventory'='[]'::jsonb
  THEN RETURN NULL; END IF;

  SELECT * INTO e FROM cloud_accounts.github_production_website_incumbent_evidence p
  WHERE (p.id,p.organization_id,p.project_id,p.application_id,p.actor_id,p.release_id,p.evidence_sha256)
    =(_evidence,_tenant,_project,_app,_actor,_release,_sha)
    AND p.withdrawn_at IS NULL AND p.observed_at<=clock_timestamp() AND p.valid_until>clock_timestamp() FOR SHARE;
  IF NOT FOUND OR e.provider_target IS DISTINCT FROM _target OR e.incumbent IS DISTINCT FROM _incumbent
    OR e.source->'commit' IS DISTINCT FROM _incumbent->'commit'
    OR jsonb_typeof(e.object_versions) IS DISTINCT FROM 'array'
    OR jsonb_array_length(e.object_versions)<>jsonb_array_length(_incumbent->'inventory')
  THEN RETURN NULL; END IF;

  -- Each attested inventory member must have its own exact, observed version.
  IF EXISTS (SELECT FROM jsonb_array_elements(e.object_versions) WITH ORDINALITY v(version,n)
    JOIN jsonb_array_elements(_incumbent->'inventory') WITH ORDINALITY f(file,n) USING(n)
    WHERE (jsonb_typeof(version)='object' AND version-ARRAY['path','versionId']='{}'::jsonb
      AND version->'path'=file->'path' AND jsonb_typeof(version->'versionId')='string'
      AND length(version->>'versionId') BETWEEN 1 AND 1024 AND version->>'versionId'<>'null') IS DISTINCT FROM true)
  THEN RETURN NULL; END IF;

  SELECT least(e.valid_until,a.funded_until) INTO cutoff
  FROM cloud_accounts.memberships m JOIN cloud_accounts.registry_grants g USING(organization_id,account_id)
  JOIN cloud_accounts.registry_targets t ON (t.organization_id,t.project_id)=(g.organization_id,g.project_id)
  JOIN cloud_accounts.registry_applications app ON (app.organization_id,app.project_id,app.id)=
    (t.organization_id,t.project_id,t.application_id)
  JOIN cloud_accounts.repository_bindings b ON (b.organization_id,b.project_id,b.application_id,b.environment_id)=
    (t.organization_id,t.project_id,t.application_id,t.environment_id)
  JOIN cloud_accounts.github_repository_installation_receipts i ON i.id=b.github_installation_receipt_id
    AND (i.organization_id,i.project_id,i.application_id,i.environment_id,i.repository_id,i.repository)=
      (b.organization_id,b.project_id,b.application_id,b.environment_id,b.repository_id,lower(b.repository))
  JOIN cloud_accounts.managed_dns_bindings d ON (d.organization_id,d.project_id,d.application_id,d.environment_id)=
    (t.organization_id,t.project_id,t.application_id,t.environment_id)
  JOIN cloud_accounts.github_production_website_allowances a ON (a.organization_id,a.project_id,a.application_id,a.environment_id)=
    (t.organization_id,t.project_id,t.application_id,t.environment_id)
  WHERE (m.organization_id,m.account_id,t.project_id,t.application_id,t.environment_id)=(_tenant,_actor,_project,_app,'production')
    AND m.revoked_at IS NULL AND g.role='owner' AND (m.work_authority_revision,g.work_authority_revision)=
      (e.membership_revision,e.project_grant_revision)
    AND b.id=e.binding_id AND b.revoked_at IS NULL AND b.delivery_method='paige-github-app.v1'
    AND lower(app.source_repository)=lower(b.repository) AND (b.repository_id,b.ref)=(e.source->>'repositoryId',e.source->>'ref')
    AND i.requester=_actor AND i.recorded_at<=b.recorded_at
    AND d.revoked_at IS NULL AND d.verified_at<=clock_timestamp()
    AND (d.domain,d.edge_distribution_id,d.certificate_id::text,d.revision::text)=
      ((_target->>'hostname')||'.',_target->>'distributionId',_target->>'certificateId',_target->>'httpsBindingRevision')
    AND a.closed_at IS NULL FOR SHARE OF m,g,t,app,b,i,d,a;
  IF (isfinite(cutoff) AND cutoff>clock_timestamp()) IS DISTINCT FROM true THEN RETURN NULL; END IF;

  RETURN jsonb_build_object('cutoff',cutoff,'providerTarget',e.provider_target,'incumbent',e.incumbent,
    'source',e.source,'artifact',e.artifact);
END
$proof$;

REVOKE ALL ON cloud_accounts.github_production_website_incumbent_evidence FROM PUBLIC,anon,authenticated,service_role,paige_cloud_account_runtime;
REVOKE ALL ON FUNCTION cloud_accounts.lock_github_production_website_incumbent_provenance_v1(uuid,uuid,text,text,uuid,uuid,text,jsonb,jsonb)
  FROM PUBLIC;

DO $acl$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_class c WHERE c.oid='cloud_accounts.github_production_website_incumbent_evidence'::regclass
      AND c.relowner=current_user::regrole AND coalesce(c.relacl,acldefault('r',c.relowner))=acldefault('r',c.relowner))
    OR NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid=
        'cloud_accounts.lock_github_production_website_incumbent_provenance_v1(uuid,uuid,text,text,uuid,uuid,text,jsonb,jsonb)'::regprocedure
      AND p.proowner=current_user::regrole AND p.prosecdef
      AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])
  THEN RAISE EXCEPTION 'Original Accounts incumbent evidence requires owner-only ACLs'; END IF;
END
$acl$;
