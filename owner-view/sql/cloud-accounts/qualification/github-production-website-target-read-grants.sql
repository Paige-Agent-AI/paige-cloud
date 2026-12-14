-- The Accounts owner projects the registered production target for the
-- confined website runtimes. Only the registration columns are readable; the
-- target table remains owned by Work with no write or row-level bypass.
GRANT SELECT (organization_id,project_id,application_id,provider_target,production_ref,policy_revision)
  ON private.github_production_website_targets TO paige_cloud_accounts_owner;

DO $acl$
BEGIN
  IF current_user<>'paige_native_work_owner' OR pg_is_in_recovery()
    OR (SELECT array_agg(column_name::text ORDER BY column_name) FROM information_schema.columns c
        WHERE c.table_schema='private' AND c.table_name='github_production_website_targets'
          AND has_column_privilege('paige_cloud_accounts_owner','private.github_production_website_targets',
            c.column_name,'SELECT'))
      IS DISTINCT FROM ARRAY['application_id','organization_id','policy_revision','production_ref','project_id','provider_target']
  THEN RAISE EXCEPTION 'Website target projection requires the original Work owner boundary'; END IF;
END
$acl$;
