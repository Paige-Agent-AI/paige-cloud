-- The confined website logins reach only the fixed Work entries. Event intake
-- keeps the original automatic/reviewed registrars; the publisher keeps the
-- composition that ends in the original Accounts reservation and Work claim.
GRANT USAGE ON SCHEMA private TO paige_cloud_website_admit_runtime, paige_cloud_website_publish_runtime;

GRANT EXECUTE ON FUNCTION
  private.read_github_production_website_event_work_v1(uuid,uuid,uuid,uuid,uuid,jsonb),
  private.register_github_production_website_event_work_v1(uuid,uuid,uuid,jsonb,text,text,timestamptz)
  TO paige_cloud_website_admit_runtime;

GRANT EXECUTE ON FUNCTION
  private.read_github_production_website_publisher_job_v1(uuid,text,text,uuid,uuid),
  private.run_github_production_website_publisher_v1(text,uuid,text,text,uuid,uuid,integer,jsonb),
  private.access_github_production_website_publisher_staged_receipt_v1(text,uuid,text,text,uuid,uuid,integer,jsonb,jsonb)
  TO paige_cloud_website_publish_runtime;

DO $acl$
BEGIN
  IF current_user<>'paige_native_work_owner' OR pg_is_in_recovery()
    OR NOT has_schema_privilege('paige_cloud_website_admit_runtime','private','USAGE')
    OR NOT has_schema_privilege('paige_cloud_website_publish_runtime','private','USAGE')
    OR has_schema_privilege('paige_cloud_website_admit_runtime','private','CREATE')
    OR has_schema_privilege('paige_cloud_website_publish_runtime','private','CREATE')
    OR (SELECT array_agg(p.proname::text ORDER BY p.proname) FROM pg_proc p
      WHERE p.pronamespace='private'::regnamespace
        AND has_function_privilege('paige_cloud_website_publish_runtime',p.oid,'EXECUTE'))
      IS DISTINCT FROM ARRAY['access_github_production_website_publisher_staged_receipt_v1',
        'read_github_production_website_publisher_job_v1','run_github_production_website_publisher_v1']
    OR (SELECT array_agg(p.proname::text ORDER BY p.proname) FROM pg_proc p
      WHERE p.pronamespace='private'::regnamespace
        AND has_function_privilege('paige_cloud_website_admit_runtime',p.oid,'EXECUTE'))
      IS DISTINCT FROM ARRAY['read_github_production_website_event_work_v1',
        'register_github_production_website_event_work_v1']
  THEN RAISE EXCEPTION 'Production website runtime grants require the original Work owner'; END IF;
END
$acl$;
