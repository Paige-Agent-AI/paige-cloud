-- Production decisions use the existing Trust ledger. Install under its
-- confined owner. The evidence publisher and Accounts caller require distinct
-- managed identities. This file grants neither one access.
DO $preimage$
BEGIN
  IF current_user <> 'paige_cloud_trust_owner' OR pg_is_in_recovery()
    OR NOT EXISTS (SELECT FROM pg_class c JOIN pg_roles r ON r.oid=c.relowner
      WHERE c.oid='paige_trust.cloud_source_dispatch_decisions'::regclass AND c.relowner=current_user::regrole
        AND coalesce(c.relacl,acldefault('r',c.relowner))=acldefault('r',c.relowner)
        AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls))
  THEN RAISE EXCEPTION 'Original confined Trust ledger required'; END IF;
END
$preimage$;

DO $family$
DECLARE
  prior text;
BEGIN
  LOCK TABLE paige_trust.cloud_source_dispatch_decisions IN ACCESS EXCLUSIVE MODE;
  SELECT pg_get_expr(conbin,conrelid) INTO STRICT prior FROM pg_constraint
    WHERE conrelid='paige_trust.cloud_source_dispatch_decisions'::regclass
      AND conname='cloud_trust_decision_family' AND contype='c' AND convalidated;
  IF position('github-production-review.v1' IN prior)>0 THEN RAISE EXCEPTION 'Production decision family already exists'; END IF;
  ALTER TABLE paige_trust.cloud_source_dispatch_decisions DROP CONSTRAINT cloud_trust_decision_family;
  EXECUTE 'ALTER TABLE paige_trust.cloud_source_dispatch_decisions ADD CONSTRAINT cloud_trust_decision_family CHECK (('
    || prior || $condition$) OR (decision_family='github-production-review.v1' AND standing_binding_id IS NULL
      AND requester_id=sponsor_id AND projection->>'environment' IS NOT DISTINCT FROM 'production'
      AND projection->>'organization' IS NOT DISTINCT FROM tenant_id::text))$condition$;
END
$family$;

CREATE UNIQUE INDEX cloud_github_production_review_identity
  ON paige_trust.cloud_source_dispatch_decisions (tenant_id,(authority->>'reviewId'))
  WHERE decision_family='github-production-review.v1';

CREATE FUNCTION paige_trust.lock_github_production_review_v1(_grant uuid,_operation uuid,_actor uuid,_source jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $read$
DECLARE
  d paige_trust.cloud_source_dispatch_decisions%ROWTYPE;
BEGIN
  IF pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_grant,_operation,_actor,_source)<>4 OR pg_column_size(_source)>4096 THEN RETURN NULL; END IF;
  SELECT * INTO d FROM paige_trust.cloud_source_dispatch_decisions r
  WHERE (r.id,r.operation_id,r.requester_id,r.sponsor_id)=(_grant,_operation,_actor,_actor)
    AND r.decision_family='github-production-review.v1' AND r.projection=_source
    AND r.tenant_id::text=_source->>'organization' FOR SHARE;
  IF NOT FOUND OR d.withdrawn_at IS NOT NULL OR (isfinite(d.valid_until) AND d.valid_until>clock_timestamp()) IS DISTINCT FROM true
  THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('authority',d.authority,'validUntil',d.valid_until);
END
$read$;

CREATE FUNCTION paige_trust.lock_github_production_review_read_v1(_review uuid,_operation uuid,_actor uuid,_source jsonb)
RETURNS timestamptz LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $saved$
BEGIN
  IF pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_review,_operation,_actor,_source)<>4 OR pg_column_size(_source)>4096 THEN RETURN NULL; END IF;
  PERFORM 1 FROM paige_trust.cloud_source_dispatch_decisions r
  WHERE (r.operation_id,r.requester_id,r.sponsor_id)=(_operation,_actor,_actor) AND r.tenant_id::text=_source->>'organization'
    AND r.decision_family='github-production-review.v1' AND r.authority->>'reviewId'=_review::text
    AND r.projection=_source FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- Effect withdrawal does not remove an authorized customer's saved Work.
  RETURN clock_timestamp()+interval '5 seconds';
END
$saved$;

