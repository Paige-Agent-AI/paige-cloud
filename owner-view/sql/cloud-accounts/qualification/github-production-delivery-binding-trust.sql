-- Recover a saved release's original binding even after the review was withdrawn.
-- Accounts independently verifies the customer scope. Current admission still
-- uses the Trust, source, and funding locks in the existing Work registrar.
CREATE FUNCTION paige_trust.find_github_production_delivery_binding_v1(
  _actor uuid, _tenant uuid, _project text, _app text, _review uuid
) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $binding$
  SELECT jsonb_build_object('operationId',d.operation_id,'source',d.projection,
    'grantId',d.id,'grantGeneration',d.authority->>'generation')
  FROM paige_trust.cloud_source_dispatch_decisions d
  WHERE NOT pg_is_in_recovery()
    AND (d.tenant_id,d.requester_id,d.sponsor_id)=(_tenant,_actor,_actor)
    AND d.decision_family='github-production-review.v1'
    AND d.authority->>'reviewId'=_review::text
    AND (d.projection->>'organization',d.projection->>'project',d.projection->>'application',d.projection->>'environment')
      =(_tenant::text,_project,_app,'production')
$binding$;

REVOKE ALL ON FUNCTION paige_trust.find_github_production_delivery_binding_v1(uuid,uuid,text,text,uuid) FROM PUBLIC;
DO $acl$
BEGIN
  IF current_user<>'paige_cloud_trust_owner' OR pg_is_in_recovery() OR NOT EXISTS (
    SELECT FROM pg_proc f JOIN pg_roles r ON r.oid=f.proowner
    WHERE f.oid='paige_trust.find_github_production_delivery_binding_v1(uuid,uuid,text,text,uuid)'::regprocedure
      AND r.rolname=current_user AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND f.proacl=ARRAY[makeaclitem(f.proowner,f.proowner,'EXECUTE',false)]
  ) THEN RAISE EXCEPTION 'Production delivery binding requires original Trust custody'; END IF;
END
$acl$;
