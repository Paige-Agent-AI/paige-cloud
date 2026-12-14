-- Install under the confined Trust owner. The existing ledger remains the
-- approval writer. The host must supply the exact authenticated build approval.
BEGIN;
LOCK TABLE paige_trust.cloud_source_dispatch_decisions IN ACCESS EXCLUSIVE MODE;

DO $preimage$
BEGIN
  IF current_user <> 'paige_cloud_trust_owner'
    OR NOT EXISTS (SELECT FROM pg_roles WHERE oid=current_user::regrole
                   AND NOT (rolcanlogin OR rolsuper OR rolbypassrls))
    OR NOT EXISTS (SELECT FROM pg_class WHERE oid='paige_trust.cloud_source_dispatch_decisions'::regclass
      AND relkind='r' AND relowner=current_user::regrole AND NOT (relrowsecurity OR relforcerowsecurity)
      AND coalesce(relacl,acldefault('r',relowner))=acldefault('r',relowner))
    OR EXISTS (SELECT FROM pg_attribute a, LATERAL aclexplode(a.attacl) x
      WHERE a.attrelid='paige_trust.cloud_source_dispatch_decisions'::regclass
        AND a.attnum>0 AND NOT a.attisdropped AND x.grantee<>current_user::regrole)
    OR EXISTS (SELECT FROM pg_trigger WHERE tgrelid='paige_trust.cloud_source_dispatch_decisions'::regclass
      AND NOT tgisinternal)
    OR NOT EXISTS (SELECT FROM pg_proc WHERE oid=
      'paige_trust.lock_cloud_github_deployment_decision_v1(uuid,jsonb)'::regprocedure
      AND proowner=current_user::regrole AND provolatile='v' AND prosecdef AND NOT proisstrict
      AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')=
          '7dd659e3f69337d6510864727586527cda341dc2965c9e3c5029756620188b9f')
  THEN RAISE EXCEPTION 'Original confined Trust ledger and decision reader required'; END IF;
END
$preimage$;

-- Retain the exact existing family rules and add a single-operation decision.
DO $family$
DECLARE
  prior text;
  required text := 'CHECK ((((decision_family = ''source-dispatch.v1''::text) AND (standing_binding_id IS NULL)) OR ((decision_family = ''github-preview-standing.v1''::text) AND (standing_binding_id IS NOT NULL) AND (id = operation_id) AND (requester_id = sponsor_id) AND ((projection IS NULL) OR (NOT ((projection ->> ''bindingId''::text) IS DISTINCT FROM (standing_binding_id)::text)))) OR ((decision_family = ''github-preview-connect.v1''::text) AND (standing_binding_id IS NULL) AND (requester_id = sponsor_id) AND ((projection IS NULL) OR ((NOT ((projection ->> ''organization''::text) IS DISTINCT FROM (tenant_id)::text)) AND (NOT ((projection ->> ''operationId''::text) IS DISTINCT FROM (operation_id)::text)) AND (NOT ((projection ->> ''actor''::text) IS DISTINCT FROM (requester_id)::text)))))))';
BEGIN
  SELECT pg_get_constraintdef(oid) INTO prior FROM pg_constraint
  WHERE conrelid='paige_trust.cloud_source_dispatch_decisions'::regclass
    AND conname='cloud_trust_decision_family' AND contype='c' AND convalidated;
  IF prior IS DISTINCT FROM required THEN RAISE EXCEPTION 'Original Trust decision family required'; END IF;
  ALTER TABLE paige_trust.cloud_source_dispatch_decisions DROP CONSTRAINT cloud_trust_decision_family;
  EXECUTE 'ALTER TABLE paige_trust.cloud_source_dispatch_decisions ADD CONSTRAINT cloud_trust_decision_family CHECK ('
    || substring(prior FROM 8 FOR length(prior)-8)
    || $decision$ OR (decision_family='github-preview-build-once.v1' AND standing_binding_id IS NULL
      AND requester_id=sponsor_id AND (projection IS NULL OR (
        projection->>'organization' IS NOT DISTINCT FROM tenant_id::text
        AND (projection->>'commit' ~ '^[a-f0-9]{40}$') IS TRUE))))$decision$;
