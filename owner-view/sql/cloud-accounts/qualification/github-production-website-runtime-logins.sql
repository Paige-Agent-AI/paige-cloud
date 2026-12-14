-- Provision the three runtime identities with no passwords. The migration
-- operator and original Work owner execute their own fragments in one transaction.
DO $logins$
DECLARE
  login_name text;
BEGIN
  IF current_database()<>'paige_cloud' OR pg_is_in_recovery()
    OR current_user<>'cloud_migration_admin' OR session_user<>current_user
    OR current_setting('transaction_isolation')<>'read committed'
  THEN RAISE EXCEPTION 'Expected the original migration operator on the Accounts primary'; END IF;

  FOREACH login_name IN ARRAY ARRAY['paige_cloud_website_admit_runtime',
    'paige_cloud_website_publish_runtime','paige_cloud_website_observe_runtime'] LOOP
    IF to_regrole(login_name) IS NOT NULL THEN
      RAISE EXCEPTION 'Expected an absent website runtime login';
    END IF;
    EXECUTE format('CREATE ROLE %I NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOBYPASSRLS NOREPLICATION PASSWORD NULL',login_name);
    IF NOT EXISTS (SELECT FROM pg_auth_members WHERE to_regrole(login_name) IN (roleid,member)) THEN
      EXECUTE format('GRANT %I TO cloud_migration_admin WITH ADMIN TRUE, INHERIT FALSE, SET FALSE',login_name);
    END IF;
    IF NOT EXISTS (SELECT FROM pg_auth_members m WHERE m.roleid=to_regrole(login_name)
        AND m.member=current_user::regrole AND m.grantor=to_regrole('rdsadmin') AND m.admin_option
        AND NOT (m.set_option OR m.inherit_option) AND NOT pg_has_role(m.member,m.roleid,'SET')
        AND NOT pg_has_role(m.member,m.roleid,'USAGE'))
      OR (SELECT count(*) FROM pg_auth_members WHERE to_regrole(login_name) IN (roleid,member))<>1
    THEN RAISE EXCEPTION 'Website runtime operator membership has unexpected access'; END IF;
  END LOOP;
END
$logins$;

DO $grants$
BEGIN
  IF current_user<>'paige_native_work_owner' OR session_user<>'cloud_migration_admin' OR pg_is_in_recovery()
  THEN RAISE EXCEPTION 'Expected the original Work owner on the primary'; END IF;
  GRANT USAGE ON SCHEMA private TO paige_cloud_website_observe_runtime;
  GRANT EXECUTE ON FUNCTION private.read_github_production_website_observer_job_v1(uuid,text,text,uuid,uuid),
    private.read_github_production_website_observer_effect_v1(uuid,integer,uuid,text,text),
    private.record_github_production_website_observer_serving_v1(uuid,integer,uuid,text,text,jsonb)
    TO paige_cloud_website_observe_runtime;
END
$grants$;
