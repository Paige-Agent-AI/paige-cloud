BEGIN;

SELECT set_config('paige.source.owner', cloud_accounts.record_verified_identity('source', 'owner', 'source@example.test')::text, true);
SELECT set_config('paige.source.foreign', cloud_accounts.record_verified_identity('source', 'foreign', 'source-foreign@example.test')::text, true);
SELECT set_config('paige.source.member', cloud_accounts.record_verified_identity('source', 'member', 'source-member@example.test')::text, true);
SELECT set_config('paige.source.org', cloud_accounts.onboard_organization(
  current_setting('paige.source.owner')::uuid, 'Source test')->>'id', true);
SELECT cloud_accounts.registry_create_project(current_setting('paige.source.owner')::uuid,
  current_setting('paige.source.org')::uuid, 'workspace', 'Workspace');
INSERT INTO cloud_accounts.memberships (organization_id, account_id, role)
VALUES (current_setting('paige.source.org')::uuid, current_setting('paige.source.member')::uuid, 'member');
INSERT INTO cloud_accounts.registry_grants (organization_id, project_id, account_id, role)
VALUES (current_setting('paige.source.org')::uuid, 'workspace', current_setting('paige.source.member')::uuid, 'member');
SELECT cloud_accounts.registry_register_application(current_setting('paige.source.owner')::uuid,
  current_setting('paige.source.org')::uuid, 'workspace', 'application', 'Application', 'application', 'Example/Source', 'development');
SELECT cloud_accounts.registry_register_application(current_setting('paige.source.owner')::uuid,
  current_setting('paige.source.org')::uuid, 'workspace', 'application', 'Application', 'application', 'Example/Source', 'preview');

