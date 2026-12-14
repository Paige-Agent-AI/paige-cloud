-- Confined wrappers for the already-approved first private Ask build.
-- The native Work owner remains the sole writer. No caller grant is installed
-- by this source. A requested build cannot publish its own Trust approval.
BEGIN;

DO $owner$
BEGIN
  IF current_user <> 'paige_native_work_owner' OR pg_is_in_recovery()
    OR NOT EXISTS (SELECT FROM pg_namespace WHERE nspname='private' AND nspowner=current_user::regrole)
    OR NOT EXISTS (SELECT FROM pg_class WHERE oid='public.paige_durable_work'::regclass
      AND relowner=current_user::regrole AND relrowsecurity AND relforcerowsecurity)
  THEN RAISE EXCEPTION 'Original confined Ask Work owner required'; END IF;
END
$owner$;

CREATE FUNCTION private.open_ask_preview_github_work_v1(_actor uuid,_operation uuid,_claim jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $open$
DECLARE
  tenant constant uuid := 'e5e8967a-215f-4716-8daa-3b6346e08c0d';
  anchor jsonb;
  work jsonb;
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' OR pg_is_in_recovery()
    OR _actor IS NULL OR _operation IS NULL
    OR (_claim @> jsonb_build_object('organization',tenant,'project','ask-paige','application','ask-paige',
      'environment','preview','repositoryId','1491701857','ref','refs/heads/ask-preview-reviewed',
      'commit','306728536cb8c53a321f43b7172e8042846c7453','grantGeneration','1')) IS DISTINCT FROM true
  THEN RETURN NULL; END IF;
  anchor:=private.project_direct_cloud_work_scope_v1(tenant,_actor,_actor,
        jsonb_build_object('organization',tenant,'githubBuildOperation',_operation,'githubBuildClaim',_claim));
  IF anchor IS NULL THEN RETURN NULL; END IF;
  work:=private.register_github_standing_work_v1(_operation,_claim);
  IF work IS NULL THEN RAISE EXCEPTION 'Original Ask Work registration unavailable' USING ERRCODE='42501'; END IF;
  RETURN work;
END
$open$;

CREATE FUNCTION private.mark_ask_preview_github_work_v1(
  _actor uuid,_operation uuid,_work uuid,_version bigint,_attempt integer,_claim jsonb,_launch jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $mark$
BEGIN
  -- The existing native marker and mounted Accounts effect ledger enforce
  -- the pinned tenant, commit, lease, archive and recipe again at the write.
  RETURN private.mark_and_record_github_standing_work_start_v1(
    'e5e8967a-215f-4716-8daa-3b6346e08c0d'::uuid,_actor,_operation,_work,_version,_attempt,_claim,_launch);
END
$mark$;

REVOKE ALL ON FUNCTION private.open_ask_preview_github_work_v1(uuid,uuid,jsonb),
  private.mark_ask_preview_github_work_v1(uuid,uuid,uuid,bigint,integer,jsonb,jsonb)
FROM PUBLIC,anon,authenticated,service_role,paige_cloud_account_runtime;
COMMIT;
