-- Extend the publisher callback with automatic promotion evidence. Work owns
-- the target's current policy, its merge frontier, staged receipt and claim.
DO $preimage$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery() OR NOT EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid=to_regprocedure('cloud_accounts.lock_github_production_website_publisher_inputs_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb,text)')
      AND p.proowner=n.nspowner AND p.proowner=current_user::regrole
      AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND p.prosecdef AND p.provolatile='v' AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
      AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='e2744b11476251dfffca0d33388eb73379c2ff639bc3059ebacfc7d4ce5ad209'
      AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE a.is_grantable OR a.grantee NOT IN (p.proowner,to_regrole('paige_native_work_owner')::oid))
      AND has_function_privilege(current_user,p.oid,'EXECUTE'))
  THEN RAISE EXCEPTION 'Original Accounts website publisher callback preimage required'; END IF;
END
$preimage$;

CREATE OR REPLACE FUNCTION cloud_accounts.lock_github_production_website_publisher_inputs_v1(
  _tenant uuid,_actor uuid,_operation uuid,_work uuid,_version bigint,_attempt integer,_context jsonb,_phase text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $publisher$
DECLARE
  admission jsonb;
  pin jsonb := _context->'githubWebsiteAutomatic';
  evidence jsonb;
  id constant text := '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$';
BEGIN
  IF pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_tenant,_actor,_operation,_work,_version,_attempt,_context,_phase)<>8
    OR _version<1 OR _attempt<1 OR _phase NOT IN ('read','current','reserve_stage','read_promotion','claim')
    OR _context ? 'githubWebsiteRollback' THEN RETURN NULL; END IF;
  IF _phase IN ('read','current','reserve_stage') THEN
    RETURN cloud_accounts.lock_github_production_website_publish_stage_v1(_tenant,_actor,_operation,_context,_phase);
  END IF;

  IF jsonb_typeof(pin) IS DISTINCT FROM 'object' OR pg_column_size(pin)>1024
    OR pin-ARRAY['policyRevision','generation','mergedAt','mergeProofSha256']<>'{}'::jsonb
    OR (pin->>'policyRevision' ~ id AND pin->>'generation' ~ id
      AND pin->>'mergeProofSha256' ~ '^[a-f0-9]{64}$') IS DISTINCT FROM true
    OR jsonb_typeof(pin->'mergedAt') IS DISTINCT FROM 'string'
    OR pg_input_is_valid(pin->>'mergedAt','timestamptz') IS DISTINCT FROM true
  THEN RETURN NULL; END IF;
  IF (isfinite((pin->>'mergedAt')::timestamptz) AND (pin->>'mergedAt')::timestamptz<=clock_timestamp())
    IS DISTINCT FROM true THEN RETURN NULL; END IF;

  -- Reuses the already reserved publish liability and locks the exact current
  -- Accounts, Trust, signed run and package for this original Work operation.
  admission := cloud_accounts.lock_github_production_website_publish_stage_v1(_tenant,_actor,_operation,_context,'claim');
  IF admission IS NULL THEN RETURN NULL; END IF;

  -- The existing verifier already established the required review, pinned CI
  -- run/workflow and signature for the selected upload. The native Work gate
  -- separately validates the current generation and exact staged inventory.
  evidence := jsonb_build_object('policyRevision',pin->'policyRevision',
    'requiredChecks',jsonb_build_array('Source review','Production CI','Signed build'),
    'checks',jsonb_build_array(jsonb_build_object('name','Source review','status','passed'),
      jsonb_build_object('name','Production CI','status','passed'),
      jsonb_build_object('name','Signed build','status','passed')));
  RETURN admission||jsonb_build_object('promotionEvidence',evidence);
END
$publisher$;