CREATE FUNCTION pg_temp.source_binding(expected uuid, workflow text,
  method text DEFAULT 'github-actions-oidc.v1', connection text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT cloud_accounts.record_repository_binding_operation_v2(gen_random_uuid(),
    current_setting('paige.source.owner')::uuid, current_setting('paige.source.org')::uuid,
    'workspace', 'application', 'development', expected, gen_random_uuid(), repeat('a', 64),
    CASE WHEN method IS NOT NULL THEN '123' END,
    CASE WHEN method IS NOT NULL THEN 'Example/Source' END,
    CASE WHEN method IS NOT NULL THEN 'refs/heads/main' END, connection,
    CASE WHEN method IS NOT NULL THEN repeat('b', 40) END, method, workflow);
$$;

CREATE FUNCTION pg_temp.admit_source(operation uuid, receipt uuid, binding uuid, proof jsonb,
  actor uuid DEFAULT current_setting('paige.source.owner')::uuid, environment text DEFAULT 'development')
RETURNS jsonb LANGUAGE sql AS $$
  SELECT cloud_accounts.record_repository_source_admission_v1(operation, actor,
    current_setting('paige.source.org')::uuid, 'workspace', 'application', environment,
    binding, receipt, repeat('a', 64), proof);
$$;

SET LOCAL ROLE paige_cloud_account_runtime;
DO $$
BEGIN
  IF has_function_privilege(current_user,
    'cloud_accounts.read_source_admission_binding_v1(uuid, uuid, text, text, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'account runtime can call the source preparation reader';
  END IF;
  IF NOT has_function_privilege('paige_cloud_source_preparation_reader',
    'cloud_accounts.read_source_admission_binding_v1(uuid, uuid, text, text, text)', 'EXECUTE')
    OR has_function_privilege('paige_cloud_source_preparation_reader',
      'cloud_accounts.account_details(uuid)', 'EXECUTE')
    OR has_table_privilege('paige_cloud_source_preparation_reader', 'cloud_accounts.repository_bindings', 'SELECT, INSERT, UPDATE, DELETE')
    OR has_function_privilege('paige_cloud_source_preparation_reader',
      'cloud_accounts.record_repository_source_admission_v1(uuid, uuid, uuid, text, text, text, uuid, uuid, text, jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'source preparation reader exceeds its function-only boundary';
  END IF;
  IF has_table_privilege(current_user, 'cloud_accounts.repository_source_admissions', 'SELECT, INSERT, UPDATE, DELETE') THEN
    RAISE EXCEPTION 'account runtime can access admission table';
  END IF;
  BEGIN
    PERFORM pg_temp.admit_source(gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), '{}');
    RAISE EXCEPTION 'account runtime can call admission';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM pg_temp.source_binding(NULL, '.github/workflows/publish.yml');
    RAISE EXCEPTION 'account runtime can change a binding';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$$;
RESET ROLE;

DO $$
DECLARE
  actor uuid := current_setting('paige.source.owner')::uuid;
  foreign_actor uuid := current_setting('paige.source.foreign')::uuid;
  org uuid := current_setting('paige.source.org')::uuid;
  workflow text := '.github/workflows/publish.yml';
  connection text := 'arn:aws:codeconnections:us-east-2:111111111111:connection/11111111-1111-4111-8111-111111111111';
  legacy_op uuid := gen_random_uuid();
  legacy_receipt uuid := gen_random_uuid();
  operation uuid := gen_random_uuid();
  receipt uuid := gen_random_uuid();
  legacy_binding uuid;
  binding uuid;
  replacement uuid;
  proof jsonb := jsonb_build_object('repositoryId', '123', 'ref', 'refs/heads/main',
    'workflowPath', workflow, 'workflowRunId', '12345', 'runAttempt', '1',
    'workflowCommit', repeat('b', 40), 'sourceCommit', repeat('c', 40),
    'bucket', 'private-source-fixture', 'key', 'reviewed/source.zip', 'versionId', 'Version1',
    'byteCount', '1234', 'sha256', repeat('d', 64));
  distinct_proof jsonb := proof || '{"workflowRunId":"12346","versionId":"Version2"}'::jsonb;
  outcome jsonb;
BEGIN
  legacy_binding := (cloud_accounts.record_repository_binding_operation(legacy_op, actor, org,
    'workspace', 'application', 'development', NULL, legacy_receipt, repeat('a', 64), '123',
    'Example/Source', 'refs/heads/main', connection, repeat('b', 40))->>'bindingId')::uuid;
  IF legacy_binding IS NULL
    OR pg_temp.admit_source(operation, receipt, legacy_binding, proof)->>'error' IS DISTINCT FROM 'source_authority_mismatch'
    OR pg_temp.source_binding(legacy_binding, workflow, 'unknown.v1')->>'error' IS DISTINCT FROM 'invalid_binding_operation'
    OR pg_temp.source_binding(legacy_binding, workflow, 'github-actions-oidc.v1', connection)->>'error'
      IS DISTINCT FROM 'invalid_binding_operation'
    OR pg_temp.source_binding(legacy_binding, NULL)->>'error' IS DISTINCT FROM 'invalid_binding_operation'
  THEN RAISE EXCEPTION 'method validation or legacy binding failed'; END IF;

  binding := (pg_temp.source_binding(legacy_binding, workflow)->>'bindingId')::uuid;
  IF binding IS NULL OR cloud_accounts.read_repository_binding(actor, org, 'workspace', 'application', 'development')
    #>> '{binding,deliveryMethod}' IS DISTINCT FROM 'github-actions-oidc.v1'
    OR cloud_accounts.read_repository_binding(foreign_actor, org, 'workspace', 'application', 'development') IS NOT NULL
    OR cloud_accounts.record_repository_binding_operation(legacy_op, actor, org,
      'workspace', 'application', 'development', NULL, legacy_receipt, repeat('a', 64), '123',
      'Example/Source', 'refs/heads/main', connection, repeat('b', 40))->>'bindingId' IS DISTINCT FROM legacy_binding::text
  THEN RAISE EXCEPTION 'OIDC replacement failed or changed legacy replay'; END IF;

  SET LOCAL ROLE paige_cloud_source_preparation_reader;
  IF cloud_accounts.read_source_admission_binding_v1(actor, org, 'workspace', 'application', 'development')
       IS DISTINCT FROM jsonb_build_object('id', binding, 'repositoryId', '123', 'ref', 'refs/heads/main',
         'deliveryMethod', 'github-actions-oidc.v1', 'workflowPath', workflow)
    OR cloud_accounts.read_source_admission_binding_v1(foreign_actor, org, 'workspace', 'application', 'development') IS NOT NULL
    OR cloud_accounts.read_source_admission_binding_v1(current_setting('paige.source.member')::uuid, org,
      'workspace', 'application', 'development') IS NOT NULL
    OR cloud_accounts.read_source_admission_binding_v1(actor, org, 'workspace', 'application', 'preview') IS NOT NULL
  THEN RAISE EXCEPTION 'source preparation disclosed a binding outside exact owner and target scope'; END IF;
  RESET ROLE;

  IF pg_temp.admit_source(operation, receipt, binding, proof, foreign_actor) IS NOT NULL
    OR pg_temp.admit_source(operation, receipt, binding, proof, actor, 'preview')->>'error' IS DISTINCT FROM 'binding_changed'
    OR pg_temp.admit_source(operation, receipt, binding, proof || '{"repositoryId":"124"}')->>'error' IS DISTINCT FROM 'source_authority_mismatch'
    OR pg_temp.admit_source(operation, receipt, binding, proof || '{"ref":"refs/heads/other"}')->>'error' IS DISTINCT FROM 'source_authority_mismatch'
    OR pg_temp.admit_source(operation, receipt, binding, proof || '{"workflowPath":".github/workflows/other.yml"}')->>'error'
      IS DISTINCT FROM 'source_authority_mismatch'
    OR pg_temp.admit_source(operation, receipt, binding, proof || '{"versionId":"null"}')->>'error' IS DISTINCT FROM 'invalid_source_proof'
    OR pg_temp.admit_source(operation, receipt, binding, proof || jsonb_build_object('versionId', repeat('v', 1025)))
      ->>'error' IS DISTINCT FROM 'invalid_source_proof'
    OR pg_temp.admit_source(operation, receipt, binding, proof || jsonb_build_object('key', repeat('k', 769)))
      ->>'error' IS DISTINCT FROM 'invalid_source_proof'
    OR pg_temp.admit_source(operation, receipt, binding, proof || '{"byteCount":1234}')->>'error' IS DISTINCT FROM 'invalid_source_proof'
    OR pg_temp.admit_source(operation, receipt, binding, proof || '{"buildAuthorized":true}')->>'error' IS DISTINCT FROM 'invalid_source_proof'
  THEN RAISE EXCEPTION 'foreign scope or malformed/mismatched proof was accepted'; END IF;

  outcome := pg_temp.admit_source(operation, receipt, binding, proof);
  IF outcome IS DISTINCT FROM jsonb_build_object('admissionId', operation, 'bindingId', binding, 'replayed', false)
    OR pg_temp.admit_source(operation, receipt, binding, proof)->>'replayed' IS DISTINCT FROM 'true'
    OR pg_temp.admit_source(operation, receipt, binding, distinct_proof)->>'error' IS DISTINCT FROM 'source_admission_conflict'
    OR pg_temp.admit_source(gen_random_uuid(), receipt, binding, distinct_proof)->>'error' IS DISTINCT FROM 'source_admission_conflict'
    OR pg_temp.admit_source(gen_random_uuid(), gen_random_uuid(), binding, proof || '{"versionId":"Changed"}')->>'error'
      IS DISTINCT FROM 'source_admission_conflict'
    OR pg_temp.admit_source(gen_random_uuid(), gen_random_uuid(), binding, proof || '{"workflowRunId":"12347"}')->>'error'
      IS DISTINCT FROM 'source_admission_conflict'
  THEN RAISE EXCEPTION 'admission or duplicate reconciliation failed'; END IF;

  replacement := (pg_temp.source_binding(binding, workflow)->>'bindingId')::uuid;
  IF replacement IS NULL
    OR pg_temp.admit_source(gen_random_uuid(), gen_random_uuid(), binding, distinct_proof)->>'error' IS DISTINCT FROM 'binding_changed'
    OR pg_temp.admit_source(gen_random_uuid(), gen_random_uuid(), replacement, proof)->>'error' IS DISTINCT FROM 'source_admission_conflict'
    OR pg_temp.admit_source(gen_random_uuid(), gen_random_uuid(), replacement, distinct_proof)->>'replayed' IS DISTINCT FROM 'false'
  THEN RAISE EXCEPTION 'replacement failed to fence prior provenance or accept fresh source'; END IF;

  outcome := pg_temp.source_binding(replacement, NULL, NULL);
  IF outcome->>'replayed' IS DISTINCT FROM 'false' OR outcome->>'bindingId' IS NOT NULL THEN
    RAISE EXCEPTION 'revocation did not return a fresh operation with no active binding';
  END IF;
  IF pg_temp.admit_source(gen_random_uuid(), gen_random_uuid(), replacement, distinct_proof)->>'error' IS DISTINCT FROM 'binding_changed'
    OR pg_temp.admit_source(operation, receipt, binding, proof)->>'replayed' IS DISTINCT FROM 'true'
    OR cloud_accounts.read_repository_binding(actor, org, 'workspace', 'application', 'development') IS DISTINCT FROM '{"binding":null}'::jsonb
  THEN RAISE EXCEPTION 'revoked denial, historical reconciliation, or scoped readback failed'; END IF;
  SET LOCAL ROLE paige_cloud_source_preparation_reader;
  IF cloud_accounts.read_source_admission_binding_v1(actor, org, 'workspace', 'application', 'development') IS NOT NULL
  THEN RAISE EXCEPTION 'source preparation returned a revoked binding'; END IF;
  RESET ROLE;
END
$$;

ROLLBACK;

BEGIN ISOLATION LEVEL REPEATABLE READ;
DO $$
BEGIN
  IF cloud_accounts.record_repository_binding_operation_v2(
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
  )->>'error' IS DISTINCT FROM 'unsupported_transaction_isolation'
    OR cloud_accounts.record_repository_source_admission_v1(
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
    )->>'error' IS DISTINCT FROM 'unsupported_transaction_isolation' THEN
    RAISE EXCEPTION 'a writer accepted a transaction with a stale snapshot';
  END IF;
END
$$;
ROLLBACK;
