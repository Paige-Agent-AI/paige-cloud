-- Locates the original closed decision. The Accounts caller must recheck it
-- under the same locks used by the registrar before exposing the private policy.
CREATE FUNCTION paige_trust.find_github_production_evidence_selection_v1(
  _actor uuid,_tenant uuid,_project text,_app text,_review uuid
) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $selection$
  SELECT jsonb_build_object('operationId',r.operation_id,'claim',r.projection||jsonb_build_object(
    'grantId',r.id,'grantGeneration',r.authority->>'generation'))
  FROM paige_trust.cloud_source_dispatch_decisions r
  WHERE (r.requester_id,r.sponsor_id,r.tenant_id)=(_actor,_actor,_tenant)
    AND r.decision_family='github-production-review.v1' AND r.authority->>'reviewId'=_review::text
    AND (r.projection->>'project',r.projection->>'application',r.projection->>'environment')=(_project,_app,'production')
    AND jsonb_typeof(r.authority->'evidence')='object'
    AND r.withdrawn_at IS NULL AND r.valid_until>statement_timestamp() AND isfinite(r.valid_until)
    AND NOT pg_is_in_recovery()
$selection$;

REVOKE ALL ON FUNCTION paige_trust.find_github_production_evidence_selection_v1(uuid,uuid,text,text,uuid) FROM PUBLIC;
DO $acl$
BEGIN
  IF current_user<>'paige_cloud_trust_owner' OR NOT EXISTS (
    SELECT FROM pg_proc f WHERE f.oid='paige_trust.find_github_production_evidence_selection_v1(uuid,uuid,text,text,uuid)'::regprocedure
      AND f.proowner=current_user::regrole AND f.proacl=ARRAY[makeaclitem(f.proowner,f.proowner,'EXECUTE',false)]
  ) THEN RAISE EXCEPTION 'Production evidence selector requires original Trust owner-only ACL'; END IF;
END
$acl$;
