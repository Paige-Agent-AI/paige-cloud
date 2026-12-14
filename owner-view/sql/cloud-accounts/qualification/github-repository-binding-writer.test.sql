-- The runner prefixes the original Accounts registry fixture before any binding exists.
CREATE FUNCTION pg_temp.test_github_binding(
  operation_id uuid,scope_number int,consent_number int,installation text,source_ref text,deadline timestamptz,
  expected uuid DEFAULT NULL,reviewed_commit text DEFAULT repeat('a',40),reuse_consent_as_approval boolean DEFAULT false
) RETURNS jsonb LANGUAGE sql VOLATILE AS $binding$
  SELECT cloud_accounts.record_repository_binding_operation_v3(operation_id,
    ('10000000-0000-4000-8000-00000000003'||scope_number)::uuid,
    ('10000000-0000-4000-8000-00000000000'||scope_number)::uuid,'project-'||scope_number,'delivery','preview',expected,
    CASE WHEN reuse_consent_as_approval THEN ('10000000-0000-4000-8000-00000000004'||consent_number)::uuid
      ELSE replace(operation_id::text,'30000000-','40000000-')::uuid END,repeat('b',64),
    '456','Example/Repo',source_ref,NULL,reviewed_commit,'paige-github-app.v1',NULL,
    ('10000000-0000-4000-8000-00000000004'||consent_number)::uuid,installation,deadline)
$binding$;

CREATE FUNCTION pg_temp.test_current_github_binding(scope_number int,actor_number int) RETURNS jsonb
LANGUAGE sql STABLE AS $receipt$
  SELECT cloud_accounts.read_github_current_binding_receipt_v1(
    ('10000000-0000-4000-8000-00000000003'||actor_number)::uuid,
    ('10000000-0000-4000-8000-00000000000'||scope_number)::uuid,'project-'||scope_number,'delivery','preview')
$receipt$;

SELECT pg_temp.assert_github_authority(
  NOT has_function_privilege('paige_cloud_account_runtime',
    'cloud_accounts.record_repository_binding_operation_v3(uuid,uuid,uuid,text,text,text,uuid,uuid,text,text,text,text,text,text,text,text,uuid,text,timestamptz)','EXECUTE')
  AND NOT has_function_privilege('paige_cloud_account_runtime',
    'cloud_accounts.read_github_current_binding_receipt_v1(uuid,uuid,text,text,text)','EXECUTE'),
  'ordinary runtime cannot call the protected binding transition or receipt');

SET ROLE github_test_accounts_owner;
DO $proof$
DECLARE
  a constant uuid := '30000000-0000-4000-8000-000000000001';
  b constant uuid := '30000000-0000-4000-8000-000000000002';
  c constant uuid := '30000000-0000-4000-8000-000000000003';
  d constant uuid := '30000000-0000-4000-8000-000000000004';
  live_until timestamptz := clock_timestamp()+interval '2 minutes';
  first jsonb;
  second jsonb;
  replacement jsonb;
BEGIN
  PERFORM pg_temp.assert_github_authority(pg_temp.test_current_github_binding(1,1) IS NULL,
    'installation consent alone creates no binding receipt');
  PERFORM pg_temp.assert_github_authority(pg_temp.test_github_binding(a,1,2,'123','refs/heads/main',live_until) IS NULL,
    'a foreign consent receipt is refused even with matching GitHub IDs');
  PERFORM pg_temp.assert_github_authority(pg_temp.test_github_binding(a,1,1,'124','refs/heads/main',live_until) IS NULL,
    'an installation other than the approved receipt is refused');
  PERFORM pg_temp.assert_github_authority(pg_temp.test_github_binding(a,1,1,'123','refs/heads/main',clock_timestamp()-interval '1 second') IS NULL,
    'expired branch proof cannot install a new binding');
  PERFORM pg_temp.assert_github_authority(pg_temp.test_github_binding(a,1,1,'123','refs/heads/main',live_until,NULL,repeat('a',40),true)
    ->>'error'='invalid_binding_operation','GitHub consent cannot stand in for connection approval');
  first := pg_temp.test_github_binding(a,1,1,'123','refs/heads/main',live_until);
  PERFORM pg_temp.assert_github_authority(first->'connection'=jsonb_build_object(
    'operationId',a,'repositoryId','456','ref','refs/heads/main') AND first->>'replayed'='false',
    'verified Connect branch yields the exact native receipt');
  PERFORM pg_temp.assert_github_authority(pg_temp.test_current_github_binding(1,1)=first->'connection',
    'current receipt GET returns only the operation, repository and branch');
  PERFORM pg_temp.assert_github_authority(pg_temp.test_current_github_binding(1,2) IS NULL,
    'another eligible project owner cannot read the initiating account receipt');
  PERFORM pg_temp.assert_github_authority(
    pg_temp.test_github_binding(a,1,1,'123','refs/heads/main',clock_timestamp()-interval '1 second')
      =(first||'{"replayed":true}'), 'a late identical retry reads the committed receipt without writing');
  PERFORM pg_temp.assert_github_authority(pg_temp.test_github_binding(a,1,1,'123','refs/heads/release',live_until)
    ->>'error'='binding_operation_conflict','changed branch cannot use an earlier operation identity');
  second := pg_temp.test_github_binding(b,2,2,'123','refs/heads/main',live_until);
  PERFORM pg_temp.assert_github_authority(second->>'bindingId'<>first->>'bindingId'
    AND pg_temp.test_current_github_binding(2,2)=second->'connection','independent customers keep distinct binding and receipt identities');
  PERFORM pg_temp.assert_github_authority(pg_temp.test_github_binding(c,1,1,'123','refs/heads/release',live_until,NULL)
    ->>'error'='binding_changed','stale expected binding cannot advance the current branch');
  PERFORM pg_temp.assert_github_authority(cloud_accounts.record_repository_binding_operation_v2(
    d,('10000000-0000-4000-8000-000000000031')::uuid,('10000000-0000-4000-8000-000000000001')::uuid,
    'project-1','delivery','preview',(first->>'bindingId')::uuid,'40000000-0000-4000-8000-000000000004',repeat('b',64),
    NULL,NULL,NULL,NULL,NULL,NULL,NULL)->>'error'='binding_method_conflict','legacy one-operation revocation cannot substitute for App lifecycle authority');
  replacement := pg_temp.test_github_binding(c,1,1,'123','refs/heads/release',live_until,(first->>'bindingId')::uuid);
  PERFORM pg_temp.assert_github_authority(replacement->>'bindingId'<>first->>'bindingId'
    AND pg_temp.test_current_github_binding(1,1)=replacement->'connection','valid new operation advances the exact registered branch');
  PERFORM pg_temp.assert_github_authority(pg_temp.test_github_binding(a,1,1,'123','refs/heads/main',live_until)
    ->>'error'='binding_changed','old replay cannot present a superseded binding as connected');
END
$proof$;
RESET ROLE;

SELECT pg_temp.assert_github_authority(
  (SELECT count(*) FROM cloud_accounts.repository_bindings WHERE revoked_at IS NULL)=2
  AND (SELECT count(*) FROM cloud_accounts.repository_binding_operations)=3,
  'only the three accepted operations write and each scope has one current binding');
ROLLBACK;
