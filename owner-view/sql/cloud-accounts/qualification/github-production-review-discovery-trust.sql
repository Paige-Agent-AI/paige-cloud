-- An unlocked locator. The Accounts gate revalidates each exact decision before disclosure.
CREATE FUNCTION paige_trust.find_github_production_reviews_v1(
  _actor uuid,_tenant uuid,_project text,_app text,_binding uuid
) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $reviews$
  SELECT coalesce(jsonb_agg(d.candidate ORDER BY d.valid_until DESC,d.id),'[]'::jsonb)
  FROM (
    SELECT r.valid_until,r.id,jsonb_build_object('reviewId',r.authority->>'reviewId',
      'operationId',r.operation_id,'claim',r.projection||jsonb_build_object(
        'grantId',r.id,'grantGeneration',r.authority->>'generation')) AS candidate
    FROM paige_trust.cloud_source_dispatch_decisions r
    WHERE (r.requester_id,r.sponsor_id,r.tenant_id)=(_actor,_actor,_tenant)
      AND r.decision_family='github-production-review.v1' AND r.withdrawn_at IS NULL
      AND isfinite(r.valid_until) AND r.valid_until>statement_timestamp()
      AND (r.projection->>'project',r.projection->>'application',r.projection->>'environment',r.projection->>'bindingId')
        =(_project,_app,'production',_binding::text)
      AND NOT pg_is_in_recovery()
    ORDER BY r.valid_until DESC,r.id LIMIT 8
  ) d
$reviews$;

REVOKE ALL ON FUNCTION paige_trust.find_github_production_reviews_v1(uuid,uuid,text,text,uuid) FROM PUBLIC;
DO $owner$
BEGIN
  IF current_user<>'paige_cloud_trust_owner' OR NOT EXISTS (
    SELECT FROM pg_proc f WHERE f.oid='paige_trust.find_github_production_reviews_v1(uuid,uuid,text,text,uuid)'::regprocedure
      AND f.proowner=current_user::regrole
      AND f.proacl=ARRAY[makeaclitem(f.proowner,f.proowner,'EXECUTE',false)]
  ) THEN RAISE EXCEPTION 'Production review locator requires original Trust owner-only ACL'; END IF;
END
$owner$;
