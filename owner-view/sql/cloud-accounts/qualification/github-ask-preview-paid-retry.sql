-- Dormant preparation. The original operator must retain a new authenticated
-- paid-run approval before a successor can enter the existing Trust ledger.
BEGIN;

DO $owner$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR NOT EXISTS (SELECT FROM pg_namespace WHERE nspname='cloud_accounts' AND nspowner=current_user::regrole)
    OR NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='cloud_accounts.github_build_effects'::regclass
      AND attname='terminal_failure' AND atttypid='jsonb'::regtype AND NOT attisdropped)
  THEN RAISE EXCEPTION 'Original Accounts owner and terminal build evidence required'; END IF;
END
$owner$;

CREATE TABLE cloud_accounts.github_build_retry_authorizations (
  tenant_id uuid NOT NULL,
  prior_operation_id uuid NOT NULL,
  operation_id uuid NOT NULL UNIQUE CHECK (operation_id<>prior_operation_id),
  grant_id uuid NOT NULL UNIQUE,
  approval_evidence_sha256 text NOT NULL UNIQUE CHECK (approval_evidence_sha256~'^[a-f0-9]{64}$'),
  failure_receipt_id uuid NOT NULL UNIQUE,
  PRIMARY KEY (tenant_id,prior_operation_id),
  FOREIGN KEY (tenant_id,prior_operation_id) REFERENCES cloud_accounts.github_build_effects(tenant_id,operation_id)
);

REVOKE ALL ON cloud_accounts.github_build_retry_authorizations
  FROM PUBLIC,paige_cloud_account_runtime,paige_cloud_github_connect_approval_runtime;

-- The first approval and the second paid approval always name different Work
-- operations. The provider source bytes stay tied to their original publisher.
CREATE FUNCTION cloud_accounts.github_build_retry_operation_id_v1(
  _tenant uuid,_prior_operation uuid,_failure_receipt uuid,_approval_evidence text
) RETURNS uuid LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $operation$
  WITH input AS (
    SELECT substring(sha256(convert_to(concat_ws('|','paige.cloud.ask-preview.paid-retry.v1',
      _tenant,_prior_operation,_failure_receipt,_approval_evidence),'UTF8')) FOR 16) AS digest
  )
  SELECT encode(set_byte(set_byte(digest,6,(get_byte(digest,6)&15)|80),
    8,(get_byte(digest,8)&63)|128),'hex')::uuid FROM input
$operation$;

CREATE FUNCTION cloud_accounts.read_ask_preview_retry_predecessor_v1(_operation uuid,_claim jsonb)
RETURNS uuid LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $previous$
  SELECT p.operation_id
  FROM cloud_accounts.github_build_retry_authorizations a
  JOIN cloud_accounts.github_build_effects p ON (p.tenant_id,p.operation_id)=(a.tenant_id,a.prior_operation_id)
  WHERE a.operation_id=_operation AND a.tenant_id::text=_claim->>'organization'
    AND a.tenant_id='e5e8967a-215f-4716-8daa-3b6346e08c0d'::uuid
    AND a.prior_operation_id='507af46b-e364-5469-a723-c15877fa323e'::uuid
    AND a.failure_receipt_id='13c2b820-5400-5e18-83ed-54d88313dfee'::uuid
    AND a.grant_id::text=_claim->>'grantId' AND a.grant_id::text<>p.claim->>'grantId'
    AND _claim->>'grantGeneration'='1' AND a.operation_id=cloud_accounts.github_build_retry_operation_id_v1(
      a.tenant_id,a.prior_operation_id,a.failure_receipt_id,a.approval_evidence_sha256)
    AND p.claim-ARRAY['grantId','grantGeneration']=_claim-ARRAY['grantId','grantGeneration']
    AND p.send_id='e732aeea-4e09-42ca-9f60-3bfa9b79562a'::uuid
    AND p.source_archive=p.launch->'sourceArchive' AND p.publication_id::text=p.launch->>'artifactOperationId'
    AND p.terminal_failure @> jsonb_build_object('receiptId',a.failure_receipt_id,'providerStatus','FAILED',
      'phase','DOWNLOAD_SOURCE','artifactPublished',false,
      'receiptSha256','13c2b82054000e18c3ed54d88313dfee7ef3e633483f8ca94e8b2e152d52d0d7')
$previous$;

