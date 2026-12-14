-- Install as the original Work owner. Only the confined Accounts owner
-- may read the native lease through this exact protected routine.
BEGIN;

DO $preimage$
BEGIN
  IF current_user<>'paige_native_work_owner' OR NOT EXISTS (
    SELECT FROM pg_class WHERE oid='public.paige_durable_work'::regclass
      AND relowner=current_user::regrole AND relrowsecurity AND relforcerowsecurity)
  THEN RAISE EXCEPTION 'Original protected GitHub Work owner required'; END IF;
END
$preimage$;

CREATE FUNCTION private.lock_github_build_effect_lease_v1(
  _tenant uuid,_actor uuid,_operation uuid,_work uuid,_version bigint,_attempt integer,
  _claim jsonb,_marked_launch jsonb
) RETURNS timestamptz LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $lease$
DECLARE
  cutoff timestamptz;
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' OR pg_is_in_recovery()
    OR num_nonnulls(_tenant,_actor,_operation,_work,_version,_attempt,_claim)<>7
    OR _version<1 OR _attempt<1 OR jsonb_typeof(_claim) IS DISTINCT FROM 'object' OR pg_column_size(_claim)>4096
  THEN RETURN NULL; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('cloud_github_build:'||_tenant||':'||_operation,0));
  IF private.lock_github_standing_native_identity_v1(_tenant,_actor) IS DISTINCT FROM true THEN RETURN NULL; END IF;
  SELECT w.lease_until INTO cutoff FROM public.paige_durable_work w
  WHERE (w.tenant_id,w.initiating_user_id,w.intent_id,w.id,w.version,w.attempt_count)=
        (_tenant,_actor,_operation,_work,_version,_attempt)
    AND w.status='claimed' AND w.work_kind='cloud_github_build' AND w.capability_key='cloud_github_build'
    AND w.authority_context=jsonb_build_object('tenant_id',_tenant,'actor_user_id',_actor,
      'operation_id',_operation,'githubBuild',_claim-ARRAY['grantId','grantGeneration'])
    AND w.scope_epoch='cloud-github-build:'||(_claim->>'bindingId')
    AND ((_marked_launch IS NULL AND w.dispatch_started_attempt<_attempt AND w.request_payload IS NULL)
      OR (_marked_launch IS NOT NULL AND w.dispatch_started_attempt=_attempt AND w.request_payload=_marked_launch))
  FOR UPDATE;
  IF NOT FOUND OR (isfinite(cutoff) AND cutoff>clock_timestamp()) IS DISTINCT FROM true THEN RETURN NULL; END IF;
  RETURN cutoff;
END
$lease$;

REVOKE ALL ON FUNCTION private.lock_github_build_effect_lease_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb)
FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
