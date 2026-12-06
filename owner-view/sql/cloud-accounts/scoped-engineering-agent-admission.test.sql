BEGIN;

-- This role and its evidence exist only inside the disposable transaction.
CREATE ROLE paige_cloud_projection_fixture NOLOGIN;
GRANT USAGE ON SCHEMA cloud_accounts TO paige_cloud_projection_fixture;
GRANT EXECUTE ON FUNCTION cloud_accounts.project_scoped_engineering_agent_admission(
  uuid, uuid, text, text, text, uuid, text, bigint, bigint, text, uuid, timestamptz
) TO paige_cloud_projection_fixture;
GRANT EXECUTE ON FUNCTION cloud_accounts.has_engineering_agent_admission_receipt(
  uuid, uuid, text, text, text, uuid, text, bigint, bigint, text, uuid, timestamptz
) TO paige_cloud_projection_fixture;

SELECT set_config('paige.publisher.owner', cloud_accounts.record_verified_identity(
  'publisher-test', 'owner', 'publisher-owner@example.test')::text, true);
SELECT set_config('paige.publisher.org', cloud_accounts.onboard_organization(
  current_setting('paige.publisher.owner')::uuid, 'Publisher test')->>'id', true);
SELECT cloud_accounts.registry_create_project(current_setting('paige.publisher.owner')::uuid,
  current_setting('paige.publisher.org')::uuid, 'workspace', 'Workspace');
SELECT cloud_accounts.registry_register_application(current_setting('paige.publisher.owner')::uuid,
  current_setting('paige.publisher.org')::uuid, 'workspace', 'app', 'Application', 'application', NULL, 'development');
SELECT cloud_accounts.accept_engineering_agent_connection(current_setting('paige.publisher.owner')::uuid,
  current_setting('paige.publisher.org')::uuid, 'workspace', 'app', 'development',
  '90000000-0000-4000-8000-000000000301', repeat('A', 43));
SELECT cloud_accounts.project_engineering_agent_doctrine(1, repeat('1', 64));

SET LOCAL ROLE paige_cloud_projection_fixture;
DO $$
DECLARE
  org uuid := current_setting('paige.publisher.org')::uuid;
  actor uuid := current_setting('paige.publisher.owner')::uuid;
  connection uuid := '90000000-0000-4000-8000-000000000301';
  evidence uuid := gen_random_uuid();
  expiry timestamptz := clock_timestamp() + interval '10 minutes';
  key text := repeat('A', 43);
  target record;
