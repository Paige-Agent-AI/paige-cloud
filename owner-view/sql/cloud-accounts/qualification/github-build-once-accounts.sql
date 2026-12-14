-- Install under the existing confined Accounts owner. The two functions
-- deliberately have separate callers: Trust publication and native Work.
BEGIN;

DO $preimage$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner'
    OR NOT EXISTS (SELECT FROM pg_roles WHERE oid=current_user::regrole
                   AND NOT (rolcanlogin OR rolsuper OR rolbypassrls))
    OR NOT EXISTS (SELECT FROM pg_namespace WHERE nspname='cloud_accounts' AND nspowner=current_user::regrole)
    OR (SELECT count(*) FROM pg_proc
        WHERE oid IN ('cloud_accounts.read_github_standing_work_principal_v1(uuid,jsonb)'::regprocedure,
                     'cloud_accounts.lock_github_standing_work_registration_v1(uuid,jsonb)'::regprocedure,
                     'cloud_accounts.lock_github_deployment_decision_snapshot_v1(jsonb,uuid)'::regprocedure)
          AND proowner=current_user::regrole AND prosecdef AND NOT proisstrict)<>3
  THEN RAISE EXCEPTION 'Original confined Accounts GitHub binding authority required'; END IF;
END
$preimage$;

CREATE FUNCTION cloud_accounts.lock_github_build_approval_snapshot_v1(_operation uuid,_actor uuid,_claim jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $snapshot$
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' OR pg_is_in_recovery()
    OR _operation IS NULL OR _actor IS NULL OR jsonb_typeof(_claim) IS DISTINCT FROM 'object'
    OR pg_column_size(_claim)>4096 OR _actor IS DISTINCT FROM
      cloud_accounts.read_github_standing_work_principal_v1(_operation,_claim) THEN RETURN NULL; END IF;
  RETURN cloud_accounts.lock_github_deployment_decision_snapshot_v1(
    _claim-ARRAY['grantId','grantGeneration','commit'],_actor);
END
$snapshot$;

CREATE FUNCTION cloud_accounts.lock_exact_github_work_anchor_v1(
  _org uuid,_actor uuid,_operation uuid,_claim jsonb
) RETURNS timestamptz LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $anchor$
DECLARE
  cutoff timestamptz;
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' OR pg_is_in_recovery()
    OR num_nonnulls(_org,_actor,_operation)<>3 OR _claim->>'organization' IS DISTINCT FROM _org::text
    OR NOT EXISTS (SELECT FROM pg_namespace WHERE nspname='paige_trust' AND has_schema_privilege(oid,'USAGE'))
    OR has_function_privilege(to_regprocedure(
      'paige_trust.is_current_github_build_once_v1(uuid,uuid,uuid,jsonb)')::oid,'EXECUTE') IS DISTINCT FROM true
  THEN RETURN NULL; END IF;

  BEGIN
    SELECT a.valid_until INTO STRICT cutoff
    FROM cloud_accounts.lock_github_standing_work_registration_v1(_operation,_claim) a
    WHERE (a.operation_id,a.native_tenant,a.native_actor,a.current_claim)=(_operation,_org,_actor,_claim);
  EXCEPTION WHEN no_data_found OR too_many_rows THEN RETURN NULL;
  END;

  IF paige_trust.is_current_github_build_once_v1(_operation,_org,_actor,_claim) IS DISTINCT FROM true
    OR (isfinite(cutoff) AND cutoff>clock_timestamp()) IS DISTINCT FROM true THEN RETURN NULL; END IF;
  RETURN cutoff;
END
$anchor$;

REVOKE ALL ON FUNCTION cloud_accounts.lock_github_build_approval_snapshot_v1(uuid,uuid,jsonb),
  cloud_accounts.lock_exact_github_work_anchor_v1(uuid,uuid,uuid,jsonb)
FROM PUBLIC,paige_cloud_account_runtime;
COMMIT;
