-- Run after the existing Accounts fixture has seeded its two scoped consent receipts.
CREATE FUNCTION pg_temp.try_connect_effect(operation_id uuid, approval_id uuid) RETURNS jsonb
LANGUAGE sql VOLATILE AS $attempt$
  SELECT cloud_accounts.record_approved_github_connect_v1(operation_id,
    '10000000-0000-4000-8000-000000000031','10000000-0000-4000-8000-000000000001',
    'project-1','delivery','preview',NULL,approval_id,repeat('b',64),'456','Example/Repo',
    'refs/heads/main',repeat('a',40),'10000000-0000-4000-8000-000000000041','123',
    clock_timestamp()+interval '4 seconds')
$attempt$;

SET ROLE github_test_accounts_owner;
SELECT pg_temp.assert_github_authority(pg_temp.try_connect_effect('30000000-0000-4000-8000-000000000006',
  '40000000-0000-4000-8000-000000000006') IS NULL,'unmounted Trust refuses the effect');
RESET ROLE;

-- Fixture only. The approved production Trust custody must supply the authoritative decision.
CREATE ROLE github_test_connect_trust_owner NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE SCHEMA paige_trust AUTHORIZATION github_test_connect_trust_owner;
SET ROLE github_test_connect_trust_owner;
CREATE TABLE paige_trust.fixture_connect_approval (
  id uuid PRIMARY KEY, proof text NOT NULL, approved_scope jsonb NOT NULL,
  valid_until timestamptz NOT NULL, withdrawn boolean NOT NULL DEFAULT false
);
CREATE FUNCTION paige_trust.lock_cloud_github_connect_decision_v1(_approval uuid,_proof text,_scope jsonb)
RETURNS timestamptz LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $lock$
  SELECT d.valid_until FROM paige_trust.fixture_connect_approval d
  WHERE (d.id,d.proof,d.approved_scope)=(_approval,_proof,_scope) AND NOT d.withdrawn
  FOR SHARE
$lock$;
REVOKE EXECUTE ON FUNCTION paige_trust.lock_cloud_github_connect_decision_v1(uuid,text,jsonb) FROM PUBLIC;
GRANT USAGE ON SCHEMA paige_trust TO github_test_accounts_owner;
GRANT EXECUTE ON FUNCTION paige_trust.lock_cloud_github_connect_decision_v1(uuid,text,jsonb)
TO github_test_accounts_owner;
RESET ROLE;

INSERT INTO paige_trust.fixture_connect_approval(id,proof,approved_scope,valid_until)
SELECT ('40000000-0000-4000-8000-00000000000'||candidate)::uuid, repeat('b',64),
  jsonb_build_object('operationId','30000000-0000-4000-8000-00000000000'||candidate,
    'actor',m.account_id,'organization',m.organization_id,'project',g.project_id,'application','delivery',
    'environment','preview','expectedBindingId',NULL,'repositoryId','456','repository','example/repo',
    'ref','refs/heads/main','commit',repeat('a',40),'installationId','123',
    'consentReceiptId','10000000-0000-4000-8000-000000000041','accountsMembershipRevision',m.work_authority_revision,
    'accountsProjectGrantRevision',g.work_authority_revision),clock_timestamp()+interval '2 minutes'
FROM cloud_accounts.registry_grants g JOIN cloud_accounts.memberships m USING(organization_id,account_id)
CROSS JOIN generate_series(6,7) candidate
WHERE g.project_id='project-1' AND m.account_id='10000000-0000-4000-8000-000000000031';

SELECT pg_temp.assert_github_authority((SELECT NOT withdrawn FROM paige_trust.fixture_connect_approval
  WHERE id='40000000-0000-4000-8000-000000000006'),'fixture approval is readable before withdrawal');
UPDATE paige_trust.fixture_connect_approval SET withdrawn=true WHERE id='40000000-0000-4000-8000-000000000006';

SET ROLE github_test_accounts_owner;
SELECT pg_temp.assert_github_authority(pg_temp.try_connect_effect('30000000-0000-4000-8000-000000000006',
  '40000000-0000-4000-8000-000000000006') IS NULL,'withdrawal after pre-read prevents the protected write');
SELECT pg_temp.assert_github_authority(pg_temp.try_connect_effect('30000000-0000-4000-8000-000000000006',
  '40000000-0000-4000-8000-000000000007') IS NULL,'approval for a different operation is refused');
SELECT pg_temp.assert_github_authority(
  (SELECT count(*) FROM cloud_accounts.repository_bindings)=0
  AND (SELECT count(*) FROM cloud_accounts.repository_binding_operations)=0,
  'all denied effects leave zero bindings and operation rows');
SELECT pg_temp.assert_github_authority(pg_temp.try_connect_effect('30000000-0000-4000-8000-000000000007',
  '40000000-0000-4000-8000-000000000007')->>'operationId'='30000000-0000-4000-8000-000000000007',
  'the exact live decision reaches the original writer once');
RESET ROLE;

SELECT pg_temp.assert_github_authority(
  (SELECT count(*) FROM cloud_accounts.repository_bindings)=1
  AND (SELECT count(*) FROM cloud_accounts.repository_binding_operations)=1,
  'one approved effect creates one original binding and operation');
ROLLBACK;
