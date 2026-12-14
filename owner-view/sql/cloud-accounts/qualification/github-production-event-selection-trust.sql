-- The event carries provider identity only. This locator returns the original
-- review and target, which Accounts and the Work registrar must revalidate.
CREATE FUNCTION paige_trust.find_github_production_workflow_review_v1(
  _installation text, _repository text, _ref text, _commit text,
  _workflow text, _run text, _attempt text
) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $selection$
  WITH candidates AS (
    SELECT jsonb_build_object(
      'status','current', 'actor',d.requester_id, 'reviewId',d.authority->>'reviewId',
      'operationId',d.operation_id, 'scope',jsonb_build_object('organization',d.tenant_id,
        'project',d.projection->>'project', 'application',d.projection->>'application', 'environment','production'),
      'run',jsonb_build_object('evidenceInstallationId',_installation, 'repositoryId',_repository,
        'ref',_ref, 'commit',_commit, 'workflowId',_workflow, 'runId',_run, 'runAttempt',_attempt)
    ) AS selection
    FROM paige_trust.cloud_source_dispatch_decisions d
    WHERE NOT pg_is_in_recovery()
      AND d.decision_family='github-production-review.v1' AND d.requester_id=d.sponsor_id
      AND d.projection->>'environment'='production' AND d.projection->>'organization'=d.tenant_id::text
      AND ((d.authority#>>'{evidence,connectionMode}'='unified' AND d.projection->>'installationId'=_installation)
        OR (d.authority#>>'{evidence,connectionMode}' IS NULL AND d.projection->>'installationId'<>_installation))
      AND (d.projection->>'repositoryId',d.projection->>'ref',d.projection->>'commit')=(_repository,_ref,_commit)
      AND (d.authority#>>'{evidence,evidenceInstallationId}',d.authority#>>'{evidence,workflowId}',
        d.authority#>>'{evidence,runId}',d.authority#>>'{evidence,runAttempt}')=(_installation,_workflow,_run,_attempt)
    LIMIT 2
  )
  -- A historical match can locate saved Work. Eligibility to create or send
  -- Work is enforced separately under the Accounts, Trust and funding locks.
  SELECT CASE count(*) WHEN 1 THEN jsonb_agg(selection)->0
    WHEN 0 THEN jsonb_build_object('status','ineligible') END FROM candidates
$selection$;

REVOKE ALL ON FUNCTION paige_trust.find_github_production_workflow_review_v1(text,text,text,text,text,text,text) FROM PUBLIC;
DO $acl$
BEGIN
  IF current_user<>'paige_cloud_trust_owner' OR NOT EXISTS (
    SELECT FROM pg_proc f
    WHERE f.oid='paige_trust.find_github_production_workflow_review_v1(text,text,text,text,text,text,text)'::regprocedure
      AND f.proowner=current_user::regrole AND f.proacl=ARRAY[makeaclitem(f.proowner,f.proowner,'EXECUTE',false)]
  ) THEN RAISE EXCEPTION 'Production event selection requires original Trust owner-only ACL'; END IF;
END
$acl$;
