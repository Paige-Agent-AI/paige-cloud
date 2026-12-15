-- Disposable only. Apply Accounts 001/002, the original Backend registration
-- and confined observation readers, and both Accounts status candidates.
-- The authority function and role grants below belong only to this fixture.
BEGIN;

CREATE ROLE ant191_fixture_guard_owner NOLOGIN;
CREATE ROLE ant191_fixture_read_caller NOLOGIN;

INSERT INTO cloud_accounts.accounts (id, identity_issuer, identity_subject, email)
VALUES ('32ff3103-924d-4c59-a8e4-274fbde9f3d7', 'guard-fixture', 'ordinary-customer', 'fixture@example.invalid');
INSERT INTO cloud_accounts.organizations (id, created_by, name)
VALUES ('11887fde-b3e1-4914-900a-272d63584a1e', '32ff3103-924d-4c59-a8e4-274fbde9f3d7', 'Fixture');
INSERT INTO cloud_accounts.registry_projects VALUES ('11887fde-b3e1-4914-900a-272d63584a1e', 'project', 'Fixture');
INSERT INTO cloud_accounts.registry_applications (organization_id, project_id, id, name, kind)
VALUES ('11887fde-b3e1-4914-900a-272d63584a1e', 'project', 'application', 'Fixture', 'application');
INSERT INTO cloud_accounts.registry_environments VALUES ('11887fde-b3e1-4914-900a-272d63584a1e', 'project', 'development');
INSERT INTO cloud_accounts.registry_targets VALUES ('11887fde-b3e1-4914-900a-272d63584a1e', 'project', 'application', 'development');

DO $$
DECLARE
  fixture_org CONSTANT uuid := '11887fde-b3e1-4914-900a-272d63584a1e';
  registration jsonb;
BEGIN
  IF cloud_accounts.record_customer_database_v1(fixture_org, 'project', 'application', 'development', 'registered-db',
    '46e6cb5e-17d9-4af5-99b7-93a047050d55', 'fixture:registered-db', repeat('a',64)) IS DISTINCT FROM 'registered' THEN
    RAISE EXCEPTION 'Original registration fixture was not recorded';
  END IF;
  registration := cloud_accounts.read_customer_database_registration_v1(fixture_org, 'project', 'application', 'development', 'registered-db');
  IF cloud_accounts.record_registered_database_status_observation_v1(registration, '7a529a6d-834d-4f9e-b978-fb5ac0325479',
    date_trunc('milliseconds', clock_timestamp() - interval '1 minute'), 'observed', 'available', repeat('b',64))
    IS DISTINCT FROM 'recorded' THEN RAISE EXCEPTION 'Original observation fixture was not recorded'; END IF;
END $$;

GRANT USAGE ON SCHEMA cloud_accounts TO ant191_fixture_guard_owner, ant191_fixture_read_caller;
GRANT EXECUTE ON FUNCTION cloud_accounts.read_registered_database_status_decision_v1(uuid,uuid,uuid,text,text,text,text),
  cloud_accounts.read_customer_database_registration_v1(uuid,text,text,text,text),
  cloud_accounts.read_registered_database_status_observation_v1(jsonb) TO ant191_fixture_guard_owner;
GRANT EXECUTE ON FUNCTION cloud_accounts.read_guarded_registered_database_status_v1(uuid,uuid,uuid,text,text,text,text)
  TO ant191_fixture_read_caller;

