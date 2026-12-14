-- Accounts boundary for the protected production delivery workers. Grant only
-- their fixed entry points after verifying the original roles on the primary.
CREATE FUNCTION cloud_accounts.can_access_github_production_delivery_v1(
  _actor uuid, _tenant uuid, _project text, _app text, _action text
) RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $access$
  SELECT NOT pg_is_in_recovery() AND current_setting('transaction_isolation')='read committed'
    AND _action IN ('discover','saved','lifecycle','read','start','rollback')
    AND EXISTS (
      SELECT FROM cloud_accounts.memberships m JOIN cloud_accounts.registry_grants g
        ON (g.organization_id,g.account_id)=(m.organization_id,m.account_id)
      JOIN cloud_accounts.registry_targets t
        ON (t.organization_id,t.project_id)=(g.organization_id,g.project_id)
      WHERE (m.organization_id,m.account_id,g.project_id,t.application_id,t.environment_id)
        =(_tenant,_actor,_project,_app,'production') AND m.revoked_at IS NULL
        AND (_action NOT IN ('start','rollback') OR g.role='owner')
      FOR SHARE OF m,g,t
    )
$access$;

CREATE FUNCTION cloud_accounts.read_github_production_delivery_binding_v1(
  _actor uuid, _tenant uuid, _project text, _app text, _review uuid
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $read$
DECLARE
  bound jsonb;
BEGIN
  IF cloud_accounts.can_access_github_production_delivery_v1(_actor,_tenant,_project,_app,'read') IS DISTINCT FROM true
  THEN RETURN jsonb_build_object('status','denied'); END IF;
  IF NOT EXISTS (SELECT FROM pg_namespace n WHERE n.nspname='paige_trust' AND has_schema_privilege(n.oid,'USAGE'))
    OR has_function_privilege(to_regprocedure('paige_trust.find_github_production_delivery_binding_v1(uuid,uuid,text,text,uuid)')::oid,
      'EXECUTE') IS DISTINCT FROM true THEN RETURN NULL; END IF;
  bound := paige_trust.find_github_production_delivery_binding_v1(_actor,_tenant,_project,_app,_review);
  IF bound IS NULL THEN RETURN jsonb_build_object('status','denied'); END IF;
  RETURN bound||jsonb_build_object('status','current','actor',_actor,'nativeActor',_actor,'reviewId',_review);
END
$read$;

CREATE FUNCTION cloud_accounts.find_github_production_delivery_run_v1(
  _installation text, _repository text, _ref text, _commit text,
  _workflow text, _run text, _attempt text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $run$
BEGIN
  IF pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed'
    OR NOT EXISTS (SELECT FROM pg_namespace n WHERE n.nspname='paige_trust' AND has_schema_privilege(n.oid,'USAGE'))
    OR has_function_privilege(to_regprocedure('paige_trust.find_github_production_workflow_review_v1(text,text,text,text,text,text,text)')::oid,
      'EXECUTE') IS DISTINCT FROM true THEN RETURN NULL; END IF;
  -- An old delivery can identify the original Work. The admission callback
  -- separately checks whether the current actor and decision can create one.
  RETURN paige_trust.find_github_production_workflow_review_v1(_installation,_repository,_ref,_commit,_workflow,_run,_attempt);
END
$run$;

REVOKE ALL ON FUNCTION cloud_accounts.can_access_github_production_delivery_v1(uuid,uuid,text,text,text),
  cloud_accounts.read_github_production_delivery_binding_v1(uuid,uuid,text,text,uuid),
  cloud_accounts.find_github_production_delivery_run_v1(text,text,text,text,text,text,text) FROM PUBLIC;
DO $acl$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery() OR (SELECT count(*)
    FROM pg_proc f JOIN pg_roles r ON r.oid=f.proowner
    WHERE f.oid IN ('cloud_accounts.can_access_github_production_delivery_v1(uuid,uuid,text,text,text)'::regprocedure,
      'cloud_accounts.read_github_production_delivery_binding_v1(uuid,uuid,text,text,uuid)'::regprocedure,
      'cloud_accounts.find_github_production_delivery_run_v1(text,text,text,text,text,text,text)'::regprocedure)
      AND r.rolname=current_user AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND f.proacl=ARRAY[makeaclitem(f.proowner,f.proowner,'EXECUTE',false)])<>3
  THEN RAISE EXCEPTION 'Production delivery admission requires original Accounts custody'; END IF;
END
$acl$;