-- A review/CI issuer must be independent of the Work start role. _approval
-- contains the original Accounts membership revisions and the funded receipt.
-- The Accounts lock independently rechecks that receipt before every effect.
CREATE FUNCTION paige_trust.publish_github_production_review_v1(
  _grant uuid,_operation uuid,_actor uuid,_source jsonb,_approval jsonb,_deadline timestamptz
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $publish$
DECLARE
  tenant uuid;
  existing paige_trust.cloud_source_dispatch_decisions%ROWTYPE;
  uuid_pattern constant text := '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$';
  source_keys constant text[] := ARRAY['organization','project','application','environment','bindingId','installationId','repositoryId','ref','commit'];
  approval_keys constant text[] := ARRAY['reviewId','generation','reviewEvidenceSha256','ciEvidenceSha256',
    'fundingReservationId','accountsMembershipRevision','accountsProjectGrantRevision'];
  workflow_keys constant text[] := ARRAY['evidenceInstallationId','pullNumber','workflowPath',
    'workflowSha256','workflowId','runId','runAttempt'];
  review_keys text[];
  evidence jsonb;
BEGIN
  IF current_user <> 'paige_cloud_trust_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation')<>'read committed' OR num_nonnulls(_grant,_operation,_actor)<>3
    OR (isfinite(_deadline) AND _deadline>clock_timestamp()) IS DISTINCT FROM true
    OR jsonb_typeof(_source) IS DISTINCT FROM 'object' OR pg_column_size(_source)>4096
    OR NOT (_source ?& source_keys) OR _source-source_keys<>'{}'::jsonb
    OR EXISTS (SELECT FROM jsonb_each(_source) WHERE jsonb_typeof(value)<>'string')
    OR _source->>'environment'<>'production' OR _source->>'organization' !~ uuid_pattern
    OR _source->>'bindingId' !~ uuid_pattern OR _source->>'commit' !~ '^[a-f0-9]{40}$' OR _source->>'commit'=repeat('0',40)
    OR jsonb_typeof(_approval) IS DISTINCT FROM 'object' OR pg_column_size(_approval)>4096
    OR NOT (_approval ?& approval_keys) OR _approval-approval_keys-'evidence'<>'{}'::jsonb
    OR EXISTS (SELECT FROM jsonb_each(_approval-'evidence') WHERE jsonb_typeof(value)<>'string')
    OR _approval->>'reviewId' !~ uuid_pattern OR _approval->>'fundingReservationId' !~ uuid_pattern
    OR _approval->>'accountsMembershipRevision' !~ uuid_pattern OR _approval->>'accountsProjectGrantRevision' !~ uuid_pattern
    OR _approval->>'generation' !~ '^[1-9][0-9]{0,18}$'
    OR _approval->>'reviewEvidenceSha256' !~ '^[a-f0-9]{64}$' OR _approval->>'ciEvidenceSha256' !~ '^[a-f0-9]{64}$'
  THEN RETURN false; END IF;
  IF _approval ? 'evidence' THEN
    evidence := _approval->'evidence';
    IF jsonb_typeof(evidence) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
    IF evidence->>'reviewMode'='agent' THEN
      review_keys := ARRAY['reviewMode','reviewedHead','agentReviewSha256'];
      IF evidence->>'reviewedHead' !~ '^[a-f0-9]{40}$' OR evidence->>'reviewedHead'=repeat('0',40)
        OR evidence->>'agentReviewSha256' IS DISTINCT FROM _approval->>'reviewEvidenceSha256' THEN RETURN false; END IF;
    ELSE
      review_keys := ARRAY['reviewerId','requesterGitHubId','approvalId'];
      IF evidence->>'reviewerId'=evidence->>'requesterGitHubId' OR EXISTS (
        SELECT FROM jsonb_each_text(evidence) WHERE key=ANY(review_keys) AND value !~ '^[1-9][0-9]{0,15}$'
      ) THEN RETURN false; END IF;
    END IF;
    IF NOT (evidence ?& (workflow_keys||review_keys)) OR evidence-workflow_keys-review_keys-'connectionMode'<>'{}'::jsonb
      OR EXISTS (SELECT FROM jsonb_each(evidence) WHERE jsonb_typeof(value)<>'string')
      OR EXISTS (SELECT FROM jsonb_each_text(evidence) WHERE key IN ('evidenceInstallationId','pullNumber','workflowId','runId','runAttempt')
          AND value !~ '^[1-9][0-9]{0,15}$')
      OR (evidence ? 'connectionMode' AND evidence->>'connectionMode' IS DISTINCT FROM 'unified')
      OR (evidence->>'evidenceInstallationId'=_source->>'installationId') IS DISTINCT FROM (evidence ? 'connectionMode')
      OR evidence->>'workflowPath' !~* '^\.github/workflows/[a-z0-9][a-z0-9_.-]{0,119}\.ya?ml$'
      OR evidence->>'workflowSha256' !~ '^[a-f0-9]{64}$'
    THEN RETURN false; END IF;
  END IF;
  tenant := (_source->>'organization')::uuid;
  INSERT INTO paige_trust.cloud_source_dispatch_decisions
    (id,tenant_id,requester_id,sponsor_id,operation_id,projection,authority,valid_until,decision_family)
  VALUES (_grant,tenant,_actor,_actor,_operation,_source,_approval,_deadline,'github-production-review.v1')
  ON CONFLICT DO NOTHING;
  IF FOUND AND _deadline<=clock_timestamp() THEN
    RAISE EXCEPTION 'Production decision publication expired' USING ERRCODE='42501';
  END IF;
  SELECT * INTO existing FROM paige_trust.cloud_source_dispatch_decisions d
  WHERE d.id=_grant AND d.operation_id=_operation AND d.tenant_id=tenant AND d.requester_id=_actor AND d.sponsor_id=_actor
    AND d.decision_family='github-production-review.v1' AND d.withdrawn_at IS NULL
    AND d.projection=_source AND d.authority=_approval AND d.valid_until=_deadline FOR SHARE;
  RETURN FOUND AND _deadline>clock_timestamp();
