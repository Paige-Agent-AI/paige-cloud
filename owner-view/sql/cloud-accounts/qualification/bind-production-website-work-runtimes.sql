-- Bind the two confined production website logins after their least-privilege
-- grants and exact function rosters are verified. The operator supplies only
-- generated SCRAM verifiers; the plaintext never reaches the database.
DO $bind$
DECLARE
  admit_verifier text := current_setting('paige.website.admit.verifier',true);
  publish_verifier text := current_setting('paige.website.publish.verifier',true);
  admit_private text[];
  publish_private text[];
  admit_accounts text[];
  scram constant text := '^SCRAM-SHA-256\$4096:[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$';
BEGIN
  PERFORM set_config('paige.website.admit.verifier','',true);
  PERFORM set_config('paige.website.publish.verifier','',true);
  IF current_database()<>'paige_cloud' OR pg_is_in_recovery()
    OR current_user<>'cloud_migration_admin' OR session_user<>current_user
    OR current_setting('transaction_isolation')<>'read committed'
    OR (admit_verifier ~ scram) IS DISTINCT FROM true
    OR (publish_verifier ~ scram) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Production website runtime binding preimage unavailable'; END IF;

  SELECT array_agg(p.proname::text ORDER BY p.proname) INTO admit_private FROM pg_proc p
  WHERE p.pronamespace='private'::regnamespace
    AND has_function_privilege('paige_cloud_website_admit_runtime',p.oid,'EXECUTE');
  SELECT array_agg(p.proname::text ORDER BY p.proname) INTO publish_private FROM pg_proc p
  WHERE p.pronamespace='private'::regnamespace
    AND has_function_privilege('paige_cloud_website_publish_runtime',p.oid,'EXECUTE');
  SELECT array_agg(p.proname::text ORDER BY p.proname) INTO admit_accounts FROM pg_proc p
  WHERE p.pronamespace='cloud_accounts'::regnamespace
    AND has_function_privilege('paige_cloud_website_admit_runtime',p.oid,'EXECUTE');

  IF admit_private IS DISTINCT FROM ARRAY['read_github_production_website_event_work_v1',
      'register_github_production_website_event_work_v1']
    OR publish_private IS DISTINCT FROM ARRAY['access_github_production_website_publisher_staged_receipt_v1',
      'read_github_production_website_publisher_job_v1','run_github_production_website_publisher_v1']
    OR admit_accounts IS DISTINCT FROM ARRAY['can_access_github_production_delivery_v1',
      'finalize_github_production_website_event_v1','find_github_production_delivery_run_v1',
      'read_github_production_delivery_binding_v1','read_github_production_website_event_agent_run_v1',
      'read_github_production_website_event_project_v1','read_github_production_website_event_run_v1']
    OR NOT EXISTS (SELECT FROM pg_roles r WHERE r.rolname='paige_cloud_website_admit_runtime'
      AND NOT (r.rolcanlogin OR r.rolinherit OR r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls OR r.rolreplication))
    OR NOT EXISTS (SELECT FROM pg_roles r WHERE r.rolname='paige_cloud_website_publish_runtime'
      AND NOT (r.rolcanlogin OR r.rolinherit OR r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls OR r.rolreplication))
    OR (SELECT count(*) FROM pg_auth_members WHERE 'paige_cloud_website_admit_runtime'::regrole IN (roleid,member))<>1
    OR (SELECT count(*) FROM pg_auth_members WHERE 'paige_cloud_website_publish_runtime'::regrole IN (roleid,member))<>1
    OR NOT EXISTS (SELECT FROM pg_auth_members m WHERE m.roleid='paige_cloud_website_admit_runtime'::regrole
      AND m.member='cloud_migration_admin'::regrole AND m.grantor=to_regrole('rdsadmin')
      AND m.admin_option AND NOT (m.set_option OR m.inherit_option)
      AND NOT pg_has_role(m.member,m.roleid,'SET') AND NOT pg_has_role(m.member,m.roleid,'USAGE'))
    OR NOT EXISTS (SELECT FROM pg_auth_members m WHERE m.roleid='paige_cloud_website_publish_runtime'::regrole
      AND m.member='cloud_migration_admin'::regrole AND m.grantor=to_regrole('rdsadmin')
      AND m.admin_option AND NOT (m.set_option OR m.inherit_option)
      AND NOT pg_has_role(m.member,m.roleid,'SET') AND NOT pg_has_role(m.member,m.roleid,'USAGE'))
  THEN RAISE EXCEPTION 'Production website runtime roster or grant set changed'; END IF;

  BEGIN
    EXECUTE format('ALTER ROLE %I LOGIN PASSWORD %L','paige_cloud_website_admit_runtime',admit_verifier);
    EXECUTE format('ALTER ROLE %I LOGIN PASSWORD %L','paige_cloud_website_publish_runtime',publish_verifier);
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Production website runtime binding could not be confirmed';
  END;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='paige_cloud_website_admit_runtime' AND rolcanlogin)
    OR NOT EXISTS (SELECT FROM pg_roles WHERE rolname='paige_cloud_website_publish_runtime' AND rolcanlogin)
    OR pg_has_role(current_user,'paige_cloud_website_admit_runtime','SET')
    OR pg_has_role(current_user,'paige_cloud_website_publish_runtime','SET')
    OR pg_has_role(current_user,'paige_cloud_website_admit_runtime','USAGE')
    OR pg_has_role(current_user,'paige_cloud_website_publish_runtime','USAGE')
  THEN RAISE EXCEPTION 'Production website runtime roles did not remain confined'; END IF;
END
$bind$;
