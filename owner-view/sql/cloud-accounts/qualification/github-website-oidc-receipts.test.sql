-- Run inside the disposable github-production-authority transaction, before its rollback.
SET ROLE paige_cloud_accounts_owner;
DO $oidc$
DECLARE
  binding constant uuid := '10000000-0000-4000-8000-000000000011';
  tenant constant uuid := '10000000-0000-4000-8000-000000000001';
  scope jsonb := jsonb_build_object('organization',tenant,'project','example','application','app','environment','production');
  selected jsonb;
  readback jsonb;
  registered_repository text;
BEGIN
  selected := jsonb_build_object('status','verified','scope',scope,'bindingId',binding,'repositoryId','456',
    'ref','refs/heads/main','commit',repeat('a',40),'workflowId','12','runId','20','runAttempt','1','artifactId','99',
    'artifactSha256',repeat('b',64),'tokenDigest',repeat('c',64),'verifiedAt',to_char(clock_timestamp() AT TIME ZONE 'UTC',
      'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  PERFORM pg_temp.production(cloud_accounts.record_github_website_oidc_receipt_v1(selected),
    'exact enrolled repository retains the private OIDC upload receipt');
  PERFORM pg_temp.production(cloud_accounts.record_github_website_oidc_receipt_v1(selected||jsonb_build_object('tokenDigest',repeat('d',64)))
    AND NOT cloud_accounts.record_github_website_oidc_receipt_v1(selected||'{"artifactId":"100"}')
    AND NOT cloud_accounts.record_github_website_oidc_receipt_v1(selected||'{"token":"raw-token-not-retained"}')
    AND (SELECT count(*)=1 FROM cloud_accounts.github_website_oidc_receipts),
    'equivalent replay retains one receipt, conflicting upload and raw token deny');
  readback := cloud_accounts.read_github_website_oidc_receipt_v1(binding,scope,'456','refs/heads/main',repeat('a',40),'12','20','1','99',repeat('b',64));
  PERFORM pg_temp.production(readback=selected-ARRAY['tokenDigest','verifiedAt']
    AND cloud_accounts.read_github_website_oidc_receipt_v1(binding,scope||'{"application":"other"}','456','refs/heads/main',
      repeat('a',40),'12','20','1','99',repeat('b',64)) IS NULL
    AND cloud_accounts.read_github_website_oidc_receipt_v1(binding,scope,'456','refs/heads/main',repeat('a',40),'12','20','2','99',repeat('b',64)) IS NULL,
    'exact scope and attempt reopen only the verified claim without token metadata');

  SELECT repository INTO STRICT registered_repository FROM cloud_accounts.repository_bindings WHERE id=binding;
  UPDATE cloud_accounts.registry_applications SET source_repository='other/legacy'
    WHERE (organization_id,project_id,id)=(tenant,'example','app');
  UPDATE cloud_accounts.registry_targets SET production_repository=registered_repository
    WHERE (organization_id,project_id,application_id,environment_id)=(tenant,'example','app','production');
  PERFORM pg_temp.production(cloud_accounts.record_github_website_oidc_receipt_v1(selected)
    AND cloud_accounts.read_github_website_oidc_receipt_v1(binding,scope,'456','refs/heads/main',repeat('a',40),
      '12','20','1','99',repeat('b',64))=readback,
    'the enrolled production repository controls artifact evidence when the application default is different');
  UPDATE cloud_accounts.registry_targets SET production_repository='other/foreign'
    WHERE (organization_id,project_id,application_id,environment_id)=(tenant,'example','app','production');
  PERFORM pg_temp.production(NOT cloud_accounts.record_github_website_oidc_receipt_v1(selected)
    AND cloud_accounts.read_github_website_oidc_receipt_v1(binding,scope,'456','refs/heads/main',repeat('a',40),
      '12','20','1','99',repeat('b',64)) IS NULL,
    'a different production repository cannot reopen the original upload');
  UPDATE cloud_accounts.registry_targets SET production_repository=registered_repository
    WHERE (organization_id,project_id,application_id,environment_id)=(tenant,'example','app','production');

  UPDATE cloud_accounts.repository_bindings SET revoked_at=clock_timestamp() WHERE id=binding;
  PERFORM pg_temp.production(NOT cloud_accounts.record_github_website_oidc_receipt_v1(selected)
    AND cloud_accounts.read_github_website_oidc_receipt_v1(binding,scope,'456','refs/heads/main',repeat('a',40),
      '12','20','1','99',repeat('b',64)) IS NULL
    AND NOT has_function_privilege('paige_cloud_account_runtime','cloud_accounts.record_github_website_oidc_receipt_v1(jsonb)','EXECUTE'),
    'revoked repository denies both directions and ordinary runtime cannot insert evidence');
END
$oidc$;
RESET ROLE;
