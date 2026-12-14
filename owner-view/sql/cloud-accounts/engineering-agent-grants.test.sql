BEGIN;

SELECT set_config('paige.agent.owner', cloud_accounts.record_verified_identity('engineering-agent', 'owner', 'grants@example.test')::text, true);
SELECT set_config('paige.agent.foreign', cloud_accounts.record_verified_identity('engineering-agent', 'foreign', 'foreign-grants@example.test')::text, true);
SELECT set_config('paige.agent.org', cloud_accounts.onboard_organization(
  current_setting('paige.agent.owner')::uuid, 'Engineering Agent test')->>'id', true);
SELECT set_config('paige.agent.other_org', cloud_accounts.onboard_organization(
  current_setting('paige.agent.foreign')::uuid, 'Other Engineering Agent test')->>'id', true);
SELECT cloud_accounts.registry_create_project(current_setting('paige.agent.owner')::uuid,
  current_setting('paige.agent.org')::uuid, 'workspace', 'Workspace');
SELECT cloud_accounts.registry_create_project(current_setting('paige.agent.foreign')::uuid,
  current_setting('paige.agent.other_org')::uuid, 'workspace', 'Workspace');
SELECT cloud_accounts.registry_register_application(current_setting('paige.agent.owner')::uuid,
  current_setting('paige.agent.org')::uuid, 'workspace', 'app', 'Application', 'application', NULL, 'development');
SELECT cloud_accounts.registry_register_application(current_setting('paige.agent.foreign')::uuid,
  current_setting('paige.agent.other_org')::uuid, 'workspace', 'app', 'Application', 'application', NULL, 'development');

SET LOCAL ROLE paige_cloud_account_runtime;
DO $$
DECLARE
  actor uuid := current_setting('paige.agent.owner')::uuid;
  foreign_actor uuid := current_setting('paige.agent.foreign')::uuid;
  org uuid := current_setting('paige.agent.org')::uuid;
  other_org uuid := current_setting('paige.agent.other_org')::uuid;
  grant_id uuid := '00000000-0000-4000-8000-900000000001';
  active_id uuid := '00000000-0000-4000-8000-900000000002';
  result jsonb;