END
$publish$;

CREATE FUNCTION paige_trust.withdraw_github_production_review_v1(
  _grant uuid,_operation uuid,_tenant uuid,_actor uuid,_review uuid
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $withdraw$
DECLARE
  existing paige_trust.cloud_source_dispatch_decisions%ROWTYPE;
BEGIN
  IF current_user<>'paige_cloud_trust_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_grant,_operation,_tenant,_actor,_review)<>5 THEN RETURN false; END IF;
  SELECT * INTO existing FROM paige_trust.cloud_source_dispatch_decisions d
  WHERE (d.id,d.operation_id,d.tenant_id,d.requester_id,d.sponsor_id)=(_grant,_operation,_tenant,_actor,_actor)
    AND d.decision_family='github-production-review.v1' AND d.authority->>'reviewId'=_review::text FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF existing.withdrawn_at IS NULL THEN
    UPDATE paige_trust.cloud_source_dispatch_decisions SET withdrawn_at=clock_timestamp() WHERE id=existing.id;
  END IF;
  RETURN true;
END
$withdraw$;

REVOKE ALL ON FUNCTION paige_trust.lock_github_production_review_v1(uuid,uuid,uuid,jsonb),
  paige_trust.lock_github_production_review_read_v1(uuid,uuid,uuid,jsonb),
  paige_trust.publish_github_production_review_v1(uuid,uuid,uuid,jsonb,jsonb,timestamptz),
  paige_trust.withdraw_github_production_review_v1(uuid,uuid,uuid,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role,paige_cloud_account_runtime;

DO $acl$
BEGIN
  IF (SELECT count(*) FROM pg_proc p WHERE p.oid IN (
      'paige_trust.lock_github_production_review_v1(uuid,uuid,uuid,jsonb)'::regprocedure,
      'paige_trust.lock_github_production_review_read_v1(uuid,uuid,uuid,jsonb)'::regprocedure,
      'paige_trust.publish_github_production_review_v1(uuid,uuid,uuid,jsonb,jsonb,timestamptz)'::regprocedure,
      'paige_trust.withdraw_github_production_review_v1(uuid,uuid,uuid,uuid,uuid)'::regprocedure)
      AND p.proowner=current_user::regrole AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])<>4
  THEN RAISE EXCEPTION 'Production Trust functions require owner-only ACLs'; END IF;
END
$acl$;
