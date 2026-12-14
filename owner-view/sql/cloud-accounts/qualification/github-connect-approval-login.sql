-- Dormant approval receiver credential boundary. Assign no password here.
-- The migration operator creates and checks the role. Each existing schema
-- owner executes only its corresponding grant fragment.

DO $create_dormant_login$
BEGIN
  IF current_database()<>'paige_cloud' OR pg_is_in_recovery()
    OR current_user<>'cloud_migration_admin' OR session_user<>current_user
    OR to_regrole('paige_cloud_github_connect_approval_runtime') IS NOT NULL
  THEN RAISE EXCEPTION 'Expected absent approval runtime on the Accounts primary'; END IF;
  CREATE ROLE paige_cloud_github_connect_approval_runtime LOGIN NOINHERIT NOSUPERUSER
    NOCREATEROLE NOCREATEDB NOBYPASSRLS NOREPLICATION PASSWORD NULL;
  IF NOT EXISTS (SELECT FROM pg_auth_members
    WHERE roleid='paige_cloud_github_connect_approval_runtime'::regrole
       OR member='paige_cloud_github_connect_approval_runtime'::regrole)
  THEN
    GRANT paige_cloud_github_connect_approval_runtime TO cloud_migration_admin
      WITH ADMIN TRUE, INHERIT FALSE, SET FALSE;
  END IF;
END
$create_dormant_login$;

DO $accounts_grants$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR session_user<>'cloud_migration_admin'
  THEN RAISE EXCEPTION 'Exact Accounts owner required'; END IF;
  GRANT USAGE ON SCHEMA cloud_accounts TO paige_cloud_github_connect_approval_runtime;
  GRANT EXECUTE ON FUNCTION cloud_accounts.read_github_connect_review_snapshot_v1(uuid,uuid,text,text,text,text)
    TO paige_cloud_github_connect_approval_runtime;
END
$accounts_grants$;

DO $trust_grants$
BEGIN
  IF current_user<>'paige_cloud_trust_owner' OR session_user<>'cloud_migration_admin'
  THEN RAISE EXCEPTION 'Exact Trust owner required'; END IF;
  GRANT USAGE ON SCHEMA paige_trust TO paige_cloud_github_connect_approval_runtime;
  GRANT EXECUTE ON FUNCTION paige_trust.publish_current_cloud_github_connect_decision_v1(uuid,text,jsonb,timestamptz)
    TO paige_cloud_github_connect_approval_runtime;
END
$trust_grants$;

DO $approval_login_readback$
DECLARE
  login_role oid := to_regrole('paige_cloud_github_connect_approval_runtime');
  operator oid := to_regrole('cloud_migration_admin');
  reader oid := (SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='cloud_accounts' AND p.proname='read_github_connect_review_snapshot_v1'
      AND oidvectortypes(p.proargtypes)='uuid, uuid, text, text, text, text');
  publisher oid := (SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='paige_trust' AND p.proname='publish_current_cloud_github_connect_decision_v1'
      AND oidvectortypes(p.proargtypes)='uuid, text, jsonb, timestamp with time zone');
  routines text[];
BEGIN
  IF login_role IS NULL OR NOT EXISTS(SELECT FROM pg_roles WHERE oid=login_role AND rolcanlogin
      AND NOT(rolinherit OR rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls))
    OR (SELECT count(*) FROM pg_auth_members WHERE roleid=login_role OR member=login_role)<>1
    OR NOT EXISTS(SELECT FROM pg_auth_members WHERE roleid=login_role AND member=operator AND grantor=10
                 AND admin_option AND NOT(set_option OR inherit_option))
    OR NOT has_database_privilege(login_role,current_database(),'CONNECT')
    OR has_database_privilege(login_role,current_database(),'CREATE')
    OR EXISTS(SELECT FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname<>'information_schema'
        AND has_schema_privilege(login_role,oid,'CREATE'))
    OR (SELECT count(*) FROM pg_namespace WHERE nspname IN ('cloud_accounts','paige_trust')
      AND has_schema_privilege(login_role,oid,'USAGE')
      AND NOT has_schema_privilege(login_role,oid,'USAGE WITH GRANT OPTION,CREATE'))<>2
    OR EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema'
        AND CASE WHEN c.relkind IN ('r','p','v','m','f') THEN
          has_table_privilege(login_role,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
          OR has_any_column_privilege(login_role,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
        ELSE false END)
    OR EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema'
        AND CASE WHEN c.relkind='S' THEN has_sequence_privilege(login_role,c.oid,'SELECT,UPDATE,USAGE')
        ELSE false END)
    OR reader IS NULL OR publisher IS NULL
    OR EXISTS(SELECT FROM pg_roles caller
      JOIN pg_roles reachable ON reachable.oid=caller.oid OR pg_has_role(caller.oid,reachable.oid,'SET')
      JOIN pg_proc p ON p.oid IN (reader,publisher)
      WHERE caller.rolcanlogin AND NOT caller.rolsuper AND caller.oid NOT IN (operator,login_role)
        AND has_schema_privilege(reachable.oid,p.pronamespace,'USAGE')
        AND has_function_privilege(reachable.oid,p.oid,'EXECUTE'))
  THEN RAISE EXCEPTION 'Approval runtime role confinement differs'; END IF;

  SELECT array_agg(format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
         ORDER BY n.nspname,p.proname,p.oid) INTO routines
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema'
    AND has_schema_privilege(login_role,n.oid,'USAGE') AND has_function_privilege(login_role,p.oid,'EXECUTE');
  IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema'
          AND has_function_privilege(login_role,p.oid,'EXECUTE WITH GRANT OPTION'))
    OR routines IS DISTINCT FROM ARRAY[
      'cloud_accounts.read_github_connect_review_snapshot_v1(uuid, uuid, text, text, text, text)',
      'paige_trust.publish_current_cloud_github_connect_decision_v1(uuid, text, jsonb, timestamp with time zone)'
  ] THEN RAISE EXCEPTION 'Approval runtime executable roster differs'; END IF;
END
$approval_login_readback$;
