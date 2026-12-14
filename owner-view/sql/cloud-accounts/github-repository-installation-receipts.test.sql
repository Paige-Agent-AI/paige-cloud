BEGIN;

DO $receipts$
DECLARE
  actor uuid;
  other_actor uuid;
  org uuid;
  other_org uuid;
  operation uuid := gen_random_uuid();
  other_operation uuid := gen_random_uuid();
  deadline timestamptz := clock_timestamp() + interval '5 minutes';
  witness text;
  other_witness text;
  updated_witness text;
BEGIN
  actor := cloud_accounts.record_verified_identity('github-consent', 'owner', 'consent@example.test');
  other_actor := cloud_accounts.record_verified_identity('github-consent', 'other', 'other-consent@example.test');
  org := (cloud_accounts.onboard_organization(actor, 'Consent test')->>'id')::uuid;
  other_org := (cloud_accounts.onboard_organization(other_actor, 'Separate tenant')->>'id')::uuid;
  PERFORM cloud_accounts.registry_create_project(actor, org, 'workspace', 'Workspace');
  PERFORM cloud_accounts.registry_create_project(other_actor, other_org, 'workspace', 'Workspace');
  PERFORM cloud_accounts.registry_register_application(actor, org, 'workspace', 'product', 'Product', 'application', 'Example/Source', 'preview');
  PERFORM cloud_accounts.registry_register_application(other_actor, other_org, 'workspace', 'product', 'Product', 'application', 'Example/Source', 'preview');

  witness := cloud_accounts.read_github_repository_installation_scope_v1(actor, org, 'workspace', 'product', 'preview')->>'witness';
  other_witness := cloud_accounts.read_github_repository_installation_scope_v1(other_actor, other_org, 'workspace', 'product', 'preview')->>'witness';
  IF witness IS NULL OR other_witness IS NULL OR witness = other_witness THEN RAISE EXCEPTION 'missing scoped witness'; END IF;
  IF cloud_accounts.read_github_repository_installation_scope_v1(other_actor, org, 'workspace', 'product', 'preview') IS NOT NULL OR
     cloud_accounts.record_github_repository_installation_v1(operation, actor, org, 'workspace', 'product', 'preview', '42', '291',
       'Example/Source', '137', witness, clock_timestamp() - interval '1 second') IS NOT NULL THEN
    RAISE EXCEPTION 'foreign or expired consent accepted';
  END IF;
  IF cloud_accounts.record_github_repository_installation_v1(operation, actor, org, 'workspace', 'product', 'preview', '42', '291',
       'Example/Source', '137', witness, deadline)->>'replayed' IS DISTINCT FROM 'false' OR
     cloud_accounts.record_github_repository_installation_v1(operation, actor, org, 'workspace', 'product', 'preview', '42', '291',
       'Example/Source', '137', witness, deadline)->>'replayed' IS DISTINCT FROM 'true' OR
     cloud_accounts.record_github_repository_installation_v1(operation, actor, org, 'workspace', 'product', 'preview', '42', '292',
       'Example/Source', '137', witness, deadline)->>'error' IS DISTINCT FROM 'github_installation_operation_conflict' THEN
    RAISE EXCEPTION 'insert, replay, or operation conflict failed';
  END IF;
  IF cloud_accounts.read_github_repository_installation_v1(operation, actor, org, 'workspace', 'product', 'preview', '42', witness, deadline)->>'repositoryId'
       IS DISTINCT FROM '291' OR
     cloud_accounts.read_github_repository_installation_v1(operation, actor, org, 'workspace', 'product', 'preview', '43', witness, deadline) IS NOT NULL OR
     cloud_accounts.read_github_repository_installation_v1(operation, other_actor, other_org, 'workspace', 'product', 'preview', '42', other_witness, deadline) IS NOT NULL OR
     cloud_accounts.record_github_repository_installation_v1(other_operation, other_actor, other_org, 'workspace', 'product', 'preview', '43', '292',
       'Example/Source', '138', other_witness, deadline)->>'replayed' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'scoped receipt recovery or second tenant failed';
  END IF;
  IF EXISTS (SELECT FROM cloud_accounts.repository_bindings WHERE organization_id IN (org, other_org)) THEN
    RAISE EXCEPTION 'consent created a binding';
  END IF;

  PERFORM cloud_accounts.record_repository_binding_operation_v2(gen_random_uuid(), actor, org, 'workspace', 'product', 'preview',
    NULL, gen_random_uuid(), repeat('a', 64), '291', 'Example/Source', 'refs/heads/main', NULL, repeat('b', 40),
    'github-actions-oidc.v1', '.github/workflows/deploy.yml');
  updated_witness := cloud_accounts.read_github_repository_installation_scope_v1(actor, org, 'workspace', 'product', 'preview')->>'witness';
  IF updated_witness IS NULL OR updated_witness = witness OR
     cloud_accounts.record_github_repository_installation_v1(gen_random_uuid(), actor, org, 'workspace', 'product', 'preview', '42', '292',
       'Example/Source', '137', updated_witness, deadline) IS NOT NULL OR
     cloud_accounts.read_github_repository_installation_v1(operation, actor, org, 'workspace', 'product', 'preview', '42', witness, deadline) IS NOT NULL THEN
    RAISE EXCEPTION 'prior provider identity failed to constrain consent';
  END IF;
  UPDATE cloud_accounts.memberships SET revoked_at = clock_timestamp() WHERE organization_id = org AND account_id = actor;
  IF cloud_accounts.read_github_repository_installation_scope_v1(actor, org, 'workspace', 'product', 'preview') IS NOT NULL OR
     cloud_accounts.record_github_repository_installation_v1(gen_random_uuid(), actor, org, 'workspace', 'product', 'preview', '42', '291',
       'Example/Source', '137', updated_witness, deadline) IS NOT NULL OR
     (SELECT count(*) FROM cloud_accounts.github_repository_installation_receipts) <> 2 THEN
    RAISE EXCEPTION 'withdrawal or receipt count check failed';
  END IF;
END
$receipts$;

SET LOCAL ROLE paige_cloud_account_runtime;
DO $untrusted$
BEGIN
  IF has_table_privilege(current_user, 'cloud_accounts.github_repository_installation_receipts', 'SELECT, INSERT, UPDATE, DELETE') OR
     has_function_privilege(current_user, 'cloud_accounts.read_github_repository_installation_scope_v1(uuid,uuid,text,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'ordinary runtime has direct consent storage access';
  END IF;
END
$untrusted$;

ROLLBACK;