DO $$ BEGIN
  IF has_function_privilege('paige_cloud_account_runtime',
    'cloud_accounts.read_guarded_registered_database_status_v1(uuid,uuid,uuid,text,text,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'The existing Accounts runtime should have no default entry access';
  END IF;
  -- A null session would return session-denied if the raw function were reached.
  IF cloud_accounts.read_guarded_registered_database_status_v1(NULL,NULL,NULL,NULL,NULL,NULL,NULL)
    IS DISTINCT FROM '{"state":"authority-unavailable"}'::jsonb THEN
    RAISE EXCEPTION 'Unqualified installer identity must not execute the raw decision';
  END IF;
END $$;

GRANT CREATE ON SCHEMA cloud_accounts TO ant191_fixture_guard_owner;
ALTER FUNCTION cloud_accounts.read_guarded_registered_database_status_v1(uuid,uuid,uuid,text,text,text,text)
  OWNER TO ant191_fixture_guard_owner;
REVOKE CREATE ON SCHEMA cloud_accounts FROM ant191_fixture_guard_owner;

SET ROLE ant191_fixture_read_caller;
DO $$ BEGIN
  IF cloud_accounts.read_guarded_registered_database_status_v1('e5f45c66-f3f1-4446-ab7e-2c2972b8463c',
    '32ff3103-924d-4c59-a8e4-274fbde9f3d7', '11887fde-b3e1-4914-900a-272d63584a1e',
    'project','application','development','registered-db') IS DISTINCT FROM '{"state":"authority-unavailable"}'::jsonb THEN
    RAISE EXCEPTION 'The guarded entry must withhold details while current authority is missing';
  END IF;
END $$;
RESET ROLE;

CREATE FUNCTION cloud_accounts.lock_registered_database_status_authority_v1(session_ref uuid, actor uuid, request jsonb)
RETURNS jsonb LANGUAGE sql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE
    WHEN current_setting('ant191.guard_authority', true) = 'ended'
      OR session_ref <> 'e5f45c66-f3f1-4446-ab7e-2c2972b8463c'::uuid
      OR actor <> '32ff3103-924d-4c59-a8e4-274fbde9f3d7'::uuid THEN '{"state":"session-denied"}'::jsonb
    WHEN current_setting('ant191.guard_authority', true) = 'withdrawn'
      OR request#>>'{scope,organization}' <> '11887fde-b3e1-4914-900a-272d63584a1e' THEN '{"state":"denied"}'::jsonb
    ELSE jsonb_build_object('state', 'authorized', 'request', request,
      'cutoffAt', clock_timestamp() + interval '1 minute')
  END
$$;
REVOKE ALL ON FUNCTION cloud_accounts.lock_registered_database_status_authority_v1(uuid,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cloud_accounts.lock_registered_database_status_authority_v1(uuid,uuid,jsonb)
  TO ant191_fixture_guard_owner;

SET ROLE ant191_fixture_read_caller;
DO $$
DECLARE
  actor CONSTANT uuid := '32ff3103-924d-4c59-a8e4-274fbde9f3d7';
  fixture_org CONSTANT uuid := '11887fde-b3e1-4914-900a-272d63584a1e';
  valid_session CONSTANT uuid := 'e5f45c66-f3f1-4446-ab7e-2c2972b8463c';
  account_role text;
  raw_routine text;
  protected_table text;
  decision jsonb;
BEGIN
  FOREACH account_role IN ARRAY ARRAY[current_user::text, 'ant191_fixture_guard_owner'] LOOP
    FOREACH protected_table IN ARRAY ARRAY['cloud_accounts.customer_database_registrations',
      'cloud_accounts.customer_database_status_observations'] LOOP
      IF has_table_privilege(account_role, protected_table, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
        OR has_any_column_privilege(account_role, protected_table, 'SELECT,INSERT,UPDATE,REFERENCES') THEN
        RAISE EXCEPTION 'The guarded role chain should not require table or column access';
      END IF;
    END LOOP;
    IF has_function_privilege(account_role,
      'cloud_accounts.record_registered_database_status_observation_v1(jsonb,uuid,timestamptz,text,text,text)', 'EXECUTE')
      OR has_function_privilege(account_role,
      'cloud_accounts.record_customer_database_v1(uuid,text,text,text,text,uuid,text,text)', 'EXECUTE') THEN
      RAISE EXCEPTION 'The guarded role chain should not be able to write a registration or observation';
    END IF;
  END LOOP;
  FOREACH raw_routine IN ARRAY ARRAY[
    'cloud_accounts.read_registered_database_status_decision_v1(uuid,uuid,uuid,text,text,text,text)',
    'cloud_accounts.lock_registered_database_status_authority_v1(uuid,uuid,jsonb)',
    'cloud_accounts.read_customer_database_registration_v1(uuid,text,text,text,text)',
    'cloud_accounts.read_registered_database_status_observation_v1(jsonb)'
  ] LOOP
    IF has_function_privilege(current_user, raw_routine, 'EXECUTE') THEN
      RAISE EXCEPTION 'The caller should only have the guarded entry';
    END IF;
  END LOOP;

  decision := cloud_accounts.read_guarded_registered_database_status_v1(valid_session, actor, fixture_org,
    'project','application','development','registered-db');
  IF decision->>'state' IS DISTINCT FROM 'authorized' OR decision#>>'{observation,status}' IS DISTINCT FROM 'available'
    OR decision#>>'{observation,evidenceDigest}' IS DISTINCT FROM repeat('b',64) THEN
    RAISE EXCEPTION 'The confined caller could not receive the authorized observation';
  END IF;
  IF cloud_accounts.read_guarded_registered_database_status_v1(valid_session, actor, '477068cf-97eb-496c-ac85-37dacff747ae',
    'project','application','development','registered-db') IS DISTINCT FROM '{"state":"denied"}'::jsonb THEN
    RAISE EXCEPTION 'A foreign organization should be denied without evidence';
  END IF;
  PERFORM set_config('ant191.guard_authority', 'withdrawn', true);
  IF cloud_accounts.read_guarded_registered_database_status_v1(valid_session, actor, fixture_org,
    'project','application','development','registered-db') IS DISTINCT FROM '{"state":"denied"}'::jsonb THEN
    RAISE EXCEPTION 'A withdrawn grant should be denied without evidence';
  END IF;
  PERFORM set_config('ant191.guard_authority', 'ended', true);
  IF cloud_accounts.read_guarded_registered_database_status_v1(valid_session, actor, fixture_org,
    'project','application','development','registered-db') IS DISTINCT FROM '{"state":"session-denied"}'::jsonb THEN
    RAISE EXCEPTION 'An ended session should be denied without evidence';
  END IF;
END $$;
RESET ROLE;

ROLLBACK;

SELECT 'ANT191_DB_STATUS_GUARD_QUALIFICATION_PASS' AS result;
