-- The confined admission runtime reaches exactly three Trust entries: one
-- authenticated head-review delivery, the original review publication port,
-- and the saved decision read. It never receives table access or CREATE.
GRANT USAGE ON SCHEMA paige_trust TO paige_cloud_website_admit_runtime;

GRANT EXECUTE ON FUNCTION
  paige_trust.record_github_production_head_review_for_accounts_v1(uuid,uuid,uuid,jsonb,text,uuid,text,text,timestamp with time zone),
  paige_trust.publish_github_production_website_review_for_accounts_v1(uuid,uuid,uuid,jsonb,jsonb,timestamp with time zone),
  paige_trust.read_github_production_website_decision_for_accounts_v1(uuid,uuid,text,text,uuid,uuid),
  paige_trust.read_github_production_reviewer_grant_for_accounts_v1(uuid,text,text,uuid,text,uuid,text)
  TO paige_cloud_website_admit_runtime;

DO $acl$
BEGIN
  IF current_user<>'paige_cloud_trust_owner' OR pg_is_in_recovery()
    OR NOT has_schema_privilege('paige_cloud_website_admit_runtime','paige_trust','USAGE')
    OR has_schema_privilege('paige_cloud_website_admit_runtime','paige_trust','CREATE')
    OR (SELECT array_agg(p.proname::text ORDER BY p.proname) FROM pg_proc p
      WHERE p.pronamespace='paige_trust'::regnamespace
        AND has_function_privilege('paige_cloud_website_admit_runtime',p.oid,'EXECUTE'))
      IS DISTINCT FROM ARRAY['publish_github_production_website_review_for_accounts_v1',
        'read_github_production_reviewer_grant_for_accounts_v1',
        'read_github_production_website_decision_for_accounts_v1',
        'record_github_production_head_review_for_accounts_v1']
  THEN RAISE EXCEPTION 'Admission Trust grants require the original Trust owner boundary'; END IF;
END
$acl$;