BEGIN
  IF has_table_privilege(current_user, 'cloud_accounts.engineering_agent_admissions', 'SELECT, INSERT, UPDATE, DELETE')
    OR has_table_privilege(current_user, 'cloud_accounts.engineering_agent_connections', 'SELECT, INSERT, UPDATE, DELETE')
    OR has_function_privilege(current_user, 'cloud_accounts.project_engineering_agent_admission(uuid, bigint, bigint, text, uuid, timestamptz)', 'EXECUTE')
    OR has_function_privilege(current_user, 'cloud_accounts.project_engineering_agent_doctrine(bigint, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Restricted publisher can bypass scoped projection';
  END IF;

  IF cloud_accounts.has_engineering_agent_admission_receipt(
    connection, org, 'workspace', 'app', 'development', actor, key, 1, 1, repeat('1', 64), evidence, expiry
  ) THEN RAISE EXCEPTION 'An unpublished payload returned a receipt'; END IF;

  IF NOT cloud_accounts.project_scoped_engineering_agent_admission(
    connection, org, 'workspace', 'app', 'development', actor, key, 1, 1, repeat('1', 64), evidence, expiry
  ) OR NOT cloud_accounts.project_scoped_engineering_agent_admission(
    connection, org, 'workspace', 'app', 'development', actor, key, 1, 1, repeat('1', 64), evidence, expiry
  ) OR cloud_accounts.project_scoped_engineering_agent_admission(
    connection, org, 'workspace', 'app', 'development', actor, key, 1, 1, repeat('1', 64), evidence, expiry + interval '1 second'
  ) THEN RAISE EXCEPTION 'Exact admission replay or conflict behavior changed'; END IF;

  IF NOT cloud_accounts.has_engineering_agent_admission_receipt(
    connection, org, 'workspace', 'app', 'development', actor, key, 1, 1, repeat('1', 64), evidence, expiry
  ) OR cloud_accounts.has_engineering_agent_admission_receipt(
    connection, org, 'workspace', 'app', 'development', actor, key, 1, 1, repeat('1', 64), evidence, NULL
  ) OR cloud_accounts.has_engineering_agent_admission_receipt(
    connection, org, 'workspace', 'app', 'development', actor, key, 2, 1, repeat('1', 64), evidence, expiry
  ) OR cloud_accounts.has_engineering_agent_admission_receipt(
    connection, org, 'workspace', 'app', 'development', actor, key, 1, 2, repeat('1', 64), evidence, expiry
  ) OR cloud_accounts.has_engineering_agent_admission_receipt(
    connection, org, 'workspace', 'app', 'development', actor, key, 1, 1, repeat('2', 64), evidence, expiry
  ) OR cloud_accounts.has_engineering_agent_admission_receipt(
    connection, org, 'workspace', 'app', 'development', actor, key, 1, 1, repeat('1', 64), gen_random_uuid(), expiry
  ) THEN RAISE EXCEPTION 'Admission receipt was not bound to the exact decision payload'; END IF;

  PERFORM set_config('paige.publisher.evidence', evidence::text, true);
  PERFORM set_config('paige.publisher.expiry', expiry::text, true);

  FOR target IN SELECT * FROM (VALUES
    (gen_random_uuid(), 'workspace', 'app', 'development', actor, key),
    (org, 'foreign', 'app', 'development', actor, key),
    (org, 'workspace', 'foreign', 'development', actor, key),
    (org, 'workspace', 'app', 'preview', actor, key),
    (org, 'workspace', 'app', 'development', gen_random_uuid(), key),
    (org, 'workspace', 'app', 'development', actor, repeat('B', 43)),
    (NULL::uuid, 'workspace', 'app', 'development', actor, key)
  ) AS targets(org, project, app, environment, actor, key)
  LOOP
    IF cloud_accounts.project_scoped_engineering_agent_admission(
      connection, target.org, target.project, target.app, target.environment, target.actor, target.key,
      1, 1, repeat('1', 64), evidence, expiry
    ) IS DISTINCT FROM false OR cloud_accounts.has_engineering_agent_admission_receipt(
      connection, target.org, target.project, target.app, target.environment, target.actor, target.key,
      1, 1, repeat('1', 64), evidence, expiry
    ) IS DISTINCT FROM false THEN RAISE EXCEPTION 'Wrong connection binding reached the projection or receipt'; END IF;
  END LOOP;
END
$$;

SET LOCAL ROLE paige_cloud_account_runtime;
DO $$
DECLARE
  org uuid := current_setting('paige.publisher.org')::uuid;
  grant_id uuid := '90000000-0000-4000-8000-000000000302';
BEGIN
  IF has_function_privilege(current_user,
    'cloud_accounts.project_scoped_engineering_agent_admission(uuid, uuid, text, text, text, uuid, text, bigint, bigint, text, uuid, timestamptz)',
    'EXECUTE') OR has_function_privilege(current_user,
    'cloud_accounts.has_engineering_agent_admission_receipt(uuid, uuid, text, text, text, uuid, text, bigint, bigint, text, uuid, timestamptz)',
    'EXECUTE') THEN RAISE EXCEPTION 'Accounts runtime can access restricted decision publication'; END IF;

  IF cloud_accounts.renew_engineering_agent(org, 'workspace', 'app', 'development',
    '90000000-0000-4000-8000-000000000301', repeat('A', 43), gen_random_uuid(),
    clock_timestamp() + interval '30 seconds', grant_id, repeat('a', 64))->>'id'
    IS DISTINCT FROM grant_id::text
  THEN RAISE EXCEPTION 'Scoped projected decision did not enable bounded renewal'; END IF;
END
$$;

SET LOCAL ROLE paige_cloud_projection_fixture;
DO $$
DECLARE
  org uuid := current_setting('paige.publisher.org')::uuid;
  actor uuid := current_setting('paige.publisher.owner')::uuid;
  connection uuid := '90000000-0000-4000-8000-000000000301';
  evidence uuid := gen_random_uuid();
BEGIN
  IF cloud_accounts.project_scoped_engineering_agent_admission(
    connection, org, 'workspace', 'app', 'preview', actor, repeat('A', 43), 2, 1, repeat('1', 64), evidence, NULL
  ) OR NOT cloud_accounts.project_scoped_engineering_agent_admission(
    connection, org, 'workspace', 'app', 'development', actor, repeat('A', 43), 2, 1, repeat('1', 64), evidence, NULL
  ) THEN RAISE EXCEPTION 'Scoped withdrawal was accepted for the wrong target or denied for the correct target'; END IF;

  IF NOT cloud_accounts.has_engineering_agent_admission_receipt(
    connection, org, 'workspace', 'app', 'development', actor, repeat('A', 43), 2, 1, repeat('1', 64), evidence, NULL
  ) OR NOT cloud_accounts.has_engineering_agent_admission_receipt(
    connection, org, 'workspace', 'app', 'development', actor, repeat('A', 43), 1, 1, repeat('1', 64),
    current_setting('paige.publisher.evidence')::uuid, current_setting('paige.publisher.expiry')::timestamptz
  ) THEN RAISE EXCEPTION 'Historical receipts must survive a later withdrawal'; END IF;
END
$$;

SET LOCAL ROLE paige_cloud_account_runtime;
DO $$
DECLARE org uuid := current_setting('paige.publisher.org')::uuid;
BEGIN
  IF cloud_accounts.read_engineering_agent_authority(org, 'workspace', 'app', 'development',
    '90000000-0000-4000-8000-000000000302', repeat('a', 64)) IS NOT NULL
    OR cloud_accounts.renew_engineering_agent(org, 'workspace', 'app', 'development',
      '90000000-0000-4000-8000-000000000301', repeat('A', 43), gen_random_uuid(),
      clock_timestamp() + interval '30 seconds', gen_random_uuid(), repeat('b', 64)) IS NOT NULL
  THEN RAISE EXCEPTION 'Scoped withdrawal left existing or new credentials usable'; END IF;
END
$$;

ROLLBACK;
