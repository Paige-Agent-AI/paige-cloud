-- Finds only the historical review identity for one exact original Work source.
-- The original saved-Work reader independently locks current viewing authority.
CREATE FUNCTION paige_trust.find_github_production_saved_review_v1(
  _actor uuid,_tenant uuid,_operation uuid,_source jsonb
) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $review$
  SELECT CASE WHEN count(*)=1 THEN min(r.authority->>'reviewId')::uuid END
  FROM paige_trust.cloud_source_dispatch_decisions r
  WHERE (r.requester_id,r.sponsor_id,r.tenant_id,r.operation_id)=(_actor,_actor,_tenant,_operation)
    AND r.decision_family='github-production-review.v1' AND r.projection=_source
    AND NOT pg_is_in_recovery()
$review$;

REVOKE ALL ON FUNCTION paige_trust.find_github_production_saved_review_v1(uuid,uuid,uuid,jsonb) FROM PUBLIC;
DO $acl$
BEGIN
  IF current_user<>'paige_cloud_trust_owner' OR NOT EXISTS (
    SELECT FROM pg_proc f WHERE f.oid='paige_trust.find_github_production_saved_review_v1(uuid,uuid,uuid,jsonb)'::regprocedure
      AND f.proowner=current_user::regrole AND f.proacl=ARRAY[makeaclitem(f.proowner,f.proowner,'EXECUTE',false)]
  ) THEN RAISE EXCEPTION 'Saved production review locator requires original Trust owner-only ACL'; END IF;
END
$acl$;