CREATE FUNCTION cloud_accounts.matches_github_build_approval_evidence_v1(
  _operation uuid,_claim jsonb,_evidence text
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $evidence$
DECLARE
  uuid_pattern constant text:='^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$';
  predecessor uuid;
BEGIN
  IF _operation IS NULL OR (_evidence~'^[a-f0-9]{64}$') IS DISTINCT FROM true
    OR (_claim->>'organization'~uuid_pattern) IS DISTINCT FROM true
    OR (_claim->>'bindingId'~uuid_pattern) IS DISTINCT FROM true
  THEN RETURN false; END IF;
  IF _operation=cloud_accounts.github_build_operation_id_v1(
    (_claim->>'organization')::uuid,(_claim->>'bindingId')::uuid,_claim->>'ref',_claim->>'commit')
  THEN RETURN true; END IF;

  predecessor:=cloud_accounts.read_ask_preview_retry_predecessor_v1(_operation,_claim);
  IF predecessor IS NULL THEN RETURN false; END IF;
  PERFORM 1 FROM cloud_accounts.github_build_retry_authorizations a
  WHERE (a.tenant_id,a.prior_operation_id,a.operation_id,a.approval_evidence_sha256)
    =((_claim->>'organization')::uuid,predecessor,_operation,_evidence)
    AND a.grant_id::text=_claim->>'grantId'
  FOR SHARE;
  RETURN FOUND;
END
$evidence$;

CREATE FUNCTION cloud_accounts.lock_github_build_retry_admission_v1(
  _tenant uuid,_actor uuid,_prior_operation uuid,_prior_work uuid,_failure_receipt uuid,
  _operation uuid,_claim jsonb,_prior_launch jsonb
) RETURNS timestamptz LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $admission$
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' OR pg_is_in_recovery()
    OR num_nonnulls(_tenant,_actor,_prior_operation,_prior_work,_failure_receipt,_operation,_claim,_prior_launch)<>8
    OR cloud_accounts.read_ask_preview_retry_predecessor_v1(_operation,_claim) IS DISTINCT FROM _prior_operation
  THEN RETURN NULL; END IF;

  PERFORM 1 FROM cloud_accounts.github_build_retry_authorizations a
  JOIN cloud_accounts.github_build_effects p ON (p.tenant_id,p.operation_id)=(a.tenant_id,a.prior_operation_id)
  WHERE (a.tenant_id,a.prior_operation_id,a.operation_id,a.failure_receipt_id,p.actor_id,p.work_id,p.launch)
    =(_tenant,_prior_operation,_operation,_failure_receipt,_actor,_prior_work,_prior_launch)
  FOR SHARE OF a,p;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN cloud_accounts.lock_exact_github_work_anchor_v1(_tenant,_actor,_operation,_claim);
END
$admission$;

REVOKE ALL ON FUNCTION cloud_accounts.github_build_retry_operation_id_v1(uuid,uuid,uuid,text),
  cloud_accounts.read_ask_preview_retry_predecessor_v1(uuid,jsonb),
  cloud_accounts.matches_github_build_approval_evidence_v1(uuid,jsonb,text),
  cloud_accounts.lock_github_build_retry_admission_v1(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,jsonb)
FROM PUBLIC,paige_cloud_account_runtime,paige_cloud_github_connect_approval_runtime;

GRANT EXECUTE ON FUNCTION cloud_accounts.matches_github_build_approval_evidence_v1(uuid,jsonb,text)
  TO paige_cloud_trust_owner;
GRANT EXECUTE ON FUNCTION cloud_accounts.github_build_operation_id_v1(uuid,uuid,text,text),
  cloud_accounts.lock_github_build_retry_admission_v1(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,jsonb)
  TO paige_native_work_owner;

-- Keep existing OIDs, definitions and ACLs except for the two exact admissible
-- operation predicates. The locked registration path still checks Trust.
DO $selector$
DECLARE
  principal text:=pg_get_functiondef('cloud_accounts.read_github_standing_work_principal_v1(uuid,jsonb)'::regprocedure);
  registration text:=pg_get_functiondef('cloud_accounts.lock_github_standing_work_registration_v1(uuid,jsonb)'::regprocedure);
  principal_anchor text:=$p$AND _operation = cloud_accounts.github_build_operation_id_v1(b.organization_id,b.id,b.ref,_claim->>'commit')$p$;
  registration_anchor text:=$r$IF cloud_accounts.github_build_operation_id_v1(org, binding, _claim->>'ref', _claim->>'commit') <> _operation THEN$r$;
BEGIN
  IF (length(principal)-length(replace(principal,principal_anchor,'')))<>length(principal_anchor)
    OR (length(registration)-length(replace(registration,registration_anchor,'')))<>length(registration_anchor)
  THEN RAISE EXCEPTION 'Original GitHub Work operation predicates differ'; END IF;
  EXECUTE replace(principal,principal_anchor,$p$AND (
      _operation = cloud_accounts.github_build_operation_id_v1(b.organization_id,b.id,b.ref,_claim->>'commit')
      OR cloud_accounts.read_ask_preview_retry_predecessor_v1(_operation,_claim) IS NOT NULL)$p$);
  EXECUTE replace(registration,registration_anchor,$r$IF
    cloud_accounts.github_build_operation_id_v1(org,binding,_claim->>'ref',_claim->>'commit')<>_operation
    AND cloud_accounts.read_ask_preview_retry_predecessor_v1(_operation,_claim) IS NULL THEN$r$);
END
$selector$;

-- Reuse the exact retained source without a new PUT, while minting a distinct
-- publication receipt for the new Work so the original record remains unique.
DO $source$
DECLARE
  original text:=pg_get_functiondef('cloud_accounts.claim_ask_preview_build_source_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb)'::regprocedure);
  recorder text:=pg_get_functiondef('cloud_accounts.record_ask_preview_build_source_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb,uuid,jsonb)'::regprocedure);
  declaration text:=$d$  r cloud_accounts.github_build_effects%ROWTYPE;$d$;
  insertion text:=$i$  INSERT INTO cloud_accounts.github_build_effects$i$;
  reply text:=$v$    'sourceArchive',r.source_archive);
