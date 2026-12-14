-- The approved GitHub integration login can be granted these specific
-- Accounts operations at activation. It needs no access to private schemas.
BEGIN;

DO $owner$
BEGIN
  IF current_user <> 'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR NOT EXISTS (SELECT FROM pg_namespace WHERE nspname='cloud_accounts' AND nspowner=current_user::regrole)
    OR to_regclass('cloud_accounts.github_build_effects') IS NULL
  THEN RAISE EXCEPTION 'Original confined Ask build Accounts owner required'; END IF;
END
$owner$;

CREATE FUNCTION cloud_accounts.open_ask_preview_github_work_v1(_actor uuid,_operation uuid,_claim jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $open$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_namespace WHERE nspname='private' AND has_schema_privilege(oid,'USAGE'))
    OR has_function_privilege(to_regprocedure('private.open_ask_preview_github_work_v1(uuid,uuid,jsonb)')::oid,'EXECUTE')
      IS DISTINCT FROM true THEN RETURN NULL; END IF;
  RETURN private.open_ask_preview_github_work_v1(_actor,_operation,_claim);
END
$open$;

CREATE FUNCTION cloud_accounts.mark_ask_preview_github_work_v1(
  _actor uuid,_operation uuid,_work uuid,_version bigint,_attempt integer,_claim jsonb,_launch jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $mark$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_namespace WHERE nspname='private' AND has_schema_privilege(oid,'USAGE'))
    OR has_function_privilege(to_regprocedure(
      'private.mark_ask_preview_github_work_v1(uuid,uuid,uuid,bigint,integer,jsonb,jsonb)')::oid,'EXECUTE')
      IS DISTINCT FROM true THEN RETURN NULL; END IF;
  RETURN private.mark_ask_preview_github_work_v1(_actor,_operation,_work,_version,_attempt,_claim,_launch);
END
$mark$;

REVOKE ALL ON FUNCTION cloud_accounts.open_ask_preview_github_work_v1(uuid,uuid,jsonb),
  cloud_accounts.mark_ask_preview_github_work_v1(uuid,uuid,uuid,bigint,integer,jsonb,jsonb)
FROM PUBLIC,paige_cloud_account_runtime;
COMMIT;
