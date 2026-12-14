-- This owner-only projection supplies the protected GitHub Connect reviewer.
-- The original Connect effect repeats all authorization checks under its own locks.
BEGIN;

DO $owner$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner'
    OR NOT EXISTS (SELECT FROM pg_namespace n JOIN pg_roles r ON r.oid=n.nspowner
      WHERE n.nspname='cloud_accounts' AND r.rolname='paige_cloud_accounts_owner'
        AND NOT(r.rolcanlogin OR r.rolsuper OR r.rolbypassrls OR r.rolcreaterole
          OR r.rolcreatedb OR r.rolreplication))
  THEN RAISE EXCEPTION 'Exact confined Accounts owner required'; END IF;
END
$owner$;

CREATE FUNCTION cloud_accounts.read_github_connect_review_snapshot_v1(
  _actor uuid, _organization uuid, _project text, _application text, _environment text, _repository_id text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $review_snapshot$
DECLARE
  member_revision uuid;
  grant_revision uuid;
  registration jsonb;
  consent cloud_accounts.github_repository_installation_receipts%ROWTYPE;
  binding uuid;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' OR pg_is_in_recovery()
    OR num_nonnulls(_actor,_organization,_project,_application,_environment,_repository_id)<>6
    OR _environment<>'preview' OR _repository_id !~ '^[1-9][0-9]{0,19}$' THEN RETURN NULL; END IF;

  SELECT m.work_authority_revision,g.work_authority_revision INTO member_revision,grant_revision
  FROM cloud_accounts.registry_grants g JOIN cloud_accounts.memberships m
    ON (g.organization_id,g.account_id)=(m.organization_id,m.account_id)
  WHERE (g.organization_id,g.project_id,g.account_id)=(_organization,_project,_actor)
    AND g.role='owner' AND m.revoked_at IS NULL
  FOR SHARE OF g,m;
  IF NOT FOUND THEN RETURN NULL; END IF;

  PERFORM 1 FROM cloud_accounts.registry_targets t
  WHERE (t.organization_id,t.project_id,t.application_id,t.environment_id)=(_organization,_project,_application,_environment)
  FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  registration:=cloud_accounts.read_github_repository_installation_scope_v1(
    _actor,_organization,_project,_application,_environment);
  IF registration IS NULL OR (registration->>'repositoryId' IS NOT NULL
    AND registration->>'repositoryId'<>_repository_id) THEN RETURN NULL; END IF;

  SELECT i.* INTO consent FROM cloud_accounts.github_repository_installation_receipts i
  WHERE (i.organization_id,i.project_id,i.application_id,i.environment_id)=(_organization,_project,_application,_environment)
    AND i.requester=_actor AND i.repository_id=_repository_id
    AND i.repository=registration->>'repository' AND i.registration_witness=registration->>'witness'
    AND i.expires_at>clock_timestamp()
  ORDER BY i.recorded_at DESC,i.id DESC LIMIT 1 FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF EXISTS (
    SELECT FROM cloud_accounts.github_repository_installation_receipts i
    WHERE (i.organization_id,i.project_id,i.application_id,i.environment_id)=(_organization,_project,_application,_environment)
      AND i.requester=_actor AND i.repository_id=_repository_id AND i.repository=consent.repository
      AND i.registration_witness=consent.registration_witness AND i.expires_at>clock_timestamp()
      AND i.installation_id<>consent.installation_id
  ) THEN RETURN NULL; END IF;

  SELECT b.id INTO binding FROM cloud_accounts.repository_bindings b
  WHERE (b.organization_id,b.project_id,b.application_id,b.environment_id)=(_organization,_project,_application,_environment)
    AND b.revoked_at IS NULL
  FOR SHARE;
  IF consent.expires_at<=clock_timestamp() THEN RETURN NULL; END IF;

  RETURN jsonb_build_object('actor',_actor,'scope',jsonb_build_object('organization',_organization,
    'project',_project,'application',_application,'environment',_environment),
    'repositoryId',consent.repository_id,'repository',consent.repository,'installationId',consent.installation_id,
    'consentReceiptId',consent.id,'expectedBindingId',binding,'accountsMembershipRevision',member_revision,
    'accountsProjectGrantRevision',grant_revision,
    'consentExpiresAt',floor(extract(epoch FROM consent.expires_at)*1000)::bigint);
END
$review_snapshot$;

REVOKE ALL ON FUNCTION cloud_accounts.read_github_connect_review_snapshot_v1(uuid,uuid,text,text,text,text)
FROM PUBLIC,paige_cloud_account_runtime;

DO $closed$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_proc p
    WHERE p.oid='cloud_accounts.read_github_connect_review_snapshot_v1(uuid,uuid,text,text,text,text)'::regprocedure
      AND p.proowner='paige_cloud_accounts_owner'::regrole AND p.prosecdef
      AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])
  THEN RAISE EXCEPTION 'Cloud Connect review reader must be owner only'; END IF;
END
$closed$;

COMMIT;