END
$family$;

CREATE FUNCTION paige_trust.publish_cloud_github_build_once_v1(
  _operation uuid,_actor uuid,_claim jsonb,_approved_snapshot jsonb,_evidence text,_deadline timestamptz
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $publish$
DECLARE
  scope jsonb;
  snapshot jsonb;
  tenant uuid;
  grant_id uuid;
  approval jsonb;
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' OR pg_is_in_recovery()
    OR _operation IS NULL OR _actor IS NULL OR jsonb_typeof(_claim) IS DISTINCT FROM 'object'
    OR pg_column_size(_claim)>4096 OR (_evidence ~ '^[a-f0-9]{64}$') IS DISTINCT FROM true
    OR (isfinite(_deadline) AND _deadline>clock_timestamp()) IS DISTINCT FROM true
    OR (_claim->>'grantId' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') IS DISTINCT FROM true
    OR _claim->'grantGeneration' IS DISTINCT FROM '"1"'::jsonb
    OR (_claim->>'commit' ~ '^[a-f0-9]{40}$') IS DISTINCT FROM true OR _claim->>'commit'=repeat('0',40)
    OR EXISTS (SELECT FROM jsonb_each(_claim) WHERE jsonb_typeof(value)<>'string') THEN RETURN false; END IF;
  scope := _claim-ARRAY['grantId','grantGeneration','commit'];
  IF paige_trust.valid_cloud_github_standing_scope_v1(scope) IS DISTINCT FROM true
    OR NOT EXISTS (SELECT FROM pg_namespace WHERE nspname='cloud_accounts' AND has_schema_privilege(oid,'USAGE'))
    OR has_function_privilege(to_regprocedure(
      'cloud_accounts.lock_github_build_approval_snapshot_v1(uuid,uuid,jsonb)')::oid,'EXECUTE') IS DISTINCT FROM true
  THEN RETURN false; END IF;

  snapshot := cloud_accounts.lock_github_build_approval_snapshot_v1(_operation,_actor,_claim);
  IF snapshot IS NULL OR snapshot IS DISTINCT FROM _approved_snapshot OR _deadline<=clock_timestamp()
  THEN RETURN false; END IF;
  tenant := (scope->>'organization')::uuid;
  grant_id := (_claim->>'grantId')::uuid;
  approval := jsonb_build_object('approvalEvidenceSha256',_evidence,'generation',1,
    'accountsMembershipRevision',snapshot->>'accountsMembershipRevision',
    'accountsProjectGrantRevision',snapshot->>'accountsProjectGrantRevision');
  INSERT INTO paige_trust.cloud_source_dispatch_decisions
    (id,tenant_id,requester_id,sponsor_id,operation_id,projection,authority,valid_until,decision_family)
  VALUES (grant_id,tenant,_actor,_actor,_operation,_claim-ARRAY['grantId','grantGeneration'],
    approval,_deadline,'github-preview-build-once.v1')
  ON CONFLICT DO NOTHING;
  IF FOUND AND _deadline<=clock_timestamp() THEN
    RAISE EXCEPTION 'Exact GitHub build approval expired during publication' USING ERRCODE='42501';
  END IF;
  PERFORM 1 FROM paige_trust.cloud_source_dispatch_decisions d
  WHERE (d.id,d.tenant_id,d.requester_id,d.sponsor_id,d.operation_id)=(grant_id,tenant,_actor,_actor,_operation)
    AND d.decision_family='github-preview-build-once.v1' AND d.withdrawn_at IS NULL
    AND d.projection=_claim-ARRAY['grantId','grantGeneration']
    AND d.authority=approval AND d.valid_until=_deadline
  FOR SHARE;
  RETURN FOUND AND _deadline>clock_timestamp();
END
$publish$;

CREATE FUNCTION paige_trust.withdraw_cloud_github_build_once_v1(
  _grant uuid,_tenant uuid,_actor uuid,_operation uuid
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $withdraw$
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' OR pg_is_in_recovery()
    OR num_nonnulls(_grant,_tenant,_actor,_operation)<>4 THEN RETURN false; END IF;
  INSERT INTO paige_trust.cloud_source_dispatch_decisions
    (id,tenant_id,requester_id,sponsor_id,operation_id,withdrawn_at,decision_family)
  VALUES (_grant,_tenant,_actor,_actor,_operation,clock_timestamp(),'github-preview-build-once.v1')
  ON CONFLICT DO NOTHING;
  IF FOUND THEN RETURN true; END IF;
  UPDATE paige_trust.cloud_source_dispatch_decisions d SET withdrawn_at=coalesce(d.withdrawn_at,clock_timestamp())
  WHERE (d.id,d.tenant_id,d.requester_id,d.sponsor_id,d.operation_id)=(_grant,_tenant,_actor,_actor,_operation)
    AND d.decision_family='github-preview-build-once.v1';
  RETURN FOUND;
END
$withdraw$;

-- Broaden the existing reader only for an exact one-time operation and commit.
-- CREATE OR REPLACE preserves its OID and previously established ACL.
DO $reader$
DECLARE
  prior text := pg_get_functiondef('paige_trust.lock_cloud_github_deployment_decision_v1(uuid,jsonb)'::regprocedure);
  anchor constant text := $anchor$    AND d.standing_binding_id=(scope->>'bindingId')::uuid AND d.decision_family='github-preview-standing.v1'
    AND d.projection=scope AND d.authority->>'generation'=_claim->>'grantGeneration' AND d.withdrawn_at IS NULL$anchor$;
  extension constant text := $extension$    AND ((d.decision_family='github-preview-standing.v1'
          AND d.standing_binding_id=(scope->>'bindingId')::uuid AND d.projection=scope)
      OR (d.decision_family='github-preview-build-once.v1' AND d.operation_id=_operation
          AND d.projection=_claim-ARRAY['grantId','grantGeneration']))
    AND d.authority->>'generation'=_claim->>'grantGeneration' AND d.withdrawn_at IS NULL$extension$;
BEGIN
  IF (length(prior)-length(replace(prior,anchor,'')))/length(anchor)<>1
  THEN RAISE EXCEPTION 'Original Trust decision predicate required'; END IF;
  EXECUTE replace(prior,anchor,extension);
END
$reader$;

CREATE FUNCTION paige_trust.is_current_github_build_once_v1(_operation uuid,_tenant uuid,_actor uuid,_claim jsonb)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $once$
DECLARE
  cutoff timestamptz;
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' OR pg_is_in_recovery() THEN RETURN false; END IF;
  SELECT d.valid_until INTO cutoff FROM paige_trust.cloud_source_dispatch_decisions d
  WHERE d.id::text=_claim->>'grantId' AND (d.operation_id,d.tenant_id,d.requester_id)=(_operation,_tenant,_actor)
    AND d.decision_family='github-preview-build-once.v1' AND d.withdrawn_at IS NULL
    AND d.projection=_claim-ARRAY['grantId','grantGeneration'] AND d.authority->>'generation'=_claim->>'grantGeneration'
  FOR SHARE;
  RETURN FOUND AND coalesce(cutoff>clock_timestamp(),false);
END
$once$;

REVOKE ALL ON FUNCTION paige_trust.publish_cloud_github_build_once_v1(uuid,uuid,jsonb,jsonb,text,timestamptz),
  paige_trust.withdraw_cloud_github_build_once_v1(uuid,uuid,uuid,uuid),
  paige_trust.is_current_github_build_once_v1(uuid,uuid,uuid,jsonb)
FROM PUBLIC,paige_cloud_account_runtime;
COMMIT;
