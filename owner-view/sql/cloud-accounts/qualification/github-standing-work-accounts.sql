-- Isolated qualification. Installs without granting an application or Work caller access.
BEGIN;

DO $owner$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolcanlogin OR rolsuper OR rolbypassrls))
     OR EXISTS (
       SELECT 1 FROM pg_class
       WHERE oid IN ('cloud_accounts.repository_bindings'::regclass,
         'cloud_accounts.github_repository_installation_receipts'::regclass,
         'cloud_accounts.accounts'::regclass,
         'cloud_accounts.memberships'::regclass,
         'cloud_accounts.registry_grants'::regclass,
         'cloud_accounts.registry_targets'::regclass,
         'cloud_accounts.registry_applications'::regclass)
       AND relowner <> current_user::regrole
     ) THEN
    RAISE EXCEPTION 'Cloud GitHub binding qualification requires the confined Accounts owner';
  END IF;
END
$owner$;

ALTER TABLE cloud_accounts.repository_bindings
  ADD COLUMN github_installation_receipt_id uuid REFERENCES cloud_accounts.github_repository_installation_receipts(id),
  DROP CONSTRAINT repository_bindings_delivery_method,
  ADD CONSTRAINT repository_bindings_delivery_method CHECK (
    (delivery_method = 'codeconnections.v1' AND connection_arn IS NOT NULL
      AND workflow_path IS NULL AND github_installation_receipt_id IS NULL)
    OR (delivery_method = 'github-actions-oidc.v1' AND connection_arn IS NULL
      AND workflow_path IS NOT NULL AND workflow_path ~ '^\.github/workflows/[A-Za-z0-9][A-Za-z0-9_.-]{0,119}\.ya?ml$'
      AND github_installation_receipt_id IS NULL)
    OR (delivery_method = 'paige-github-app.v1' AND connection_arn IS NULL
      AND workflow_path IS NULL AND github_installation_receipt_id IS NOT NULL AND environment_id = 'preview')
  );

-- SQL projection of the original stableRunId inputs. Work keeps the original registrar.
CREATE FUNCTION cloud_accounts.github_build_operation_id_v1(org uuid, binding uuid, ref text, commit_id text)
RETURNS uuid LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $operation$
  WITH material AS (
    SELECT convert_to('paige.capability-run.v1', 'UTF8') || decode('00', 'hex')
      || convert_to('5', 'UTF8') || decode('00', 'hex')
      || convert_to('cloud.github.build.v1', 'UTF8') || decode('00', 'hex')
      || convert_to(org::text, 'UTF8') || decode('00', 'hex')
      || convert_to(binding::text, 'UTF8') || decode('00', 'hex')
      || convert_to(ref, 'UTF8') || decode('00', 'hex') || convert_to(commit_id, 'UTF8') AS bytes
  ), digest AS (
    SELECT substring(sha256(bytes) FOR 16) AS bytes FROM material
  )
  SELECT encode(set_byte(set_byte(bytes, 6, (get_byte(bytes, 6) & 15) | 80),
    8, (get_byte(bytes, 8) & 63) | 128), 'hex')::uuid FROM digest
$operation$;

-- The original registrar uses this untrusted hint before the native identity
-- lock. Registration must later compare the locked Accounts/Trust actor.
CREATE FUNCTION cloud_accounts.read_github_standing_work_principal_v1(_operation uuid, _claim jsonb)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $principal$
  SELECT i.requester
  FROM cloud_accounts.repository_bindings b
  JOIN cloud_accounts.github_repository_installation_receipts i ON i.id = b.github_installation_receipt_id
  JOIN cloud_accounts.registry_targets t
    ON (t.organization_id,t.project_id,t.application_id,t.environment_id)
       = (b.organization_id,b.project_id,b.application_id,b.environment_id)
  JOIN cloud_accounts.registry_applications a
    ON (a.organization_id,a.project_id,a.id) = (t.organization_id,t.project_id,t.application_id)
  WHERE b.id = CASE WHEN _claim->>'bindingId' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
                   THEN (_claim->>'bindingId')::uuid END
    AND b.revoked_at IS NULL AND b.delivery_method = 'paige-github-app.v1'
    AND (b.organization_id::text,b.project_id,b.application_id,b.environment_id)
        = (_claim->>'organization',_claim->>'project',_claim->>'application',_claim->>'environment')
    AND (b.repository_id,b.ref) = (_claim->>'repositoryId',_claim->>'ref')
    AND (i.organization_id,i.project_id,i.application_id,i.environment_id)
        = (b.organization_id,b.project_id,b.application_id,b.environment_id)
    AND (i.installation_id,i.repository_id,i.repository)
        = (_claim->>'installationId',b.repository_id,lower(a.source_repository))
    AND lower(b.repository) = i.repository AND i.recorded_at <= b.recorded_at
    AND _claim->>'commit' ~ '^[a-f0-9]{40}$' AND _claim->>'commit' <> repeat('0',40)
    AND _operation = cloud_accounts.github_build_operation_id_v1(b.organization_id,b.id,b.ref,_claim->>'commit')
