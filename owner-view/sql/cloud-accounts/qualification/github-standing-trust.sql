-- Qualification extension of the original Cloud Trust decision ledger.
-- App installation consent is not a decision. No publisher or runtime grant is installed.
BEGIN;

DO $trust_preimage$
DECLARE
  withdrawal regprocedure := to_regprocedure(
    'paige_trust.withdraw_cloud_source_dispatch_decision_v1(uuid,uuid,uuid,uuid,uuid)');
  expected constant text := 'c91a640b9ce0f04bd32baa9d9386f972abf8bc5d063d6b9dd53beb4df98a5b87';
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE oid=current_user::regrole
    AND NOT (rolcanlogin OR rolsuper OR rolbypassrls))
    OR NOT EXISTS (SELECT FROM pg_namespace WHERE nspname='paige_trust' AND nspowner=current_user::regrole)
    OR NOT EXISTS (SELECT FROM pg_class WHERE oid='paige_trust.cloud_source_dispatch_decisions'::regclass
      AND relowner=current_user::regrole AND relkind='r')
    OR NOT EXISTS (SELECT FROM pg_proc WHERE oid=withdrawal AND proowner=current_user::regrole
      AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')=expected) THEN
    RAISE EXCEPTION 'Original scoped Cloud Trust withdrawal and confined owner required';
  END IF;
END
$trust_preimage$;

ALTER TABLE paige_trust.cloud_source_dispatch_decisions
  ADD COLUMN decision_family text NOT NULL DEFAULT 'source-dispatch.v1',
  ADD COLUMN standing_binding_id uuid,
  ADD CONSTRAINT cloud_trust_decision_family CHECK (
    (decision_family='source-dispatch.v1' AND standing_binding_id IS NULL)
    OR (decision_family='github-preview-standing.v1' AND standing_binding_id IS NOT NULL
      AND id=operation_id AND requester_id=sponsor_id
      AND (projection IS NULL OR (projection->>'bindingId') IS NOT DISTINCT FROM standing_binding_id::text))
  );

CREATE UNIQUE INDEX cloud_github_standing_current_binding
  ON paige_trust.cloud_source_dispatch_decisions(tenant_id,standing_binding_id)
  WHERE decision_family='github-preview-standing.v1' AND withdrawn_at IS NULL;

-- Preserve all other statements and the existing function OID and ACL.
-- One-shot withdrawal must not withdraw a standing decision.
DO $separate_withdrawal$
DECLARE
  definition text := pg_get_functiondef(
    'paige_trust.withdraw_cloud_source_dispatch_decision_v1(uuid,uuid,uuid,uuid,uuid)'::regprocedure);
  anchor constant text := '= (decision_id, tenant, requester, sponsor, operation);';
BEGIN
  IF (length(definition)-length(replace(definition,anchor,'')))/length(anchor) <> 1 THEN
    RAISE EXCEPTION 'Original source withdrawal match is unavailable';
  END IF;
  EXECUTE replace(definition,anchor,rtrim(anchor,';') || E'\n    AND d.decision_family = ''source-dispatch.v1'';');
END
$separate_withdrawal$;

CREATE FUNCTION paige_trust.valid_cloud_github_standing_scope_v1(_scope jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $scope$
DECLARE
  keys constant text[] := ARRAY['organization','project','application','environment','bindingId','installationId','repositoryId','ref'];
  uuid_pattern constant text := '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$';
BEGIN
  IF jsonb_typeof(_scope) IS DISTINCT FROM 'object' OR pg_column_size(_scope)>4096
    OR NOT (_scope ?& keys) OR _scope-keys<>'{}'::jsonb THEN RETURN false; END IF;
  IF EXISTS (SELECT FROM jsonb_each(_scope) WHERE jsonb_typeof(value)<>'string') THEN RETURN false; END IF;
  RETURN _scope->>'organization' ~ uuid_pattern AND _scope->>'bindingId' ~ uuid_pattern
    AND _scope->>'project' ~ '^[a-z0-9][a-z0-9-]{0,47}$' AND _scope->>'application' ~ '^[a-z0-9][a-z0-9-]{0,47}$'
    AND _scope->>'environment'='preview' AND _scope->>'installationId' ~ '^[1-9][0-9]{0,19}$'
    AND _scope->>'repositoryId' ~ '^[1-9][0-9]{0,19}$'
    AND _scope->>'ref' ~ '^refs/heads/[A-Za-z0-9][A-Za-z0-9_/-]{0,119}$' AND NOT (_scope->>'ref' ~ '//|/$|/-');
END
$scope$;

CREATE FUNCTION paige_trust.publish_cloud_github_deployment_decision_v1(
  _grant uuid,_actor uuid,_generation bigint,_scope jsonb,_approved_snapshot jsonb,_evidence_sha256 text,_deadline timestamptz
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $publish$
DECLARE
  current_snapshot jsonb;
  uuid_pattern constant text := '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$';
  snapshot_reader regprocedure;
  org uuid;
  binding uuid;
  recorded_authority jsonb;
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' OR pg_is_in_recovery()
    OR _grant IS NULL OR _actor IS NULL OR coalesce(_generation,0)<1
    OR NOT paige_trust.valid_cloud_github_standing_scope_v1(_scope)
    OR (_evidence_sha256 ~ '^[a-f0-9]{64}$') IS DISTINCT FROM true
    OR (isfinite(_deadline) AND _deadline>clock_timestamp()) IS DISTINCT FROM true
    OR jsonb_typeof(_approved_snapshot) IS DISTINCT FROM 'object' OR pg_column_size(_approved_snapshot)>4096
    OR (_approved_snapshot->>'accountsMembershipRevision' ~ uuid_pattern) IS DISTINCT FROM true
    OR (_approved_snapshot->>'accountsProjectGrantRevision' ~ uuid_pattern) IS DISTINCT FROM true
    OR _approved_snapshot->>'actor' IS DISTINCT FROM _actor::text
    OR _approved_snapshot->'scope' IS DISTINCT FROM _scope THEN RETURN false; END IF;

  -- Same primary and the same Accounts-to-Trust order as registration.
  -- This is the protected original Accounts binding snapshot, never OAuth consent alone.
  IF NOT EXISTS (SELECT FROM pg_namespace n WHERE n.nspname='cloud_accounts' AND has_schema_privilege(n.oid,'USAGE'))
    THEN RETURN false; END IF;
  snapshot_reader := to_regprocedure('cloud_accounts.lock_github_deployment_decision_snapshot_v1(jsonb,uuid)');
  IF snapshot_reader IS NULL OR NOT has_function_privilege(snapshot_reader::oid,'EXECUTE') THEN RETURN false; END IF;
  current_snapshot := cloud_accounts.lock_github_deployment_decision_snapshot_v1(_scope,_actor);
  IF current_snapshot IS DISTINCT FROM _approved_snapshot OR _deadline<=clock_timestamp() THEN RETURN false; END IF;

  org := (_scope->>'organization')::uuid;
  binding := (_scope->>'bindingId')::uuid;
  recorded_authority := jsonb_build_object('approvalEvidenceSha256',_evidence_sha256,'generation',_generation,
    'accountsMembershipRevision',_approved_snapshot->>'accountsMembershipRevision',
    'accountsProjectGrantRevision',_approved_snapshot->>'accountsProjectGrantRevision');
  INSERT INTO paige_trust.cloud_source_dispatch_decisions(
    id,tenant_id,requester_id,sponsor_id,operation_id,projection,authority,valid_until,decision_family,standing_binding_id
  ) VALUES (_grant,org,_actor,_actor,_grant,_scope,recorded_authority,_deadline,'github-preview-standing.v1',binding)
  ON CONFLICT DO NOTHING;
  IF FOUND AND _deadline<=clock_timestamp() THEN
    RAISE EXCEPTION 'Standing GitHub decision expired during publication' USING ERRCODE='42501';
  END IF;
  PERFORM 1 FROM paige_trust.cloud_source_dispatch_decisions d
  WHERE d.id=_grant AND d.tenant_id=org AND d.requester_id=_actor AND d.standing_binding_id=binding
    AND d.decision_family='github-preview-standing.v1' AND d.withdrawn_at IS NULL
    AND d.projection=_scope AND d.authority=recorded_authority AND d.valid_until=_deadline
  FOR SHARE;
  RETURN FOUND AND _deadline>clock_timestamp();
END
$publish$;

CREATE FUNCTION paige_trust.withdraw_cloud_github_deployment_decision_v1(
  _grant uuid,_tenant uuid,_actor uuid,_binding uuid
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $withdraw$
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' OR pg_is_in_recovery()
    OR num_nonnulls(_grant,_tenant,_actor,_binding)<>4 THEN RETURN false; END IF;
  -- A withdrawal that arrives first fences publication of this exact grant.
  INSERT INTO paige_trust.cloud_source_dispatch_decisions(
    id,tenant_id,requester_id,sponsor_id,operation_id,withdrawn_at,decision_family,standing_binding_id
  ) VALUES (_grant,_tenant,_actor,_actor,_grant,clock_timestamp(),'github-preview-standing.v1',_binding)
  ON CONFLICT DO NOTHING;
  IF FOUND THEN RETURN true; END IF;

  UPDATE paige_trust.cloud_source_dispatch_decisions AS d
    SET withdrawn_at=coalesce(d.withdrawn_at,clock_timestamp())
  WHERE d.id=_grant AND d.tenant_id=_tenant AND d.requester_id=_actor AND d.standing_binding_id=_binding
    AND d.decision_family='github-preview-standing.v1';
  RETURN FOUND;
END
$withdraw$;

CREATE FUNCTION paige_trust.lock_cloud_github_deployment_decision_v1(_operation uuid,_claim jsonb)
RETURNS TABLE(operation_id uuid,native_tenant uuid,native_actor uuid,current_claim jsonb,valid_until timestamptz,
  accounts_membership_revision uuid,accounts_project_grant_revision uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $lock$
DECLARE
  scope jsonb;
  decision record;
  uuid_pattern constant text := '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$';
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' OR pg_is_in_recovery()
    OR _operation IS NULL OR jsonb_typeof(_claim) IS DISTINCT FROM 'object' OR pg_column_size(_claim)>4096
    OR NOT (_claim ?& ARRAY['grantId','grantGeneration','commit']) THEN RETURN; END IF;
  IF EXISTS (SELECT FROM jsonb_each(_claim) WHERE jsonb_typeof(value)<>'string')
    OR (_claim->>'grantId' ~ uuid_pattern) IS DISTINCT FROM true
    OR (_claim->>'grantGeneration' ~ '^[1-9][0-9]{0,18}$') IS DISTINCT FROM true
    OR (_claim->>'commit' ~ '^[a-f0-9]{40}$') IS DISTINCT FROM true OR _claim->>'commit'=repeat('0',40) THEN RETURN; END IF;
  scope := _claim-ARRAY['grantId','grantGeneration','commit'];
  IF NOT paige_trust.valid_cloud_github_standing_scope_v1(scope) THEN RETURN; END IF;

  SELECT d.tenant_id,d.requester_id,d.valid_until,d.authority INTO decision
  FROM paige_trust.cloud_source_dispatch_decisions d
  WHERE d.id=(_claim->>'grantId')::uuid AND d.tenant_id=(scope->>'organization')::uuid
    AND d.standing_binding_id=(scope->>'bindingId')::uuid AND d.decision_family='github-preview-standing.v1'
    AND d.projection=scope AND d.authority->>'generation'=_claim->>'grantGeneration' AND d.withdrawn_at IS NULL
  FOR SHARE;
  IF NOT FOUND OR (isfinite(decision.valid_until) AND decision.valid_until>clock_timestamp()) IS DISTINCT FROM true
    OR (decision.authority->>'accountsMembershipRevision' ~ uuid_pattern) IS DISTINCT FROM true
    OR (decision.authority->>'accountsProjectGrantRevision' ~ uuid_pattern) IS DISTINCT FROM true THEN RETURN; END IF;

  -- The confined Accounts caller independently verifies the exact operation and live scope.
  RETURN QUERY SELECT _operation,decision.tenant_id,decision.requester_id,_claim,decision.valid_until,
    (decision.authority->>'accountsMembershipRevision')::uuid,(decision.authority->>'accountsProjectGrantRevision')::uuid;
END
$lock$;

REVOKE EXECUTE ON FUNCTION
  paige_trust.valid_cloud_github_standing_scope_v1(jsonb),
  paige_trust.publish_cloud_github_deployment_decision_v1(uuid,uuid,bigint,jsonb,jsonb,text,timestamptz),
  paige_trust.withdraw_cloud_github_deployment_decision_v1(uuid,uuid,uuid,uuid),
  paige_trust.lock_cloud_github_deployment_decision_v1(uuid,jsonb)
FROM PUBLIC,paige_cloud_account_runtime;

DO $acl$
BEGIN
  IF (SELECT count(*) FROM pg_proc
    WHERE oid IN ('paige_trust.valid_cloud_github_standing_scope_v1(jsonb)'::regprocedure,
      'paige_trust.publish_cloud_github_deployment_decision_v1(uuid,uuid,bigint,jsonb,jsonb,text,timestamptz)'::regprocedure,
      'paige_trust.withdraw_cloud_github_deployment_decision_v1(uuid,uuid,uuid,uuid)'::regprocedure,
      'paige_trust.lock_cloud_github_deployment_decision_v1(uuid,jsonb)'::regprocedure)
    AND proacl=ARRAY[makeaclitem(proowner,proowner,'EXECUTE',false)]) <> 4
    THEN RAISE EXCEPTION 'Cloud standing GitHub Trust functions must be owner only'; END IF;
END
$acl$;
COMMIT;
