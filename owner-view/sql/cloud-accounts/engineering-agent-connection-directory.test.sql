BEGIN;

SELECT set_config('paige.directory.owner', cloud_accounts.record_verified_identity(
  'engineering-agent-directory-test', 'owner', 'directory-owner@example.test')::text, true);
SELECT set_config('paige.directory.foreign', cloud_accounts.record_verified_identity(
  'engineering-agent-directory-test', 'foreign', 'directory-foreign@example.test')::text, true);
SELECT set_config('paige.directory.org', cloud_accounts.onboard_organization(
  current_setting('paige.directory.owner')::uuid, 'Connection directory test')->>'id', true);
SELECT cloud_accounts.registry_create_project(current_setting('paige.directory.owner')::uuid,
  current_setting('paige.directory.org')::uuid, 'workspace', 'Workspace');
SELECT cloud_accounts.registry_register_application(current_setting('paige.directory.owner')::uuid,
  current_setting('paige.directory.org')::uuid, 'workspace', 'app', 'Application', 'application', NULL, 'development');

SET LOCAL ROLE paige_cloud_account_runtime;
DO $$
DECLARE
  owner_id uuid := current_setting('paige.directory.owner')::uuid;
  foreign_id uuid := current_setting('paige.directory.foreign')::uuid;
  org uuid := current_setting('paige.directory.org')::uuid;
  first_page jsonb;
  second_page jsonb;
  connection_id uuid;
BEGIN
  IF cloud_accounts.list_engineering_agent_connections(foreign_id, org, 'workspace', 'app', 'development', NULL) IS NOT NULL
    OR cloud_accounts.list_engineering_agent_connections(owner_id, org, 'workspace', 'app', 'foreign', NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'Directory disclosed foreign scope';
  END IF;
  first_page := cloud_accounts.list_engineering_agent_connections(owner_id, org, 'workspace', 'app', 'development', NULL);
  IF first_page IS DISTINCT FROM '{"connections":[],"nextCursor":null}'::jsonb THEN
    RAISE EXCEPTION 'Fresh scope should return an empty directory';
  END IF;
  FOR n IN 1..31 LOOP
    connection_id := ('a9000000-0000-4000-8000-' || lpad(to_hex(n), 12, '0'))::uuid;
    IF NOT cloud_accounts.accept_engineering_agent_connection(owner_id, org, 'workspace', 'app', 'development',
      connection_id, repeat('A', 43)) THEN RAISE EXCEPTION 'Fixture connection was not accepted'; END IF;
  END LOOP;
  first_page := cloud_accounts.list_engineering_agent_connections(owner_id, org, 'workspace', 'app', 'development', NULL);
  second_page := cloud_accounts.list_engineering_agent_connections(owner_id, org, 'workspace', 'app', 'development',
    (first_page->>'nextCursor')::uuid);
  IF jsonb_array_length(first_page->'connections') IS DISTINCT FROM 30
    OR jsonb_array_length(second_page->'connections') IS DISTINCT FROM 1
    OR (first_page->'connections'->0->>'state') IS DISTINCT FROM 'pending_admission'
    OR (second_page->'connections'->0->>'id') IS DISTINCT FROM connection_id::text
    OR second_page->>'nextCursor' IS NOT NULL
    OR first_page->'connections'->0 ? 'publicKey' THEN
    RAISE EXCEPTION 'Directory pagination or projection is incorrect';
  END IF;
END
$$;

RESET ROLE;
-- Only the separate proof publisher qualifies the first connection.
SELECT cloud_accounts.project_engineering_agent_doctrine(1, repeat('1', 64));
SELECT cloud_accounts.project_engineering_agent_admission(
  'a9000000-0000-4000-8000-000000000001', 1, 1, repeat('1', 64), gen_random_uuid(), clock_timestamp() + interval '2 minutes');

SET LOCAL ROLE paige_cloud_account_runtime;
DO $$
DECLARE
  owner_id uuid := current_setting('paige.directory.owner')::uuid;
  org uuid := current_setting('paige.directory.org')::uuid;
  connection_id uuid := 'a9000000-0000-4000-8000-000000000001';
  page jsonb;
  grant_id uuid := gen_random_uuid();
BEGIN
  page := cloud_accounts.list_engineering_agent_connections(owner_id, org, 'workspace', 'app', 'development', NULL);
  IF page->'connections'->0->>'state' IS DISTINCT FROM 'eligible' THEN
    RAISE EXCEPTION 'Qualified admission was not reflected';
  END IF;
  IF cloud_accounts.renew_engineering_agent(org, 'workspace', 'app', 'development', connection_id,
    repeat('A', 43), gen_random_uuid(), clock_timestamp() + interval '30 seconds', grant_id, repeat('d', 64)) IS NULL
    OR cloud_accounts.read_engineering_agent_authority(org, 'workspace', 'app', 'development', grant_id,
      repeat('d', 64))->'renewable' IS DISTINCT FROM 'true'::jsonb THEN
    RAISE EXCEPTION 'Renewable grant classification was not projected at the catalog authority boundary';
  END IF;
  IF NOT cloud_accounts.revoke_engineering_agent_connection(owner_id, org, 'workspace', 'app', 'development', connection_id) THEN
    RAISE EXCEPTION 'Revocation failed';
  END IF;
  page := cloud_accounts.list_engineering_agent_connections(owner_id, org, 'workspace', 'app', 'development', NULL);
  IF page->'connections'->0->>'state' IS DISTINCT FROM 'revoked'
    OR page->'connections'->0->>'revokedAt' IS NULL THEN
    RAISE EXCEPTION 'Directory failed to reflect committed revocation state';
  END IF;
END
$$;

ROLLBACK;
