-- Customer-neutral private preview Work entry. The original Ask wrapper pinned
-- one tenant, repository, ref, commit and generation; this successor validates
-- only the standing claim shape and lets the original standing-grant resolver,
-- native identity lock and Accounts/Trust registration decide authority.
BEGIN;

DO $owner$
BEGIN
  IF current_user <> 'paige_native_work_owner' OR pg_is_in_recovery()
    OR NOT EXISTS (SELECT FROM pg_namespace WHERE nspname='private' AND nspowner=current_user::regrole)
    OR NOT EXISTS (SELECT FROM pg_class WHERE oid='public.paige_durable_work'::regclass
      AND relowner=current_user::regrole AND relrowsecurity AND relforcerowsecurity)
  THEN RAISE EXCEPTION 'Original confined preview Work owner required'; END IF;
END
$owner$;

CREATE FUNCTION private.open_preview_github_work_v1(_actor uuid,_operation uuid,_claim jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $open$
DECLARE
  claim_keys constant text[] := ARRAY['organization','project','application','environment',
    'bindingId','grantId','grantGeneration','installationId','repositoryId','ref','commit'];
  tenant uuid;
  anchor jsonb;
  work jsonb;
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' OR pg_is_in_recovery()
    OR _actor IS NULL OR _operation IS NULL
    OR jsonb_typeof(_claim) IS DISTINCT FROM 'object' OR pg_column_size(_claim)>4096
    OR NOT (_claim ?& claim_keys) OR _claim-claim_keys<>'{}'::jsonb
    OR EXISTS (SELECT FROM jsonb_each(_claim) WHERE jsonb_typeof(value)<>'string')
    OR (_claim->>'organization' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') IS NOT TRUE
    OR (_claim->>'bindingId' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') IS NOT TRUE
    OR (_claim->>'grantId' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') IS NOT TRUE
    OR (_claim->>'grantGeneration' ~ '^[1-9][0-9]{0,18}$') IS NOT TRUE
    OR (_claim->>'project' ~ '^[a-z0-9][a-z0-9-]{0,47}$') IS NOT TRUE
    OR (_claim->>'application' ~ '^[a-z0-9][a-z0-9-]{0,47}$') IS NOT TRUE
    OR (_claim->>'environment' ~ '^[a-z0-9][a-z0-9-]{0,47}$') IS NOT TRUE OR _claim->>'environment'<>'preview'
    OR (_claim->>'installationId' ~ '^[1-9][0-9]{0,19}$') IS NOT TRUE
    OR (_claim->>'repositoryId' ~ '^[1-9][0-9]{0,19}$') IS NOT TRUE
    OR (_claim->>'commit' ~ '^[a-f0-9]{40}$' AND _claim->>'commit'<>repeat('0',40)) IS NOT TRUE
  THEN RETURN NULL; END IF;
  tenant := (_claim->>'organization')::uuid;
  anchor := private.project_direct_cloud_work_scope_v1(tenant,_actor,_actor,
    jsonb_build_object('organization',tenant,'githubBuildOperation',_operation,'githubBuildClaim',_claim));
  IF anchor IS NULL THEN RETURN NULL; END IF;
  work := private.register_github_standing_work_v1(_operation,_claim);
  IF work IS NULL THEN RAISE EXCEPTION 'Preview Work registration unavailable' USING ERRCODE='42501'; END IF;
  RETURN work;
END
$open$;

CREATE FUNCTION private.mark_preview_github_work_v1(
  _actor uuid,_operation uuid,_work uuid,_version bigint,_attempt integer,_claim jsonb,_launch jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $mark$
BEGIN
  IF jsonb_typeof(_claim) IS DISTINCT FROM 'object'
    OR (_claim->>'organization' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') IS NOT TRUE
    OR (_claim->>'environment') IS DISTINCT FROM 'preview'
  THEN RETURN NULL; END IF;
  RETURN private.mark_and_record_github_standing_work_start_v1(
    (_claim->>'organization')::uuid,_actor,_operation,_work,_version,_attempt,_claim,_launch);
END
$mark$;

REVOKE ALL ON FUNCTION private.open_preview_github_work_v1(uuid,uuid,jsonb),
  private.mark_preview_github_work_v1(uuid,uuid,uuid,bigint,integer,jsonb,jsonb)
FROM PUBLIC,anon,authenticated,service_role,paige_cloud_account_runtime;
COMMIT;
