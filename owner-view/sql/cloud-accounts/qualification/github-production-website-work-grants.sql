-- Least-privilege Accounts surface for the protected production website
-- workers and the native Work publisher composition. Only the fixed entry
-- points are granted; no runtime receives a table or schema write.
GRANT USAGE ON SCHEMA cloud_accounts TO paige_cloud_website_admit_runtime, paige_cloud_website_publish_runtime;

GRANT EXECUTE ON FUNCTION
  cloud_accounts.can_access_github_production_delivery_v1(uuid,uuid,text,text,text),
  cloud_accounts.read_github_production_delivery_binding_v1(uuid,uuid,text,text,uuid),
  cloud_accounts.find_github_production_delivery_run_v1(text,text,text,text,text,text,text),
  cloud_accounts.read_github_production_website_event_run_v1(uuid,uuid,text,text,uuid,uuid),
  cloud_accounts.read_github_production_website_event_project_v1(text,text,text,text),
  cloud_accounts.read_github_production_website_event_agent_run_v1(text,text,text,text,text,text,text,uuid,text,text,text),
  cloud_accounts.finalize_github_production_website_event_v1(
    uuid,uuid,text,text,uuid,uuid,uuid,uuid,jsonb,jsonb,jsonb,jsonb,timestamptz,timestamptz)
  TO paige_cloud_website_admit_runtime;

GRANT EXECUTE ON FUNCTION
  cloud_accounts.lock_github_production_website_publisher_inputs_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb,text),
  cloud_accounts.access_github_production_website_staged_receipt_for_work_v1(
    text,uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb,jsonb),
  cloud_accounts.lock_github_production_website_rollback_for_work_v1(uuid,uuid,uuid,jsonb,jsonb,text),
  cloud_accounts.read_github_production_website_publish_pin_for_work_v1(uuid,uuid,uuid,text,text)
  TO paige_native_work_owner;

DO $acl$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR (SELECT count(*) FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner
      WHERE p.oid IN (
        'cloud_accounts.can_access_github_production_delivery_v1(uuid,uuid,text,text,text)'::regprocedure,
        'cloud_accounts.read_github_production_delivery_binding_v1(uuid,uuid,text,text,uuid)'::regprocedure,
        'cloud_accounts.find_github_production_delivery_run_v1(text,text,text,text,text,text,text)'::regprocedure,
        'cloud_accounts.read_github_production_website_event_run_v1(uuid,uuid,text,text,uuid,uuid)'::regprocedure,
        'cloud_accounts.read_github_production_website_event_project_v1(text,text,text,text)'::regprocedure,
        'cloud_accounts.read_github_production_website_event_agent_run_v1(text,text,text,text,text,text,text,uuid,text,text,text)'::regprocedure,
        'cloud_accounts.finalize_github_production_website_event_v1(uuid,uuid,text,text,uuid,uuid,uuid,uuid,jsonb,jsonb,jsonb,jsonb,timestamptz,timestamptz)'::regprocedure)
        AND p.proowner=current_user::regrole
        AND has_function_privilege('paige_cloud_website_admit_runtime',p.oid,'EXECUTE')
        AND NOT EXISTS (SELECT FROM aclexplode(p.proacl) a
          WHERE a.grantee=to_regrole('paige_cloud_website_admit_runtime')::oid AND a.is_grantable))<>7
    OR (SELECT count(*) FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner
      WHERE p.oid IN (
        'cloud_accounts.lock_github_production_website_publisher_inputs_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb,text)'::regprocedure,
        'cloud_accounts.access_github_production_website_staged_receipt_for_work_v1(text,uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb,jsonb)'::regprocedure,
        'cloud_accounts.lock_github_production_website_rollback_for_work_v1(uuid,uuid,uuid,jsonb,jsonb,text)'::regprocedure,
        'cloud_accounts.read_github_production_website_publish_pin_for_work_v1(uuid,uuid,uuid,text,text)'::regprocedure)
        AND p.proowner=current_user::regrole
        AND has_function_privilege('paige_native_work_owner',p.oid,'EXECUTE'))<>4
    OR NOT has_schema_privilege('paige_cloud_website_admit_runtime','cloud_accounts','USAGE')
    OR NOT has_schema_privilege('paige_cloud_website_publish_runtime','cloud_accounts','USAGE')
    OR has_schema_privilege('paige_cloud_website_admit_runtime','cloud_accounts','CREATE')
    OR has_schema_privilege('paige_cloud_website_publish_runtime','cloud_accounts','CREATE')
  THEN RAISE EXCEPTION 'Production website Accounts grants require the original owner'; END IF;
END
$acl$;