END$v$;
  write_archive text:=$w$  UPDATE cloud_accounts.github_build_effects e SET source_archive=_archive$w$;
BEGIN
  IF (length(original)-length(replace(original,declaration,'')))<>length(declaration)
    OR (length(original)-length(replace(original,insertion,'')))<>length(insertion)
    OR (length(original)-length(replace(original,reply,'')))<>length(reply)
    OR (length(recorder)-length(replace(recorder,write_archive,'')))<>length(write_archive)
  THEN RAISE EXCEPTION 'Original pre-transport source procedure differs'; END IF;
  original:=replace(original,declaration,declaration||$d$
  original_archive jsonb;
  original_publication uuid;$d$);
  original:=replace(original,insertion,$i$  IF _operation IS DISTINCT FROM cloud_accounts.github_build_operation_id_v1(
    _tenant,(_claim->>'bindingId')::uuid,_claim->>'ref',_claim->>'commit') THEN
    SELECT p.source_archive,p.publication_id INTO original_archive,original_publication
    FROM cloud_accounts.github_build_effects p
    WHERE p.tenant_id=_tenant AND p.operation_id=cloud_accounts.read_ask_preview_retry_predecessor_v1(_operation,_claim)
      AND p.actor_id=_actor AND p.source_archive IS NOT NULL
    FOR SHARE;
    IF NOT FOUND THEN RETURN NULL; END IF;
  END IF;
  INSERT INTO cloud_accounts.github_build_effects$i$);
  original:=replace(original,reply,$v$    'sourceArchive',r.source_archive,'retainedSourceArchive',original_archive,
    'retainedPublicationId',original_publication);
END$v$);
  EXECUTE original;

  -- Receiving the old pointer does not make it a current source admission.
  -- The protected publisher records it only after fresh GitHub and S3 reads.
  EXECUTE replace(recorder,write_archive,$w$  IF _operation IS DISTINCT FROM cloud_accounts.github_build_operation_id_v1(
    _tenant,(_claim->>'bindingId')::uuid,_claim->>'ref',_claim->>'commit') THEN
    PERFORM 1 FROM cloud_accounts.github_build_effects p
    WHERE p.tenant_id=_tenant AND p.operation_id=cloud_accounts.read_ask_preview_retry_predecessor_v1(_operation,_claim)
      AND p.actor_id=_actor AND p.source_archive=_archive
    FOR SHARE;
    IF NOT FOUND THEN RETURN false; END IF;
  END IF;
  UPDATE cloud_accounts.github_build_effects e SET source_archive=_archive$w$);
END
$source$;

COMMIT;
