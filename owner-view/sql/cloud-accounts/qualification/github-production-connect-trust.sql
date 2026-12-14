BEGIN;
-- Forward candidate for the original confined paige_trust owner.
-- Reject body drift and preserve OIDs, execution mode and every existing privilege.
DO $production_connect$
DECLARE
  item record;
  target_oid oid;
  definition text;
  old_acl aclitem[];
  old_definer boolean;
BEGIN
  IF current_user<>'paige_cloud_trust_owner' OR pg_is_in_recovery()
    OR NOT EXISTS (SELECT FROM pg_namespace n JOIN pg_roles r ON r.oid=n.nspowner
      WHERE n.nspname='paige_trust' AND r.oid=current_user::regrole
        AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls))
  THEN RAISE EXCEPTION 'Original confined production Connect owner required'; END IF;

  LOCK TABLE paige_trust.cloud_source_dispatch_decisions IN ACCESS EXCLUSIVE MODE;
  SELECT pg_get_expr(conbin,conrelid) INTO STRICT definition FROM pg_constraint
  WHERE conrelid='paige_trust.cloud_source_dispatch_decisions'::regclass
    AND conname='cloud_trust_decision_family' AND convalidated;
  IF position('github-preview-connect.v1' IN definition)=0
    OR position('github-production-connect.v1' IN definition)>0
  THEN RAISE EXCEPTION 'Expected incumbent Connect decision family'; END IF;
  ALTER TABLE paige_trust.cloud_source_dispatch_decisions DROP CONSTRAINT cloud_trust_decision_family;
  EXECUTE 'ALTER TABLE paige_trust.cloud_source_dispatch_decisions ADD CONSTRAINT cloud_trust_decision_family CHECK (('
    || definition || $family$) OR (decision_family='github-production-connect.v1' AND standing_binding_id IS NULL
      AND requester_id=sponsor_id AND (projection IS NULL OR (
        projection->>'environment' IS NOT DISTINCT FROM 'production'
        AND projection->>'organization' IS NOT DISTINCT FROM tenant_id::text
        AND projection->>'operationId' IS NOT DISTINCT FROM operation_id::text
        AND projection->>'actor' IS NOT DISTINCT FROM requester_id::text))))$family$;

  FOR item IN SELECT * FROM (VALUES
    ($connect_value$paige_trust.valid_cloud_github_connect_scope_v1(jsonb)$connect_value$, $connect_value$e0e2e17f5028fe61575a515a6a42afd3903257737749941dd1bb7a6bffbf040c$connect_value$, $connect_value$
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
$connect_value$, $connect_value$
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
    AND claim->>'application' ~ '^[a-z0-9][a-z0-9-]{0,47}$' AND claim->>'environment' IN ('preview','production')
    AND claim->>'repositoryId' ~ '^[1-9][0-9]{0,19}$'
    AND claim->>'installationId' ~ '^[1-9][0-9]{0,19}$'
    AND claim->>'repository' ~ '^[a-z0-9][a-z0-9-]{0,38}/[a-z0-9_.-]{1,100}$'
    AND claim->>'ref' ~ '^refs/heads/[A-Za-z0-9][A-Za-z0-9_/-]{0,119}$' AND NOT (claim->>'ref' ~ '//|/$|/-')
    AND claim->>'commit' ~ '^[a-f0-9]{40}$' AND claim->>'commit'<>repeat('0',40);
END
$connect_value$),
    ($connect_value$paige_trust.publish_cloud_github_connect_decision_v1(uuid,text,jsonb,timestamptz)$connect_value$, $connect_value$46b7ec90b726f130b8c7f96e7d81f84bfa38e634c17dd3a2945268da5318f72c$connect_value$, $connect_value$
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
$connect_value$, $connect_value$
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
  VALUES (decision,tenant,actor,actor,operation,claim,approved_evidence,deadline,CASE WHEN claim->>'environment'='production' THEN 'github-production-connect.v1' ELSE 'github-preview-connect.v1' END)
  ON CONFLICT DO NOTHING;
  IF FOUND AND deadline<=clock_timestamp() THEN
    RAISE EXCEPTION 'GitHub Connect decision expired during publication' USING ERRCODE='42501';
  END IF;

  PERFORM 1 FROM paige_trust.cloud_source_dispatch_decisions AS d
  WHERE (d.id,d.tenant_id,d.requester_id,d.sponsor_id,d.operation_id)=(decision,tenant,actor,actor,operation)
    AND d.decision_family=CASE WHEN claim->>'environment'='production' THEN 'github-production-connect.v1' ELSE 'github-preview-connect.v1' END AND d.withdrawn_at IS NULL
    AND d.projection=claim AND d.authority=approved_evidence AND d.valid_until=deadline
  FOR SHARE;
  RETURN FOUND AND deadline>clock_timestamp();
END
$connect_value$),
    ($connect_value$paige_trust.read_cloud_github_connect_decision_v1(uuid,uuid,text,text,text,uuid,text,text)$connect_value$, $connect_value$6d3cb93e6e8ee42d1a48d9a02c1f0f775139a2a34a3d6fd2f4213a0ea1b3b796$connect_value$, $connect_value$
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
$connect_value$, $connect_value$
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
    AND d.decision_family=CASE WHEN environment='production' THEN 'github-production-connect.v1' ELSE 'github-preview-connect.v1' END AND d.withdrawn_at IS NULL
    AND isfinite(d.valid_until) AND d.valid_until>clock_timestamp()
    AND (d.projection->>'project',d.projection->>'application',d.projection->>'environment',
      d.projection->>'repositoryId',d.projection->>'ref')=(project,application,environment,repository_id,ref)
$connect_value$),
    ($connect_value$paige_trust.lock_cloud_github_connect_decision_v1(uuid,text,jsonb)$connect_value$, $connect_value$10db737e45ed5e608564de42944173474631f93f7d35cd0ab49602a17c2c5859$connect_value$, $connect_value$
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
$connect_value$, $connect_value$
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
    AND d.decision_family=CASE WHEN claim->>'environment'='production' THEN 'github-production-connect.v1' ELSE 'github-preview-connect.v1' END AND d.withdrawn_at IS NULL
    AND d.projection=claim AND d.authority=jsonb_build_object('approvalEvidenceSha256',evidence)
  FOR SHARE;
  IF (isfinite(deadline) AND deadline>clock_timestamp()) IS DISTINCT FROM true THEN RETURN NULL; END IF;
  RETURN deadline;
END
$connect_value$)
  ) v(signature,sha256,old_body,new_body) LOOP
    target_oid := to_regprocedure(item.signature);
    SELECT pg_get_functiondef(p.oid),p.proacl,p.prosecdef INTO definition,old_acl,old_definer
    FROM pg_proc p
    WHERE p.oid=target_oid AND p.proowner=current_user::regrole AND p.prokind='f' AND NOT p.proretset
      AND p.prosrc=item.old_body AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=item.sha256
      AND cardinality(p.proconfig)=1
      AND replace(p.proconfig[1],' ','')='search_path=pg_catalog,pg_temp'
      AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
        WHERE acl.grantee NOT IN (p.proowner,'paige_cloud_accounts_owner'::regrole) OR acl.is_grantable);
    IF NOT FOUND OR strpos(definition,item.old_body)=0
      OR length(definition)-length(replace(definition,item.old_body,''))<>length(item.old_body)
    THEN RAISE EXCEPTION 'Production Connect preimage differs for %', item.signature
      USING DETAIL=coalesce((SELECT format('owner=%s body=%s exact=%s mode=%s path=%s ACL=%s definition match=%s',
        p.proowner::regrole,encode(sha256(convert_to(p.prosrc,'UTF8')),'hex'),p.prosrc=item.old_body,
        p.prosecdef,p.proconfig,p.proacl,strpos(pg_get_functiondef(p.oid),item.old_body)>0)
        FROM pg_proc p WHERE p.oid=target_oid),'Routine signature did not resolve'); END IF;
    EXECUTE replace(definition,item.old_body,item.new_body);
    IF NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid=target_oid AND p.proowner=current_user::regrole
      AND p.prosrc=item.new_body AND p.proacl IS NOT DISTINCT FROM old_acl AND p.prosecdef=old_definer)
    THEN RAISE EXCEPTION 'Production Connect callable boundary differs for %', item.signature; END IF;
  END LOOP;
