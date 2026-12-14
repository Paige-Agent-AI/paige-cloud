-- Protected callbacks used only by the original Work reader. No caller grants.
CREATE FUNCTION cloud_accounts.find_github_production_saved_review_v1(
  _actor uuid,_tenant uuid,_operation uuid,_source jsonb
) RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $review$
BEGIN
  IF pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_actor,_tenant,_operation,_source)<>4
    OR jsonb_typeof(_source) IS DISTINCT FROM 'object' OR pg_column_size(_source)>4096
    OR _source->>'organization' IS DISTINCT FROM _tenant::text OR _source->>'environment' IS DISTINCT FROM 'production'
    OR NOT EXISTS (SELECT FROM pg_namespace n WHERE n.nspname='paige_trust' AND has_schema_privilege(n.oid,'USAGE'))
    OR has_function_privilege(to_regprocedure('paige_trust.find_github_production_saved_review_v1(uuid,uuid,uuid,jsonb)')::oid,
      'EXECUTE') IS DISTINCT FROM true
    OR NOT EXISTS (
      SELECT FROM cloud_accounts.memberships m JOIN cloud_accounts.registry_grants g
        ON (m.organization_id,m.account_id)=(g.organization_id,g.account_id)
      JOIN cloud_accounts.registry_targets t
        ON (t.organization_id,t.project_id)=(g.organization_id,g.project_id)
      WHERE (m.organization_id,m.account_id,g.project_id,t.application_id,t.environment_id)
        =(_tenant,_actor,_source->>'project',_source->>'application','production') AND m.revoked_at IS NULL
    ) THEN RETURN NULL; END IF;
  RETURN paige_trust.find_github_production_saved_review_v1(_actor,_tenant,_operation,_source);
END
$review$;

CREATE FUNCTION cloud_accounts.read_github_production_terminal_status_v1(
  _tenant uuid,_actor uuid,_operation uuid,_work uuid,_version bigint,_attempt integer,_source jsonb
) RETURNS text LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $terminal$
  SELECT CASE e.production_terminal->>'status'
    WHEN 'SUCCEEDED' THEN 'built'
    WHEN 'FAILED' THEN 'failed'
    WHEN 'FAULT' THEN 'failed'
    WHEN 'STOPPED' THEN 'failed'
    WHEN 'TIMED_OUT' THEN 'failed'
    END
  FROM cloud_accounts.github_build_effects e
  WHERE (e.tenant_id,e.actor_id,e.operation_id,e.work_id,e.attempt)=(_tenant,_actor,_operation,_work,_attempt)
    AND e.claim-ARRAY['grantId','grantGeneration']=_source
    AND _source->>'organization'=_tenant::text AND _source->>'environment'='production'
    AND e.marked_version<=_version AND e.production_target IS NOT NULL AND e.launch IS NOT NULL
    AND e.disposition='acknowledged' AND e.build_id IS NOT NULL AND e.send_id IS NOT NULL
    AND e.production_capacity_released_at<=clock_timestamp() AND isfinite(e.production_capacity_released_at)
    AND e.production_terminal->>'evidenceSha256'~'^[a-f0-9]{64}$'
    AND NOT pg_is_in_recovery() AND current_setting('transaction_isolation')='read committed'
$terminal$;

REVOKE ALL ON FUNCTION cloud_accounts.find_github_production_saved_review_v1(uuid,uuid,uuid,jsonb),
  cloud_accounts.read_github_production_terminal_status_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb) FROM PUBLIC;
DO $acl$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR (SELECT count(*) FROM pg_proc f WHERE f.oid IN (
      'cloud_accounts.find_github_production_saved_review_v1(uuid,uuid,uuid,jsonb)'::regprocedure,
      'cloud_accounts.read_github_production_terminal_status_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb)'::regprocedure)
    AND f.proowner=current_user::regrole AND f.proacl=ARRAY[makeaclitem(f.proowner,f.proowner,'EXECUTE',false)])<>2
  THEN RAISE EXCEPTION 'Saved production callbacks require original Accounts owner-only ACLs'; END IF;
END
$acl$;
