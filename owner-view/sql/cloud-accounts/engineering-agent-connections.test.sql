BEGIN;

SELECT set_config('paige.connection.owner', cloud_accounts.record_verified_identity(
  'engineering-agent-connection-test', 'owner', 'connection-owner@example.test')::text, true);
SELECT set_config('paige.connection.foreign', cloud_accounts.record_verified_identity(
  'engineering-agent-connection-test', 'foreign', 'connection-foreign@example.test')::text, true);
SELECT set_config('paige.connection.org', cloud_accounts.onboard_organization(
  current_setting('paige.connection.owner')::uuid, 'Connection test')->>'id', true);
SELECT cloud_accounts.registry_create_project(current_setting('paige.connection.owner')::uuid,
  current_setting('paige.connection.org')::uuid, 'workspace', 'Workspace');
SELECT cloud_accounts.registry_register_application(current_setting('paige.connection.owner')::uuid,
  current_setting('paige.connection.org')::uuid, 'workspace', 'app', 'Application', 'application', NULL, 'development');

SET LOCAL ROLE paige_cloud_account_runtime;
DO $$
DECLARE
  actor uuid := current_setting('paige.connection.owner')::uuid;
  foreign_actor uuid := current_setting('paige.connection.foreign')::uuid;
  org uuid := current_setting('paige.connection.org')::uuid;
  connection uuid := '90000000-0000-4000-8000-000000000001';
  client_key text := repeat('A', 43);