BEGIN
  IF has_table_privilege(current_user, 'cloud_accounts.engineering_agent_grants',
      'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
    OR has_function_privilege(current_user, 'cloud_accounts.is_engineering_agent_sponsor(uuid, uuid, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'runtime bypasses the declared writer and reader';
  END IF;
  IF cloud_accounts.issue_engineering_agent(foreign_actor, org, 'workspace', 'app', 'development', grant_id, repeat('a', 64)) IS NOT NULL
    OR cloud_accounts.issue_engineering_agent(actor, org, 'workspace', 'app', 'preview', grant_id, repeat('a', 64)) IS NOT NULL THEN
    RAISE EXCEPTION 'issuance accepted a foreign sponsor or unregistered target';
  END IF;
  result := cloud_accounts.issue_engineering_agent(actor, org, 'workspace', 'app', 'development', grant_id, repeat('a', 64));
  IF result->>'id' IS DISTINCT FROM grant_id::text
    OR (result->>'expiresAt')::timestamptz - (result->>'issuedAt')::timestamptz IS DISTINCT FROM interval '1 hour' THEN
    RAISE EXCEPTION 'credential was not admitted for its bounded lifetime';
  END IF;
  IF cloud_accounts.issue_engineering_agent(actor, org, 'workspace', 'app', 'development', grant_id,
    repeat('b', 64))->>'error' IS DISTINCT FROM 'agent_grant_conflict' THEN
    RAISE EXCEPTION 'an existing request must never replace a digest';
  END IF;
  IF cloud_accounts.issue_engineering_agent(foreign_actor, other_org, 'workspace', 'app', 'development', grant_id,
    repeat('b', 64))->>'id' IS DISTINCT FROM grant_id::text THEN
    RAISE EXCEPTION 'credential identifiers were not isolated to the registered environment';
  END IF;
  IF cloud_accounts.read_engineering_agent_authority(org, 'workspace', 'app', 'development', grant_id,
    repeat('a', 64))->>'sponsor' IS DISTINCT FROM actor::text
    OR cloud_accounts.read_engineering_agent_authority(org, 'workspace', 'app', 'development', grant_id, repeat('b', 64)) IS NOT NULL
    OR cloud_accounts.read_engineering_agent_authority(other_org, 'workspace', 'app', 'development', grant_id, repeat('a', 64)) IS NOT NULL
    OR cloud_accounts.read_engineering_agent_authority(org, 'workspace', 'app', 'preview', grant_id, repeat('a', 64)) IS NOT NULL THEN
    RAISE EXCEPTION 'current authority failed exact credential and target matching';
  END IF;
  result := cloud_accounts.list_engineering_agents(actor, org, 'workspace', 'app', 'development');
  IF jsonb_array_length(result) IS DISTINCT FROM 1 OR result::text ~ 'token|digest|sha256|sponsor'
    OR cloud_accounts.list_engineering_agents(foreign_actor, org, 'workspace', 'app', 'development') IS NOT NULL THEN
    RAISE EXCEPTION 'grant listing disclosed private or foreign information';
  END IF;
  IF cloud_accounts.revoke_engineering_agent(foreign_actor, org, 'workspace', 'app', 'development', grant_id)
    OR NOT cloud_accounts.revoke_engineering_agent(actor, org, 'workspace', 'app', 'development', grant_id)
    OR NOT cloud_accounts.revoke_engineering_agent(actor, org, 'workspace', 'app', 'development', grant_id)
    OR cloud_accounts.read_engineering_agent_authority(org, 'workspace', 'app', 'development', grant_id, repeat('a', 64)) IS NOT NULL
    OR cloud_accounts.read_engineering_agent_authority(other_org, 'workspace', 'app', 'development', grant_id,
      repeat('b', 64))->>'sponsor' IS DISTINCT FROM foreign_actor::text THEN
    RAISE EXCEPTION 'revocation was unauthorized, non-idempotent, or affected a foreign tenant';
  END IF;
  IF cloud_accounts.issue_engineering_agent(actor, org, 'workspace', 'app', 'development', active_id,
    repeat('c', 64))->>'id' IS DISTINCT FROM active_id::text THEN
    RAISE EXCEPTION 'expected another credential for sponsor-loss tests';
  END IF;
  FOR counter IN 1..14 LOOP
    result := cloud_accounts.issue_engineering_agent(actor, org, 'workspace', 'app', 'development', gen_random_uuid(), repeat('d', 64));
    IF result->>'id' IS NULL THEN RAISE EXCEPTION 'issuance was prematurely limited'; END IF;
  END LOOP;
  IF cloud_accounts.issue_engineering_agent(actor, org, 'workspace', 'app', 'development', gen_random_uuid(),
    repeat('d', 64))->>'error' IS DISTINCT FROM 'agent_issuance_limited' THEN
    RAISE EXCEPTION 'bounded issuance not enforced';
  END IF;
END
$$;
RESET ROLE;

UPDATE cloud_accounts.registry_grants SET role = 'member'
  WHERE organization_id = current_setting('paige.agent.org')::uuid AND account_id = current_setting('paige.agent.owner')::uuid;
UPDATE cloud_accounts.registry_grants SET role = 'owner'
  WHERE organization_id = current_setting('paige.agent.org')::uuid AND account_id = current_setting('paige.agent.owner')::uuid;
UPDATE cloud_accounts.memberships SET revoked_at = clock_timestamp()
  WHERE organization_id = current_setting('paige.agent.other_org')::uuid AND account_id = current_setting('paige.agent.foreign')::uuid;
UPDATE cloud_accounts.memberships SET revoked_at = NULL
  WHERE organization_id = current_setting('paige.agent.other_org')::uuid AND account_id = current_setting('paige.agent.foreign')::uuid;
SET LOCAL ROLE paige_cloud_account_runtime;
DO $$
BEGIN
  IF cloud_accounts.read_engineering_agent_authority(current_setting('paige.agent.org')::uuid, 'workspace', 'app', 'development',
      '00000000-0000-4000-8000-900000000002', repeat('c', 64)) IS NOT NULL
    OR cloud_accounts.read_engineering_agent_authority(current_setting('paige.agent.other_org')::uuid, 'workspace', 'app', 'development',
      '00000000-0000-4000-8000-900000000001', repeat('b', 64)) IS NOT NULL THEN
    RAISE EXCEPTION 'sponsor reinstatement resurrected an earlier credential';
  END IF;
END
$$;
ROLLBACK;
