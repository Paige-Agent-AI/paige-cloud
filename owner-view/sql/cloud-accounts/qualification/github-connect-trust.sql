-- Qualification companion to the original Cloud Trust ledger and standing GitHub decisions.
-- The authenticated Trust publisher supplies the decision. This file installs no cross-role grants.
BEGIN;

LOCK TABLE paige_trust.cloud_source_dispatch_decisions IN ACCESS EXCLUSIVE MODE;

DO $preimage$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE oid=current_user::regrole
      AND NOT (rolcanlogin OR rolsuper OR rolbypassrls))
    OR NOT EXISTS (SELECT FROM pg_namespace WHERE nspname='paige_trust' AND nspowner=current_user::regrole)
    OR NOT EXISTS (SELECT FROM pg_class WHERE oid='paige_trust.cloud_source_dispatch_decisions'::regclass
      AND relowner=current_user::regrole AND relkind='r' AND NOT (relrowsecurity OR relforcerowsecurity))
    OR EXISTS (SELECT FROM pg_class t,
      LATERAL aclexplode(coalesce(t.relacl,acldefault('r',t.relowner))) a
      WHERE t.oid='paige_trust.cloud_source_dispatch_decisions'::regclass AND a.grantee<>t.relowner)
    OR EXISTS (SELECT FROM pg_attribute c, LATERAL aclexplode(c.attacl) a
      WHERE c.attrelid='paige_trust.cloud_source_dispatch_decisions'::regclass AND c.attnum>0 AND NOT c.attisdropped
        AND a.grantee<>current_user::regrole)
    OR EXISTS (SELECT FROM pg_trigger
      WHERE tgrelid='paige_trust.cloud_source_dispatch_decisions'::regclass AND NOT tgisinternal)
    OR EXISTS (SELECT FROM pg_policy
      WHERE polrelid='paige_trust.cloud_source_dispatch_decisions'::regclass)
    OR NOT EXISTS (SELECT FROM pg_constraint WHERE conname='cloud_trust_decision_family'
      AND conrelid='paige_trust.cloud_source_dispatch_decisions'::regclass
      AND contype='c' AND convalidated
      AND encode(sha256(convert_to(pg_get_constraintdef(oid),'UTF8')),'hex')=
        'c15360a65ef4846438b9e3aa4742b6f29fbb48c33a33cee6ab0daad94ded05aa')
    OR NOT EXISTS (SELECT FROM pg_proc
      WHERE oid=to_regprocedure('paige_trust.withdraw_cloud_source_dispatch_decision_v1(uuid,uuid,uuid,uuid,uuid)')
      AND proowner=current_user::regrole
      AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')=
        '26aa756077239e96860eb70eb906e23ddad017086674417755d92cc87633c64d')
  THEN RAISE EXCEPTION 'Original confined Cloud Trust standing ledger required'; END IF;
END
$preimage$;

ALTER TABLE paige_trust.cloud_source_dispatch_decisions
  DROP CONSTRAINT cloud_trust_decision_family,
  ADD CONSTRAINT cloud_trust_decision_family CHECK (
    (decision_family='source-dispatch.v1' AND standing_binding_id IS NULL)
    OR (decision_family='github-preview-standing.v1' AND standing_binding_id IS NOT NULL
      AND id=operation_id AND requester_id=sponsor_id
      AND (projection IS NULL OR (projection->>'bindingId') IS NOT DISTINCT FROM standing_binding_id::text))
    OR (decision_family='github-preview-connect.v1' AND standing_binding_id IS NULL AND requester_id=sponsor_id
      AND (projection IS NULL OR (
        projection->>'organization' IS NOT DISTINCT FROM tenant_id::text
        AND projection->>'operationId' IS NOT DISTINCT FROM operation_id::text
        AND projection->>'actor' IS NOT DISTINCT FROM requester_id::text)))
  );