BEGIN
  IF has_table_privilege(current_user, 'cloud_accounts.engineering_agent_admissions', 'INSERT, UPDATE, DELETE')
    OR has_table_privilege(current_user, 'cloud_accounts.engineering_agent_doctrine', 'INSERT, UPDATE, DELETE')
    OR has_table_privilege(current_user, 'cloud_accounts.engineering_agent_assertions', 'INSERT, UPDATE, DELETE')
    OR has_table_privilege(current_user, 'cloud_accounts.engineering_agent_connections', 'INSERT, UPDATE, DELETE') THEN
    RAISE EXCEPTION 'Accounts runtime can rewrite the connection or admission projection directly';
  END IF;
  IF has_function_privilege(current_user, 'cloud_accounts.project_engineering_agent_doctrine(bigint, text)', 'EXECUTE')
    OR has_function_privilege(current_user, 'cloud_accounts.project_engineering_agent_admission(uuid, bigint, bigint, text, uuid, timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Accounts runtime can publish its own admission evidence';
  END IF;
  IF cloud_accounts.accept_engineering_agent_connection(foreign_actor, org, 'workspace', 'app', 'development', connection, client_key)
    OR NOT cloud_accounts.accept_engineering_agent_connection(actor, org, 'workspace', 'app', 'development', connection, client_key)
    OR NOT cloud_accounts.accept_engineering_agent_connection(actor, org, 'workspace', 'app', 'development', connection, client_key)
    OR cloud_accounts.accept_engineering_agent_connection(actor, org, 'workspace', 'app', 'development', connection, repeat('B', 43))
    OR cloud_accounts.read_engineering_agent_connection_key(org, 'workspace', 'app', 'foreign', connection) IS NOT NULL THEN
    RAISE EXCEPTION 'Owner acceptance was not exact, immutable, and idempotent';
  END IF;
  IF cloud_accounts.renew_engineering_agent(org, 'workspace', 'app', 'development', connection, client_key,
    gen_random_uuid(), clock_timestamp() + interval '30 seconds', gen_random_uuid(), repeat('a', 64)) IS NOT NULL THEN
    RAISE EXCEPTION 'Owner acceptance without independent admission produced a credential';
  END IF;
END
$$;

RESET ROLE;
-- Synthetic evidence from the restricted Trust/Evals side of the interface.
SELECT cloud_accounts.project_engineering_agent_doctrine(1, repeat('1', 64));
SELECT cloud_accounts.project_engineering_agent_admission(
  '90000000-0000-4000-8000-000000000001', 1, 1, repeat('1', 64), '90000000-0000-4000-8000-000000000101',
  clock_timestamp() + interval '10 minutes');

SET LOCAL ROLE paige_cloud_account_runtime;
DO $$
DECLARE
  org uuid := current_setting('paige.connection.org')::uuid;
  connection uuid := '90000000-0000-4000-8000-000000000001';
  client_key text := repeat('A', 43);
  assertion uuid := gen_random_uuid();
  grant_id uuid := '90000000-0000-4000-8000-000000000002';
  expiry timestamptz := clock_timestamp() + interval '30 seconds';
  issued jsonb;
BEGIN
  issued := cloud_accounts.renew_engineering_agent(org, 'workspace', 'app', 'development', connection, client_key,
    assertion, expiry, grant_id, repeat('a', 64));
  IF issued->>'id' IS DISTINCT FROM grant_id::text
    OR (issued->>'expiresAt')::timestamptz - (issued->>'issuedAt')::timestamptz IS DISTINCT FROM interval '5 minutes'
    OR cloud_accounts.read_engineering_agent_authority(org, 'workspace', 'app', 'development', grant_id, repeat('a', 64)) IS NULL THEN
    RAISE EXCEPTION 'An admitted connection did not receive usable bounded authority';
  END IF;
  IF cloud_accounts.renew_engineering_agent(org, 'workspace', 'app', 'development', connection, client_key,
    assertion, expiry, gen_random_uuid(), repeat('b', 64)) IS NOT NULL
    OR cloud_accounts.renew_engineering_agent(org, 'workspace', 'app', 'development', connection, repeat('B', 43),
      gen_random_uuid(), expiry, gen_random_uuid(), repeat('b', 64)) IS NOT NULL
    OR cloud_accounts.renew_engineering_agent(org, 'workspace', 'app', 'foreign', connection, client_key,
      gen_random_uuid(), expiry, gen_random_uuid(), repeat('b', 64)) IS NOT NULL
    OR cloud_accounts.renew_engineering_agent(org, 'workspace', 'app', 'development', connection, client_key,
      gen_random_uuid(), clock_timestamp(), gen_random_uuid(), repeat('b', 64)) IS NOT NULL THEN
    RAISE EXCEPTION 'Replay, wrong key, foreign scope, or expired proof was accepted';
  END IF;
END
$$;

RESET ROLE;
SELECT cloud_accounts.project_engineering_agent_doctrine(2, repeat('2', 64));
SET LOCAL ROLE paige_cloud_account_runtime;
DO $$
DECLARE org uuid := current_setting('paige.connection.org')::uuid;
BEGIN
  IF cloud_accounts.read_engineering_agent_authority(org, 'workspace', 'app', 'development',
    '90000000-0000-4000-8000-000000000002', repeat('a', 64)) IS NOT NULL
    OR cloud_accounts.renew_engineering_agent(org, 'workspace', 'app', 'development',
      '90000000-0000-4000-8000-000000000001', repeat('A', 43), gen_random_uuid(),
      clock_timestamp() + interval '30 seconds', gen_random_uuid(), repeat('b', 64)) IS NOT NULL THEN
    RAISE EXCEPTION 'Stale doctrine left credential use or renewal available';
  END IF;
END
$$;

RESET ROLE;
DO $$
DECLARE
  connection uuid := '90000000-0000-4000-8000-000000000001';
  evidence uuid := '90000000-0000-4000-8000-000000000101';
BEGIN
  IF cloud_accounts.project_engineering_agent_doctrine(1, repeat('1', 64))
    OR cloud_accounts.project_engineering_agent_doctrine(2, repeat('1', 64)) THEN
    RAISE EXCEPTION 'A stale or conflicting doctrine update was accepted';
  END IF;
  IF NOT cloud_accounts.project_engineering_agent_doctrine(3, repeat('1', 64)) THEN
    RAISE EXCEPTION 'The current policy publisher could not revisit earlier bytes at a new version';
  END IF;
  IF cloud_accounts.project_engineering_agent_admission(connection, 2, 3, repeat('1', 64), evidence,
    clock_timestamp() + interval '10 minutes') THEN
    RAISE EXCEPTION 'Previously consumed evaluation evidence was reused';
  END IF;
END
$$;
SET LOCAL ROLE paige_cloud_account_runtime;
DO $$
DECLARE org uuid := current_setting('paige.connection.org')::uuid;
BEGIN
  IF cloud_accounts.read_engineering_agent_authority(org, 'workspace', 'app', 'development',
    '90000000-0000-4000-8000-000000000002', repeat('a', 64)) IS NOT NULL THEN
    RAISE EXCEPTION 'Returning to an earlier doctrine digest restored an older credential';
  END IF;
END
$$;
RESET ROLE;
DO $$
DECLARE
  connection uuid := '90000000-0000-4000-8000-000000000001';
  negative_evidence uuid := gen_random_uuid();
BEGIN
  IF NOT cloud_accounts.project_engineering_agent_admission(connection, 3, 2, repeat('2', 64), negative_evidence, NULL)
    OR cloud_accounts.project_engineering_agent_admission(connection, 3, 3, repeat('1', 64), negative_evidence,
      clock_timestamp() + interval '10 minutes')
    OR cloud_accounts.project_engineering_agent_admission(connection, 2, 3, repeat('1', 64), gen_random_uuid(),
      clock_timestamp() + interval '10 minutes') THEN
    RAISE EXCEPTION 'A revoked decision or stale positive evidence could reopen admission';
  END IF;
END
$$;
SELECT cloud_accounts.project_engineering_agent_admission(
  '90000000-0000-4000-8000-000000000001', 4, 3, repeat('1', 64), gen_random_uuid(),
  clock_timestamp() + interval '10 minutes');

SET LOCAL ROLE paige_cloud_account_runtime;
DO $$
DECLARE
  org uuid := current_setting('paige.connection.org')::uuid;
  connection uuid := '90000000-0000-4000-8000-000000000001';
BEGIN
  FOR issuance IN 1..6 LOOP
    IF cloud_accounts.renew_engineering_agent(org, 'workspace', 'app', 'development', connection, repeat('A', 43),
      gen_random_uuid(), clock_timestamp() + interval '30 seconds', gen_random_uuid(), repeat('d', 64)) IS NULL THEN
      RAISE EXCEPTION 'Renewal was denied before reaching the server limit';
    END IF;
  END LOOP;
END
$$;

RESET ROLE;
-- Expire only the proof rows. Recently minted credentials are still inside
-- the server-time quota window regardless of the proofs' shorter lifetimes.
UPDATE cloud_accounts.engineering_agent_assertions SET expires_at = clock_timestamp() - interval '1 second';
SET LOCAL ROLE paige_cloud_account_runtime;
DO $$
DECLARE
  actor uuid := current_setting('paige.connection.owner')::uuid;
  foreign_actor uuid := current_setting('paige.connection.foreign')::uuid;
  org uuid := current_setting('paige.connection.org')::uuid;
  connection uuid := '90000000-0000-4000-8000-000000000001';
  grant_id uuid := gen_random_uuid();
BEGIN
  IF cloud_accounts.read_engineering_agent_authority(org, 'workspace', 'app', 'development',
    '90000000-0000-4000-8000-000000000002', repeat('a', 64)) IS NOT NULL THEN
    RAISE EXCEPTION 'New admission evidence re-enabled a credential from prior doctrine';
  END IF;
  IF cloud_accounts.renew_engineering_agent(org, 'workspace', 'app', 'development', connection, repeat('A', 43),
    gen_random_uuid(), clock_timestamp() + interval '30 seconds', grant_id, repeat('b', 64))->>'id' IS DISTINCT FROM grant_id::text
    OR cloud_accounts.list_engineering_agents(actor, org, 'workspace', 'app', 'development') <> '[]'::jsonb
    OR cloud_accounts.renew_engineering_agent(org, 'workspace', 'app', 'development', connection, repeat('A', 43),
      gen_random_uuid(), clock_timestamp() + interval '30 seconds', gen_random_uuid(), repeat('d', 64)) IS NOT NULL
    OR cloud_accounts.revoke_engineering_agent_connection(foreign_actor, org, 'workspace', 'app', 'development', connection)
    OR NOT cloud_accounts.revoke_engineering_agent_connection(actor, org, 'workspace', 'app', 'development', connection)
    OR cloud_accounts.read_engineering_agent_authority(org, 'workspace', 'app', 'development', grant_id, repeat('b', 64)) IS NOT NULL
    OR cloud_accounts.renew_engineering_agent(org, 'workspace', 'app', 'development', connection, repeat('A', 43),
      gen_random_uuid(), clock_timestamp() + interval '30 seconds', gen_random_uuid(), repeat('c', 64)) IS NOT NULL THEN
    RAISE EXCEPTION 'Renewal, preview isolation, or immediate revocation failed';
  END IF;
END
$$;

ROLLBACK;
