-- Qualification only. The original Trust custodian supplies the independent
-- current decision lock on this primary. No approval issuer or grant is installed.
BEGIN;

DO $preimage$
DECLARE
  writer regprocedure := to_regprocedure(
    'cloud_accounts.record_repository_binding_operation_v3(uuid,uuid,uuid,text,text,text,uuid,uuid,text,text,text,text,text,text,text,text,uuid,text,timestamptz)');
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE oid=current_user::regrole
    AND NOT (rolcanlogin OR rolsuper OR rolbypassrls))
    OR NOT EXISTS (SELECT FROM pg_namespace WHERE nspname='cloud_accounts' AND nspowner=current_user::regrole)
    OR NOT EXISTS (SELECT FROM pg_proc WHERE oid=writer AND proowner=current_user::regrole
      AND NOT prosecdef AND provolatile='v'
      AND proacl=ARRAY[makeaclitem(proowner,proowner,'EXECUTE',false)]
      AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')=
        '21a4e40666c29b5e9d4927eefabb3ee85ff54107aec653c4713521f9c2366a44') THEN
    RAISE EXCEPTION 'Exact confined GitHub binding writer required';
  END IF;
END
$preimage$;

CREATE FUNCTION cloud_accounts.record_approved_github_connect_v1(
  operation_id uuid, actor uuid, org uuid, project text, app text, environment text,
  expected_binding uuid, approval_receipt_id uuid, evidence text, source_id text, source_name text,
  source_ref text, reviewed_commit text, github_receipt uuid, github_installation text, provider_valid_until timestamptz
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $connect$
DECLARE
  decision_lock regprocedure;
  registered_source text;
  membership_revision uuid;
  project_grant_revision uuid;
  approval_valid_until timestamptz;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' OR pg_is_in_recovery()
    OR num_nonnulls(operation_id,actor,org,project,app,environment,approval_receipt_id,evidence,
      source_id,source_name,source_ref,reviewed_commit,github_receipt,github_installation,provider_valid_until)<>15
    OR environment<>'preview' OR NOT isfinite(provider_valid_until) OR provider_valid_until<=clock_timestamp()
    OR approval_receipt_id=github_receipt THEN RETURN NULL; END IF;

  decision_lock := to_regprocedure('paige_trust.lock_cloud_github_connect_decision_v1(uuid,text,jsonb)');
  IF NOT EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid=decision_lock AND n.nspname='paige_trust' AND p.proowner=n.nspowner
      AND p.proowner<>current_user::regrole AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND p.prosecdef AND p.provolatile='v' AND NOT p.proretset AND p.prorettype='timestamptz'::regtype
      AND has_schema_privilege(n.oid,'USAGE') AND has_function_privilege(p.oid,'EXECUTE')
      AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE a.grantee NOT IN (p.proowner,current_user::regrole)
          OR (a.grantee=current_user::regrole AND a.is_grantable))
  ) THEN RETURN NULL; END IF;

  -- Match the original writer's lock order and retain these locks through
  -- the Trust decision lock and v3 write in the same transaction.
  SELECT m.work_authority_revision,g.work_authority_revision INTO membership_revision,project_grant_revision
  FROM cloud_accounts.registry_grants g JOIN cloud_accounts.memberships m
    ON (m.organization_id,m.account_id)=(g.organization_id,g.account_id)
  WHERE (g.organization_id,g.project_id,g.account_id)=(org,project,actor)
    AND g.role='owner' AND m.revoked_at IS NULL
  FOR SHARE OF g,m;
  IF NOT FOUND OR num_nonnulls(membership_revision,project_grant_revision)<>2 THEN RETURN NULL; END IF;

  SELECT a.source_repository INTO registered_source
  FROM cloud_accounts.registry_targets t JOIN cloud_accounts.registry_applications a
    ON (a.organization_id,a.project_id,a.id)=(t.organization_id,t.project_id,t.application_id)
  WHERE (t.organization_id,t.project_id,t.application_id,t.environment_id)=(org,project,app,environment)
  FOR UPDATE OF t FOR SHARE OF a;
  IF NOT FOUND OR lower(registered_source) IS DISTINCT FROM lower(source_name) THEN RETURN NULL; END IF;

  PERFORM 1 FROM cloud_accounts.github_repository_installation_receipts i
  WHERE i.id=github_receipt AND i.requester=actor
    AND (i.organization_id,i.project_id,i.application_id,i.environment_id)=(org,project,app,environment)
    AND (i.installation_id,i.repository_id,i.repository)=(github_installation,source_id,lower(source_name))
  FOR SHARE;
  IF NOT FOUND OR provider_valid_until<=clock_timestamp() THEN RETURN NULL; END IF;

  approval_valid_until := paige_trust.lock_cloud_github_connect_decision_v1(approval_receipt_id,evidence,
    jsonb_build_object('operationId',operation_id,'actor',actor,'organization',org,'project',project,
      'application',app,'environment',environment,'expectedBindingId',expected_binding,'repositoryId',source_id,
      'repository',lower(source_name),'ref',source_ref,'commit',reviewed_commit,'installationId',github_installation,
      'consentReceiptId',github_receipt,'accountsMembershipRevision',membership_revision,
      'accountsProjectGrantRevision',project_grant_revision));
  IF (isfinite(approval_valid_until) AND approval_valid_until>clock_timestamp()) IS DISTINCT FROM true
    OR provider_valid_until<=clock_timestamp() THEN RETURN NULL; END IF;

  RETURN cloud_accounts.record_repository_binding_operation_v3(operation_id,actor,org,project,app,environment,
    expected_binding,approval_receipt_id,evidence,source_id,source_name,source_ref,NULL,reviewed_commit,
    'paige-github-app.v1',NULL,github_receipt,github_installation,least(approval_valid_until,provider_valid_until));
END
$connect$;

REVOKE EXECUTE ON FUNCTION cloud_accounts.record_approved_github_connect_v1(
  uuid,uuid,uuid,text,text,text,uuid,uuid,text,text,text,text,text,uuid,text,timestamptz)
FROM PUBLIC,paige_cloud_account_runtime;

DO $acl$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_proc WHERE oid=
    'cloud_accounts.record_approved_github_connect_v1(uuid,uuid,uuid,text,text,text,uuid,uuid,text,text,text,text,text,uuid,text,timestamptz)'::regprocedure
    AND proacl=ARRAY[makeaclitem(proowner,proowner,'EXECUTE',false)]) THEN
    RAISE EXCEPTION 'Connect effect requires confined owner-only ACL';
  END IF;
END
$acl$;
COMMIT;