$principal$;

-- A publication and a Work registration consume the same locked Accounts snapshot.
CREATE FUNCTION cloud_accounts.lock_github_deployment_decision_snapshot_v1(_scope jsonb,_actor uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $snapshot$
DECLARE
  keys constant text[] := ARRAY['organization','project','application','environment','bindingId','installationId','repositoryId','ref'];
  uuid_pattern constant text := '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$';
  org uuid;
  binding uuid;
  membership_revision uuid;
  project_grant_revision uuid;
  registered_repository text;
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' OR pg_is_in_recovery()
    OR _actor IS NULL OR jsonb_typeof(_scope) IS DISTINCT FROM 'object' OR pg_column_size(_scope)>4096
    OR NOT (_scope ?& keys) OR _scope-keys<>'{}'::jsonb THEN RETURN NULL; END IF;
  IF EXISTS (SELECT FROM jsonb_each(_scope) WHERE jsonb_typeof(value)<>'string')
    OR (_scope->>'organization') !~ uuid_pattern OR (_scope->>'bindingId') !~ uuid_pattern
    OR _scope->>'environment'<>'preview' THEN RETURN NULL; END IF;
  org := (_scope->>'organization')::uuid;
  binding := (_scope->>'bindingId')::uuid;

  SELECT m.work_authority_revision,g.work_authority_revision
    INTO membership_revision,project_grant_revision
  FROM cloud_accounts.accounts a
  JOIN cloud_accounts.memberships m ON m.account_id=a.id
  JOIN cloud_accounts.registry_grants g ON (g.organization_id,g.account_id)=(m.organization_id,m.account_id)
  WHERE a.id=_actor AND m.organization_id=org AND m.revoked_at IS NULL
    AND g.project_id=_scope->>'project' AND g.role='owner'
  FOR SHARE OF a,m,g;
  IF NOT FOUND OR membership_revision IS NULL OR project_grant_revision IS NULL THEN RETURN NULL; END IF;

  SELECT lower(a.source_repository) INTO registered_repository
  FROM cloud_accounts.registry_targets t
  JOIN cloud_accounts.registry_applications a
    ON (a.organization_id,a.project_id,a.id)=(t.organization_id,t.project_id,t.application_id)
  WHERE (t.organization_id,t.project_id,t.application_id,t.environment_id)
    =(org,_scope->>'project',_scope->>'application','preview')
  FOR SHARE OF t,a;
  IF NOT FOUND OR registered_repository IS NULL THEN RETURN NULL; END IF;

  PERFORM 1 FROM cloud_accounts.repository_bindings b
  JOIN cloud_accounts.github_repository_installation_receipts i ON i.id=b.github_installation_receipt_id
  WHERE b.id=binding AND b.revoked_at IS NULL AND b.delivery_method='paige-github-app.v1'
    AND (b.organization_id,b.project_id,b.application_id,b.environment_id)
        =(org,_scope->>'project',_scope->>'application','preview')
    AND (b.repository_id,lower(b.repository),b.ref)=(_scope->>'repositoryId',registered_repository,_scope->>'ref')
    AND (i.organization_id,i.project_id,i.application_id,i.environment_id)
        =(b.organization_id,b.project_id,b.application_id,b.environment_id)
    AND i.requester=_actor
    AND (i.installation_id,i.repository_id,i.repository)=(_scope->>'installationId',b.repository_id,registered_repository)
    AND i.recorded_at<=b.recorded_at
  FOR SHARE OF b,i;
  IF NOT FOUND THEN RETURN NULL; END IF;

  RETURN jsonb_build_object('actor',_actor,'scope',_scope,
    'accountsMembershipRevision',membership_revision,'accountsProjectGrantRevision',project_grant_revision);
END
$snapshot$;

CREATE FUNCTION cloud_accounts.lock_github_standing_work_registration_v1(_operation uuid, _claim jsonb)
RETURNS TABLE (operation_id uuid, native_tenant uuid, native_actor uuid, current_claim jsonb, valid_until timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $lock$
DECLARE
  claim_keys constant text[] := ARRAY['organization','project','application','environment',
    'bindingId','grantId','grantGeneration','installationId','repositoryId','ref','commit'];
  uuid_pattern constant text := '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$';
  org uuid;
  binding uuid;
  consent_principal uuid;
  snapshot jsonb;
  trust_lock regprocedure;
  authority record;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' OR pg_is_in_recovery()
     OR _operation IS NULL OR jsonb_typeof(_claim) IS DISTINCT FROM 'object' OR pg_column_size(_claim) > 4096
     OR NOT (_claim ?& claim_keys) OR _claim - claim_keys <> '{}'::jsonb THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT FROM jsonb_each(_claim) WHERE jsonb_typeof(value) <> 'string')
     OR (_claim->>'organization') !~ uuid_pattern OR (_claim->>'bindingId') !~ uuid_pattern
     OR (_claim->>'grantId') !~ uuid_pattern OR (_claim->>'grantGeneration') !~ '^[1-9][0-9]{0,18}$'
     OR (_claim->>'project') !~ '^[a-z0-9][a-z0-9-]{0,47}$'
     OR (_claim->>'application') !~ '^[a-z0-9][a-z0-9-]{0,47}$' OR _claim->>'environment' <> 'preview'
     OR (_claim->>'installationId') !~ '^[1-9][0-9]{0,19}$' OR (_claim->>'repositoryId') !~ '^[1-9][0-9]{0,19}$'
     OR (_claim->>'ref') !~ '^refs/heads/[A-Za-z0-9][A-Za-z0-9_/-]{0,119}$' OR (_claim->>'ref') ~ '//|/$|/-'
     OR (_claim->>'commit') !~ '^[a-f0-9]{40}$' OR _claim->>'commit' = repeat('0', 40) THEN
    RETURN;
  END IF;

  org := (_claim->>'organization')::uuid;
  binding := (_claim->>'bindingId')::uuid;
  IF cloud_accounts.github_build_operation_id_v1(org, binding, _claim->>'ref', _claim->>'commit') <> _operation THEN
    RETURN;
  END IF;

  -- Resolve a candidate identity from the protected consent receipt. The
  -- locked binding read below must resolve the same identity. The unlocked
  -- hint alone has no authority.
  consent_principal := cloud_accounts.read_github_standing_work_principal_v1(_operation, _claim);
  IF consent_principal IS NULL THEN RETURN; END IF;

  snapshot := cloud_accounts.lock_github_deployment_decision_snapshot_v1(
    _claim-ARRAY['grantId','grantGeneration','commit'],consent_principal);
  IF snapshot IS NULL THEN RETURN; END IF;

  -- Original Trust owns the standing decision and linked native principal.
  -- Zero, ambiguous, expired or mismatched decisions never authorize registration.
  IF NOT EXISTS (
    SELECT 1 FROM pg_namespace n WHERE n.nspname = 'paige_trust' AND has_schema_privilege(n.oid, 'USAGE')
  ) THEN RETURN; END IF;
  trust_lock := to_regprocedure('paige_trust.lock_cloud_github_deployment_decision_v1(uuid,jsonb)');
  IF trust_lock IS NULL OR NOT has_function_privilege(trust_lock::oid, 'EXECUTE') THEN RETURN; END IF;
  BEGIN
    SELECT * INTO STRICT authority
    FROM paige_trust.lock_cloud_github_deployment_decision_v1(_operation, _claim);
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RETURN;
  END;
  IF authority.operation_id IS DISTINCT FROM _operation OR authority.native_tenant IS DISTINCT FROM org
      OR authority.native_actor IS DISTINCT FROM consent_principal OR authority.current_claim IS DISTINCT FROM _claim
      OR authority.accounts_membership_revision::text IS DISTINCT FROM snapshot->>'accountsMembershipRevision'
      OR authority.accounts_project_grant_revision::text IS DISTINCT FROM snapshot->>'accountsProjectGrantRevision'
      OR (isfinite(authority.valid_until) AND authority.valid_until > clock_timestamp()) IS DISTINCT FROM true THEN
    RETURN;
  END IF;

  RETURN QUERY SELECT _operation, org, authority.native_actor, _claim, authority.valid_until;
END
$lock$;

REVOKE EXECUTE ON FUNCTION cloud_accounts.github_build_operation_id_v1(uuid,uuid,text,text),
  cloud_accounts.read_github_standing_work_principal_v1(uuid,jsonb),
  cloud_accounts.lock_github_deployment_decision_snapshot_v1(jsonb,uuid),
  cloud_accounts.lock_github_standing_work_registration_v1(uuid,jsonb) FROM PUBLIC, paige_cloud_account_runtime;

DO $acl$
BEGIN
  IF (SELECT count(*) FROM pg_proc
      WHERE oid IN ('cloud_accounts.github_build_operation_id_v1(uuid,uuid,text,text)'::regprocedure,
                    'cloud_accounts.read_github_standing_work_principal_v1(uuid,jsonb)'::regprocedure,
                    'cloud_accounts.lock_github_deployment_decision_snapshot_v1(jsonb,uuid)'::regprocedure,
                    'cloud_accounts.lock_github_standing_work_registration_v1(uuid,jsonb)'::regprocedure)
        AND proacl = ARRAY[makeaclitem(proowner, proowner, 'EXECUTE', false)]) <> 4 THEN
    RAISE EXCEPTION 'Cloud GitHub qualification functions must be owner only';
  END IF;
END
$acl$;
COMMIT;
