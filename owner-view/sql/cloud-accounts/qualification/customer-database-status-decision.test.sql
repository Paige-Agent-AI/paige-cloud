-- Disposable PostgreSQL only. Apply original Accounts 001/002, Backend
-- registration e4b02b7 and the companion candidate before these checks.
-- The synthetic hooks below are never installed by the candidate.
CREATE FUNCTION pg_temp.status_decision(database_id text DEFAULT 'registered-db') RETURNS jsonb
LANGUAGE sql VOLATILE AS $$
  SELECT cloud_accounts.read_registered_database_status_decision_v1(
    'e5f45c66-f3f1-4446-ab7e-2c2972b8463c', '32ff3103-924d-4c59-a8e4-274fbde9f3d7',
    '11887fde-b3e1-4914-900a-272d63584a1e', 'project', 'application', 'development', database_id)
$$;

DO $$ BEGIN
  IF pg_temp.status_decision() IS DISTINCT FROM '{"state":"authority-unavailable"}'::jsonb THEN
    RAISE EXCEPTION 'A missing authority must withhold the registration';
  END IF;
  IF has_function_privilege('paige_cloud_account_runtime',
       'cloud_accounts.read_registered_database_status_decision_v1(uuid,uuid,uuid,text,text,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'The incumbent general runtime must not receive private access';
  END IF;
END $$;

CREATE FUNCTION cloud_accounts.lock_registered_database_status_authority_v1(uuid, uuid, request jsonb)
RETURNS jsonb LANGUAGE sql VOLATILE AS $$
  SELECT CASE current_setting('ant191.authority', true)
    WHEN 'session-denied' THEN '{"state":"session-denied"}'::jsonb
    WHEN 'denied' THEN '{"state":"denied"}'::jsonb
    WHEN 'expired' THEN jsonb_build_object('state', 'authorized', 'request', request, 'cutoffAt', '2026-01-01T00:00:00Z')
    WHEN 'foreign' THEN jsonb_build_object('state', 'authorized', 'request', request - 'scope',
      'cutoffAt', clock_timestamp() + interval '2 minutes')
    ELSE jsonb_build_object('state', 'authorized', 'request', request, 'cutoffAt', clock_timestamp() + interval '2 minutes')
  END
$$;
REVOKE ALL ON FUNCTION cloud_accounts.lock_registered_database_status_authority_v1(uuid,uuid,jsonb) FROM PUBLIC;

INSERT INTO cloud_accounts.accounts (id, identity_issuer, identity_subject, email)
VALUES ('32ff3103-924d-4c59-a8e4-274fbde9f3d7', 'fixture', 'ordinary-customer', 'fixture@example.invalid');
INSERT INTO cloud_accounts.organizations (id, created_by, name)
VALUES ('11887fde-b3e1-4914-900a-272d63584a1e', '32ff3103-924d-4c59-a8e4-274fbde9f3d7', 'Fixture');
INSERT INTO cloud_accounts.registry_projects VALUES ('11887fde-b3e1-4914-900a-272d63584a1e', 'project', 'Fixture');
INSERT INTO cloud_accounts.registry_applications (organization_id, project_id, id, name, kind)
VALUES ('11887fde-b3e1-4914-900a-272d63584a1e', 'project', 'application', 'Fixture', 'application');
INSERT INTO cloud_accounts.registry_environments VALUES
  ('11887fde-b3e1-4914-900a-272d63584a1e', 'project', 'development');
INSERT INTO cloud_accounts.registry_targets VALUES
  ('11887fde-b3e1-4914-900a-272d63584a1e', 'project', 'application', 'development');

DO $$
DECLARE
  decision jsonb;
  disposition text;
BEGIN
  disposition := cloud_accounts.record_customer_database_v1('11887fde-b3e1-4914-900a-272d63584a1e',
    'project', 'application', 'development', 'registered-db', '46e6cb5e-17d9-4af5-99b7-93a047050d55',
    'fixture:original-db', repeat('a',64));
  IF disposition IS DISTINCT FROM 'registered' THEN RAISE EXCEPTION 'Original registration fixture failed'; END IF;
  decision := pg_temp.status_decision('missing-db');
  IF (decision @> '{"state":"authorized","registration":null,"observation":null}'::jsonb) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'An authorized missing registration must remain explicit';
  END IF;
  IF pg_temp.status_decision() IS DISTINCT FROM '{"state":"authority-unavailable"}'::jsonb THEN
    RAISE EXCEPTION 'A missing observation port must not be treated as absence';
  END IF;
END $$;

CREATE FUNCTION cloud_accounts.read_registered_database_status_observation_v1(registration jsonb)
RETURNS jsonb LANGUAGE sql VOLATILE AS $$
  SELECT CASE current_setting('ant191.observation', true)
    WHEN 'absent' THEN '{"state":"absent"}'::jsonb
    WHEN 'unknown' THEN NULL
    ELSE jsonb_build_object('state', 'observed', 'observation', registration || jsonb_build_object(
      'provisioningSha256', CASE WHEN current_setting('ant191.observation', true) = 'foreign' THEN repeat('c',64)
                                ELSE registration->>'provisioningSha256' END,
      'status', 'available', 'observedAt', '2026-01-01T00:00:00.000Z', 'evidenceDigest', repeat('b',64)))
  END
$$;
REVOKE ALL ON FUNCTION cloud_accounts.read_registered_database_status_observation_v1(jsonb) FROM PUBLIC;

DO $$
DECLARE
  decision jsonb;
  state text;
BEGIN
  FOREACH state IN ARRAY ARRAY['session-denied','denied','expired','foreign'] LOOP
    PERFORM set_config('ant191.authority', state, true);
    decision := pg_temp.status_decision();
    IF decision IS DISTINCT FROM jsonb_build_object('state', CASE WHEN state IN ('expired','foreign')
      THEN 'authority-unavailable' ELSE state END) THEN RAISE EXCEPTION 'Unexpected disposition for %', state; END IF;
  END LOOP;
  PERFORM set_config('ant191.authority', 'current', true);
  FOREACH state IN ARRAY ARRAY['foreign','unknown'] LOOP
    PERFORM set_config('ant191.observation', state, true);
    IF pg_temp.status_decision() IS DISTINCT FROM '{"state":"authority-unavailable"}'::jsonb THEN
      RAISE EXCEPTION 'Observation state % must withhold all evidence', state;
    END IF;
  END LOOP;
  PERFORM set_config('ant191.observation', 'absent', true);
  decision := pg_temp.status_decision();
  IF decision->>'state' IS DISTINCT FROM 'authorized' OR decision->'observation' IS DISTINCT FROM 'null'::jsonb
     OR decision#>>'{registration,bindingVersion}' IS DISTINCT FROM '1' THEN
    RAISE EXCEPTION 'Authorized absence of an observation must preserve the exact registration';
  END IF;
  PERFORM set_config('ant191.observation', 'current', true);
  decision := pg_temp.status_decision();
  IF decision->>'state' IS DISTINCT FROM 'authorized' OR decision#>>'{observation,status}' IS DISTINCT FROM 'available'
     OR decision->'scope' IS DISTINCT FROM decision#>'{observation,scope}'
     OR decision#>>'{registration,provisioningSha256}' IS DISTINCT FROM decision#>>'{observation,provisioningSha256}'
     OR NOT (decision->>'cutoffAt' ~ '^[0-9T:.-]+Z$') THEN RAISE EXCEPTION 'Exact qualified observation must be returned'; END IF;
END $$;

SELECT 'ANT191_DB_STATUS_QUALIFICATION_PASS' AS result;
