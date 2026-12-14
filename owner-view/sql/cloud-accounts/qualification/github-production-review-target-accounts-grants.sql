-- One additional Accounts read for the confined admission runtime: the
-- enrolled production review target. No table grant is added.
GRANT EXECUTE ON FUNCTION
  cloud_accounts.read_github_production_review_target_v1(text,text,text,text)
  TO paige_cloud_website_admit_runtime;

DO $acl$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR (SELECT array_agg(p.proname::text ORDER BY p.proname) FROM pg_proc p
      WHERE p.pronamespace='cloud_accounts'::regnamespace
        AND has_function_privilege('paige_cloud_website_admit_runtime',p.oid,'EXECUTE'))
      IS DISTINCT FROM ARRAY['can_access_github_production_delivery_v1',
        'finalize_github_production_website_event_v1','find_github_production_delivery_run_v1',
        'read_github_production_delivery_binding_v1','read_github_production_review_target_v1',
        'read_github_production_website_event_agent_run_v1','read_github_production_website_event_project_v1',
        'read_github_production_website_event_run_v1']
  THEN RAISE EXCEPTION 'Admission Accounts grants require the original Accounts owner boundary'; END IF;
END
$acl$;