END
$production_connect$;
CREATE FUNCTION paige_trust.withdraw_github_production_connect_decision_v1(
  decision uuid, tenant uuid, actor uuid, operation uuid
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $withdraw$
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' OR pg_is_in_recovery()
    OR num_nonnulls(decision,tenant,actor,operation)<>4 THEN RETURN false; END IF;
  INSERT INTO paige_trust.cloud_source_dispatch_decisions
    (id,tenant_id,requester_id,sponsor_id,operation_id,withdrawn_at,decision_family)
  VALUES (decision,tenant,actor,actor,operation,clock_timestamp(),'github-production-connect.v1')
  ON CONFLICT DO NOTHING;
  IF FOUND THEN RETURN true; END IF;

  UPDATE paige_trust.cloud_source_dispatch_decisions AS d
    SET withdrawn_at=coalesce(d.withdrawn_at,clock_timestamp())
  WHERE (d.id,d.tenant_id,d.requester_id,d.sponsor_id,d.operation_id)=(decision,tenant,actor,actor,operation)
    AND d.decision_family='github-production-connect.v1';
  RETURN FOUND;
END
$withdraw$;
REVOKE ALL ON FUNCTION paige_trust.withdraw_github_production_connect_decision_v1(uuid,uuid,uuid,uuid)
  FROM PUBLIC,paige_cloud_account_runtime;
COMMIT;