CREATE FUNCTION paige_trust.valid_cloud_github_connect_scope_v1(claim jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $scope$
DECLARE
  keys constant text[] := ARRAY['operationId','actor','organization','project','application','environment',
    'expectedBindingId','repositoryId','repository','ref','commit','installationId','consentReceiptId',
    'accountsMembershipRevision','accountsProjectGrantRevision'];
  uuid_keys constant text[] := ARRAY['operationId','actor','organization','consentReceiptId',
    'accountsMembershipRevision','accountsProjectGrantRevision'];
  uuid_pattern constant text := '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$';
BEGIN
  IF jsonb_typeof(claim) IS DISTINCT FROM 'object' OR pg_column_size(claim)>4096
    OR NOT (claim ?& keys) OR claim-keys<>'{}'::jsonb THEN RETURN false; END IF;
  IF EXISTS (SELECT FROM jsonb_each(claim)
    WHERE (key<>'expectedBindingId' AND jsonb_typeof(value)<>'string')
      OR (key=ANY(uuid_keys) AND ((claim->>key) ~ uuid_pattern) IS DISTINCT FROM true))
    OR (claim->'expectedBindingId'<>'null'::jsonb AND
      (jsonb_typeof(claim->'expectedBindingId')<>'string' OR (claim->>'expectedBindingId') !~ uuid_pattern))
  THEN RETURN false; END IF;
  RETURN claim->>'project' ~ '^[a-z0-9][a-z0-9-]{0,47}$'
    AND claim->>'application' ~ '^[a-z0-9][a-z0-9-]{0,47}$' AND claim->>'environment'='preview'
    AND claim->>'repositoryId' ~ '^[1-9][0-9]{0,19}$'
    AND claim->>'installationId' ~ '^[1-9][0-9]{0,19}$'
    AND claim->>'repository' ~ '^[a-z0-9][a-z0-9-]{0,38}/[a-z0-9_.-]{1,100}$'
    AND claim->>'ref' ~ '^refs/heads/[A-Za-z0-9][A-Za-z0-9_/-]{0,119}$' AND NOT (claim->>'ref' ~ '//|/$|/-')
    AND claim->>'commit' ~ '^[a-f0-9]{40}$' AND claim->>'commit'<>repeat('0',40);
END
$scope$;

CREATE FUNCTION paige_trust.publish_cloud_github_connect_decision_v1(
  decision uuid, evidence text, claim jsonb, deadline timestamptz
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $publish$
DECLARE
  tenant uuid;
  actor uuid;
  operation uuid;
  approved_evidence jsonb;
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' OR pg_is_in_recovery()
    OR decision IS NULL OR (evidence ~ '^[a-f0-9]{64}$') IS DISTINCT FROM true
    OR (isfinite(deadline) AND deadline>clock_timestamp()) IS DISTINCT FROM true
    OR paige_trust.valid_cloud_github_connect_scope_v1(claim) IS DISTINCT FROM true
    OR decision::text=claim->>'consentReceiptId' THEN RETURN false; END IF;
  tenant := (claim->>'organization')::uuid;
  actor := (claim->>'actor')::uuid;
  operation := (claim->>'operationId')::uuid;
  approved_evidence := jsonb_build_object('approvalEvidenceSha256',evidence);

  INSERT INTO paige_trust.cloud_source_dispatch_decisions
    (id,tenant_id,requester_id,sponsor_id,operation_id,projection,authority,valid_until,decision_family)
  VALUES (decision,tenant,actor,actor,operation,claim,approved_evidence,deadline,'github-preview-connect.v1')
  ON CONFLICT DO NOTHING;
  IF FOUND AND deadline<=clock_timestamp() THEN
    RAISE EXCEPTION 'GitHub Connect decision expired during publication' USING ERRCODE='42501';
  END IF;

  PERFORM 1 FROM paige_trust.cloud_source_dispatch_decisions AS d
  WHERE (d.id,d.tenant_id,d.requester_id,d.sponsor_id,d.operation_id)=(decision,tenant,actor,actor,operation)
    AND d.decision_family='github-preview-connect.v1' AND d.withdrawn_at IS NULL
    AND d.projection=claim AND d.authority=approved_evidence AND d.valid_until=deadline
  FOR SHARE;
  RETURN FOUND AND deadline>clock_timestamp();
END
$publish$;

CREATE FUNCTION paige_trust.withdraw_cloud_github_connect_decision_v1(
  decision uuid, tenant uuid, actor uuid, operation uuid
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $withdraw$
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' OR pg_is_in_recovery()
    OR num_nonnulls(decision,tenant,actor,operation)<>4 THEN RETURN false; END IF;
  INSERT INTO paige_trust.cloud_source_dispatch_decisions
    (id,tenant_id,requester_id,sponsor_id,operation_id,withdrawn_at,decision_family)
  VALUES (decision,tenant,actor,actor,operation,clock_timestamp(),'github-preview-connect.v1')
  ON CONFLICT DO NOTHING;
  IF FOUND THEN RETURN true; END IF;

  UPDATE paige_trust.cloud_source_dispatch_decisions AS d
    SET withdrawn_at=coalesce(d.withdrawn_at,clock_timestamp())
  WHERE (d.id,d.tenant_id,d.requester_id,d.sponsor_id,d.operation_id)=(decision,tenant,actor,actor,operation)
    AND d.decision_family='github-preview-connect.v1';
  RETURN FOUND;
END
$withdraw$;

CREATE FUNCTION paige_trust.read_cloud_github_connect_decision_v1(
  actor uuid, tenant uuid, project text, application text, environment text,
  operation uuid, repository_id text, ref text
) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $read$
  SELECT jsonb_build_object(
    'actor',d.requester_id,'scope',jsonb_build_object('organization',d.tenant_id,
      'project',project,'application',application,'environment',environment),
    'operationId',d.operation_id,'repositoryId',repository_id,'ref',ref,
    'repository',d.projection->>'repository','installationId',d.projection->>'installationId',
    'consentReceiptId',d.projection->>'consentReceiptId','approvalReceiptId',d.id,
    'evidenceSha256',d.authority->>'approvalEvidenceSha256',
    'expectedBindingId',d.projection->>'expectedBindingId','reviewedCommit',d.projection->>'commit')
  FROM paige_trust.cloud_source_dispatch_decisions AS d
  WHERE current_setting('transaction_isolation')='read committed' AND NOT pg_is_in_recovery()
    AND (d.tenant_id,d.requester_id,d.operation_id)=(tenant,actor,operation)
    AND d.decision_family='github-preview-connect.v1' AND d.withdrawn_at IS NULL
    AND isfinite(d.valid_until) AND d.valid_until>clock_timestamp()
    AND (d.projection->>'project',d.projection->>'application',d.projection->>'environment',
      d.projection->>'repositoryId',d.projection->>'ref')=(project,application,environment,repository_id,ref)
$read$;

CREATE FUNCTION paige_trust.lock_cloud_github_connect_decision_v1(
  decision uuid, evidence text, claim jsonb
) RETURNS timestamptz LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $lock$
DECLARE
  deadline timestamptz;
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' OR pg_is_in_recovery()
    OR decision IS NULL OR (evidence ~ '^[a-f0-9]{64}$') IS DISTINCT FROM true
    OR paige_trust.valid_cloud_github_connect_scope_v1(claim) IS DISTINCT FROM true
    OR decision::text=claim->>'consentReceiptId' THEN RETURN NULL; END IF;

  SELECT d.valid_until INTO deadline
  FROM paige_trust.cloud_source_dispatch_decisions AS d
  WHERE (d.id,d.tenant_id,d.requester_id,d.operation_id)=
    (decision,(claim->>'organization')::uuid,(claim->>'actor')::uuid,(claim->>'operationId')::uuid)
    AND d.decision_family='github-preview-connect.v1' AND d.withdrawn_at IS NULL
    AND d.projection=claim AND d.authority=jsonb_build_object('approvalEvidenceSha256',evidence)
  FOR SHARE;
  IF (isfinite(deadline) AND deadline>clock_timestamp()) IS DISTINCT FROM true THEN RETURN NULL; END IF;
  RETURN deadline;
END
$lock$;

REVOKE ALL ON FUNCTION
  paige_trust.valid_cloud_github_connect_scope_v1(jsonb),
  paige_trust.publish_cloud_github_connect_decision_v1(uuid,text,jsonb,timestamptz),
  paige_trust.withdraw_cloud_github_connect_decision_v1(uuid,uuid,uuid,uuid),
  paige_trust.read_cloud_github_connect_decision_v1(uuid,uuid,text,text,text,uuid,text,text),
  paige_trust.lock_cloud_github_connect_decision_v1(uuid,text,jsonb)
FROM PUBLIC,paige_cloud_account_runtime;

DO $closure$
BEGIN
  IF EXISTS (SELECT FROM pg_proc p
    WHERE p.oid IN (
      'paige_trust.valid_cloud_github_connect_scope_v1(jsonb)'::regprocedure,
      'paige_trust.publish_cloud_github_connect_decision_v1(uuid,text,jsonb,timestamptz)'::regprocedure,
      'paige_trust.withdraw_cloud_github_connect_decision_v1(uuid,uuid,uuid,uuid)'::regprocedure,
      'paige_trust.read_cloud_github_connect_decision_v1(uuid,uuid,text,text,text,uuid,text,text)'::regprocedure,
      'paige_trust.lock_cloud_github_connect_decision_v1(uuid,text,jsonb)'::regprocedure)
      AND (p.proowner<>current_user::regrole OR
        p.proacl IS DISTINCT FROM ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)]))
  THEN RAISE EXCEPTION 'GitHub Connect Trust routines must begin with owner-only ACL'; END IF;
END
$closure$;

COMMIT;
