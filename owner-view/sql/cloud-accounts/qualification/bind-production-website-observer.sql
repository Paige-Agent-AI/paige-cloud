DO $bind$
DECLARE
  observer oid := to_regrole('paige_cloud_website_observe_runtime');
  verifier text := current_setting('paige.website.observer.verifier',true);
BEGIN
  PERFORM set_config('paige.website.observer.verifier','',true);
  IF current_database()<>'paige_cloud' OR pg_is_in_recovery()
    OR current_user<>'cloud_migration_admin' OR session_user<>current_user
    OR current_setting('transaction_isolation')<>'read committed'
    OR NOT EXISTS (SELECT FROM cloud_account_migrations.applied WHERE version='060'
      AND checksum='da438b7a71348627623b49126493f8a8062d51d9d81ea4d542bd47ad1a70dd43')
    OR NOT EXISTS (SELECT FROM pg_roles WHERE oid=observer AND
      NOT (rolcanlogin OR rolinherit OR rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication))
    OR (SELECT count(*) FROM pg_auth_members WHERE observer IN (roleid,member))<>1
    OR NOT EXISTS (SELECT FROM pg_auth_members m WHERE m.roleid=observer AND m.member=current_user::regrole
      AND m.grantor=to_regrole('rdsadmin') AND m.admin_option AND NOT (m.set_option OR m.inherit_option))
    OR pg_has_role(current_user,observer,'SET') OR pg_has_role(current_user,observer,'USAGE')
    OR NOT has_schema_privilege(observer,'private','USAGE')
    OR has_schema_privilege(observer,'private','CREATE')
    OR has_table_privilege(observer,'private.github_production_website_effects','SELECT,INSERT,UPDATE,DELETE')
    OR has_table_privilege(observer,'private.github_production_website_targets','SELECT,INSERT,UPDATE,DELETE')
    OR (SELECT array_agg(p.proname::text ORDER BY p.proname) FROM pg_proc p
      WHERE p.pronamespace='private'::regnamespace AND has_function_privilege(observer,p.oid,'EXECUTE')) IS DISTINCT FROM ARRAY[
        'read_github_production_website_observer_effect_v1', 'read_github_production_website_observer_job_v1',
        'record_github_production_website_observer_serving_v1']
    OR (verifier ~ '^SCRAM-SHA-256\$4096:[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$') IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Production website observer binding preimage unavailable'; END IF;

  BEGIN
    EXECUTE format('ALTER ROLE %I LOGIN PASSWORD %L','paige_cloud_website_observe_runtime',verifier);
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Production website observer binding could not be confirmed';
  END;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE oid=observer AND rolcanlogin)
    OR pg_has_role(current_user,observer,'SET') OR pg_has_role(current_user,observer,'USAGE')
  THEN RAISE EXCEPTION 'Production website observer role did not remain confined'; END IF;
END
$bind$;
