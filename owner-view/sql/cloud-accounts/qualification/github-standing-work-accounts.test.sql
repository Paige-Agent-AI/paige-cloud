-- Run after the canonical Accounts baseline and the confined owner qualification.
BEGIN;
SET LOCAL log_min_messages = notice;

CREATE FUNCTION pg_temp.assert_github_authority(ok boolean, label text) RETURNS void
LANGUAGE plpgsql AS $assertion$
BEGIN
  IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'Cloud GitHub lock proof: %', label; END IF;
  RAISE NOTICE 'Cloud GitHub lock PASS: %', label;
END
$assertion$;

CREATE FUNCTION pg_temp.github_claim(i integer) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $claim$
  SELECT jsonb_build_object('organization','10000000-0000-4000-8000-00000000000'||i,
    'project','project-'||i,'application','delivery','environment','preview',
    'bindingId','10000000-0000-4000-8000-00000000001'||i,
    'grantId','10000000-0000-4000-8000-00000000002'||i,'grantGeneration','1',
    'installationId','123','repositoryId','456','ref','refs/heads/main','commit',repeat('a',40));
$claim$;

INSERT INTO cloud_accounts.accounts(id,identity_issuer,identity_subject,email) VALUES
  ('10000000-0000-4000-8000-000000000031','test','fixture-1','one@example.test'),
  ('10000000-0000-4000-8000-000000000032','test','fixture-2','two@example.test');

INSERT INTO cloud_accounts.organizations(id,created_by,name)
SELECT ('10000000-0000-4000-8000-00000000000'||i)::uuid,
  ('10000000-0000-4000-8000-00000000003'||i)::uuid, 'Fixture '||i FROM generate_series(1, 2) i;
INSERT INTO cloud_accounts.memberships(organization_id,account_id,role)
SELECT id,created_by,'owner' FROM cloud_accounts.organizations;
INSERT INTO cloud_accounts.memberships(organization_id,account_id,role)
VALUES ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000032','owner');
INSERT INTO cloud_accounts.registry_projects(organization_id,id,name)
SELECT id,'project-'||right(id::text,1),name FROM cloud_accounts.organizations;
INSERT INTO cloud_accounts.registry_grants(organization_id,project_id,account_id,role)
SELECT m.organization_id,p.id,m.account_id,'owner' FROM cloud_accounts.memberships m
JOIN cloud_accounts.registry_projects p USING (organization_id);
INSERT INTO cloud_accounts.registry_applications(organization_id,project_id,id,name,kind,source_repository)
SELECT organization_id,id,'delivery','Delivery','application','Example/Repo' FROM cloud_accounts.registry_projects;
INSERT INTO cloud_accounts.registry_environments(organization_id,project_id,id)
SELECT organization_id,id,'preview' FROM cloud_accounts.registry_projects;
INSERT INTO cloud_accounts.registry_targets(organization_id,project_id,application_id,environment_id)
SELECT organization_id,project_id,id,'preview' FROM cloud_accounts.registry_applications;
INSERT INTO cloud_accounts.github_repository_installation_receipts
  (id,organization_id,project_id,application_id,environment_id,requester,installation_id,repository_id,repository,github_user_id,
    registration_witness,expires_at)
SELECT ('10000000-0000-4000-8000-00000000004'||right(t.organization_id::text,1))::uuid,t.organization_id,t.project_id,
  t.application_id,t.environment_id,o.created_by,'123','456','example/repo','5',repeat('a',64),clock_timestamp()+interval '5 minutes'
FROM cloud_accounts.registry_targets t JOIN cloud_accounts.organizations o ON o.id=t.organization_id;
INSERT INTO cloud_accounts.repository_bindings
  (id,organization_id,project_id,application_id,environment_id,repository_id,repository,ref,
    delivery_method,github_installation_receipt_id)
SELECT ('10000000-0000-4000-8000-00000000001'||right(organization_id::text,1))::uuid,
  organization_id,project_id,application_id,environment_id,repository_id,'Example/Repo','refs/heads/main',
  'paige-github-app.v1',id FROM cloud_accounts.github_repository_installation_receipts;

CREATE ROLE github_test_trust_owner NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE SCHEMA paige_trust AUTHORIZATION github_test_trust_owner;

SELECT pg_temp.assert_github_authority(
  NOT has_function_privilege('paige_cloud_account_runtime',
    'cloud_accounts.lock_github_standing_work_registration_v1(uuid,jsonb)', 'EXECUTE'), 'runtime cannot invoke Accounts lock');
SELECT pg_temp.assert_github_authority(
  NOT has_function_privilege('paige_cloud_account_runtime',
    'cloud_accounts.read_github_standing_work_principal_v1(uuid,jsonb)', 'EXECUTE'), 'runtime cannot invoke principal selector');

SET ROLE github_test_accounts_owner;
SELECT pg_temp.assert_github_authority(cloud_accounts.github_build_operation_id_v1(
  '10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000011','refs/heads/main',repeat('a',40))
    = 'f4cc691c-ad83-58b7-bb1e-20cc6a78363b', 'exact original fixture operation UUID');
SELECT pg_temp.assert_github_authority((
  cloud_accounts.read_github_standing_work_principal_v1('f4cc691c-ad83-58b7-bb1e-20cc6a78363b',pg_temp.github_claim(1))
    = '10000000-0000-4000-8000-000000000031'::uuid
  AND cloud_accounts.read_github_standing_work_principal_v1('b6d9cefd-8212-52dc-a3c0-f7a50d110aa7',pg_temp.github_claim(2))
    = '10000000-0000-4000-8000-000000000032'::uuid),
  'pre-lock selector returns each exact registered principal');
SELECT pg_temp.assert_github_authority((
  cloud_accounts.read_github_standing_work_principal_v1('f4cc691c-ad83-58b7-bb1e-20cc6a78363b',pg_temp.github_claim(2)) IS NULL
  AND cloud_accounts.read_github_standing_work_principal_v1('f4cc691c-ad83-58b7-bb1e-20cc6a78363b',pg_temp.github_claim(1)||'{"ref":"refs/heads/other"}') IS NULL
  AND cloud_accounts.read_github_standing_work_principal_v1('f4cc691c-ad83-58b7-bb1e-20cc6a78363b',pg_temp.github_claim(1)||'{"bindingId":"invalid"}') IS NULL),
  'pre-lock selector withholds foreign, wrong-ref, and malformed claims');
SELECT pg_temp.assert_github_authority(NOT EXISTS (
  SELECT * FROM cloud_accounts.lock_github_standing_work_registration_v1(
    'f4cc691c-ad83-58b7-bb1e-20cc6a78363b',pg_temp.github_claim(1))), 'consent and binding alone confer no standing authority');
RESET ROLE;

-- Isolated stand-in for the original Trust publisher. This is never mounted by Accounts.
SET ROLE github_test_trust_owner;
CREATE TABLE paige_trust.fixture_authority(
  operation_id uuid PRIMARY KEY, native_tenant uuid NOT NULL, native_actor uuid NOT NULL, current_claim jsonb NOT NULL,
  valid_until timestamptz NOT NULL, accounts_membership_revision uuid, accounts_project_grant_revision uuid,
  withdrawn boolean NOT NULL DEFAULT false, ambiguous boolean NOT NULL DEFAULT false
);
INSERT INTO paige_trust.fixture_authority(operation_id,native_tenant,native_actor,current_claim,valid_until) VALUES
  ('f4cc691c-ad83-58b7-bb1e-20cc6a78363b','10000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000031',pg_temp.github_claim(1),clock_timestamp()+interval '10 minutes'),
  ('b6d9cefd-8212-52dc-a3c0-f7a50d110aa7','10000000-0000-4000-8000-000000000002',
    '10000000-0000-4000-8000-000000000032',pg_temp.github_claim(2),clock_timestamp()+interval '10 minutes');
CREATE FUNCTION paige_trust.lock_cloud_github_deployment_decision_v1(uuid,jsonb)
RETURNS TABLE(operation_id uuid,native_tenant uuid,native_actor uuid,current_claim jsonb,valid_until timestamptz,
  accounts_membership_revision uuid,accounts_project_grant_revision uuid)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $trust$
  SELECT g.operation_id,g.native_tenant,g.native_actor,g.current_claim,g.valid_until,
    g.accounts_membership_revision,g.accounts_project_grant_revision
  FROM paige_trust.fixture_authority g
  CROSS JOIN LATERAL generate_series(1,CASE WHEN g.ambiguous THEN 2 ELSE 1 END)
  WHERE g.operation_id = $1 AND NOT g.withdrawn
  FOR SHARE OF g
$trust$;
REVOKE EXECUTE ON FUNCTION paige_trust.lock_cloud_github_deployment_decision_v1(uuid,jsonb) FROM PUBLIC;
GRANT USAGE ON SCHEMA paige_trust TO github_test_accounts_owner;
GRANT EXECUTE ON FUNCTION paige_trust.lock_cloud_github_deployment_decision_v1(uuid,jsonb) TO github_test_accounts_owner;
RESET ROLE;

CREATE FUNCTION pg_temp.refresh_fixture_trust_revisions() RETURNS void
LANGUAGE sql VOLATILE AS $fixture_snapshot$
  UPDATE paige_trust.fixture_authority d
    SET accounts_membership_revision=m.work_authority_revision, accounts_project_grant_revision=g.work_authority_revision
  FROM cloud_accounts.memberships m JOIN cloud_accounts.registry_grants g USING (organization_id, account_id)
  WHERE m.organization_id=d.native_tenant AND m.account_id=d.native_actor AND g.project_id=d.current_claim->>'project'
$fixture_snapshot$;
SELECT pg_temp.refresh_fixture_trust_revisions();

SET ROLE github_test_accounts_owner;
DO $eligibility$
DECLARE
  a constant uuid := 'f4cc691c-ad83-58b7-bb1e-20cc6a78363b';
  b constant uuid := 'b6d9cefd-8212-52dc-a3c0-f7a50d110aa7';
  first_actor uuid;
  second_actor uuid;
BEGIN
  SELECT native_actor INTO STRICT first_actor FROM cloud_accounts.lock_github_standing_work_registration_v1(a,pg_temp.github_claim(1));
  SELECT native_actor INTO STRICT second_actor FROM cloud_accounts.lock_github_standing_work_registration_v1(b,pg_temp.github_claim(2));
  PERFORM pg_temp.assert_github_authority(first_actor <> second_actor, 'two exact scopes resolve independent actors through the Trust port');
  PERFORM pg_temp.assert_github_authority(NOT EXISTS (
    SELECT FROM cloud_accounts.lock_github_standing_work_registration_v1(a,pg_temp.github_claim(2))), 'foreign deployment claim denied');
  PERFORM pg_temp.assert_github_authority(NOT EXISTS (
    SELECT FROM cloud_accounts.lock_github_standing_work_registration_v1(a,pg_temp.github_claim(1)||'{"installationId":"124"}')),
    'moved installation denied');
  PERFORM pg_temp.assert_github_authority(NOT EXISTS (
    SELECT FROM cloud_accounts.lock_github_standing_work_registration_v1(a,pg_temp.github_claim(1)||'{"repositoryId":"457"}')),
    'different immutable repository denied');
  PERFORM pg_temp.assert_github_authority(NOT EXISTS (
    SELECT FROM cloud_accounts.lock_github_standing_work_registration_v1(a,pg_temp.github_claim(1)||'{"grantGeneration":"2"}')),
    'changed generation cannot reuse old Trust decision');
  PERFORM pg_temp.assert_github_authority(NOT EXISTS (
    SELECT FROM cloud_accounts.lock_github_standing_work_registration_v1(a,pg_temp.github_claim(1)||'{"operationId":"extraneous"}')),
    'additional claim fields denied');
END
$eligibility$;
RESET ROLE;

UPDATE cloud_accounts.repository_bindings SET github_installation_receipt_id='10000000-0000-4000-8000-000000000042'
  WHERE project_id='project-1';
SET ROLE github_test_accounts_owner;
SELECT pg_temp.assert_github_authority(NOT EXISTS (
  SELECT FROM cloud_accounts.lock_github_standing_work_registration_v1('f4cc691c-ad83-58b7-bb1e-20cc6a78363b',pg_temp.github_claim(1))),
 'cross-scope consent reference withheld even when GitHub IDs are shared');
SELECT pg_temp.assert_github_authority(
  cloud_accounts.read_github_standing_work_principal_v1('f4cc691c-ad83-58b7-bb1e-20cc6a78363b',pg_temp.github_claim(1)) IS NULL,
  'pre-lock selector also withholds the cross-scope consent reference');
RESET ROLE;
UPDATE cloud_accounts.repository_bindings SET github_installation_receipt_id='10000000-0000-4000-8000-000000000041'
  WHERE project_id='project-1';

UPDATE paige_trust.fixture_authority SET native_actor='10000000-0000-4000-8000-000000000032'
  WHERE current_claim->>'project'='project-1';
SET ROLE github_test_accounts_owner;
SELECT pg_temp.assert_github_authority(NOT EXISTS (
  SELECT FROM cloud_accounts.lock_github_standing_work_registration_v1('f4cc691c-ad83-58b7-bb1e-20cc6a78363b',pg_temp.github_claim(1))),
  'different active project owner cannot replace the bound Work principal');
RESET ROLE;
UPDATE paige_trust.fixture_authority SET native_actor='10000000-0000-4000-8000-000000000031'
  WHERE current_claim->>'project'='project-1';

UPDATE cloud_accounts.registry_grants SET role='member'
  WHERE project_id='project-1' AND account_id='10000000-0000-4000-8000-000000000031';
SET ROLE github_test_accounts_owner;
SELECT pg_temp.assert_github_authority(NOT EXISTS (
  SELECT FROM cloud_accounts.lock_github_standing_work_registration_v1('f4cc691c-ad83-58b7-bb1e-20cc6a78363b',pg_temp.github_claim(1))),
  'loss of current project owner grant blocks a previously eligible claim');
RESET ROLE;
UPDATE cloud_accounts.registry_grants SET role='owner'
  WHERE project_id='project-1' AND account_id='10000000-0000-4000-8000-000000000031';
SET ROLE github_test_accounts_owner;
SELECT pg_temp.assert_github_authority(NOT EXISTS (
  SELECT FROM cloud_accounts.lock_github_standing_work_registration_v1('f4cc691c-ad83-58b7-bb1e-20cc6a78363b',pg_temp.github_claim(1))),
  'restoring owner role cannot revive the old Trust decision');
RESET ROLE;
SELECT pg_temp.refresh_fixture_trust_revisions();

UPDATE cloud_accounts.memberships SET revoked_at=clock_timestamp()
  WHERE organization_id='10000000-0000-4000-8000-000000000001' AND account_id='10000000-0000-4000-8000-000000000031';
SET ROLE github_test_accounts_owner;
SELECT pg_temp.assert_github_authority(NOT EXISTS (
  SELECT FROM cloud_accounts.lock_github_standing_work_registration_v1('f4cc691c-ad83-58b7-bb1e-20cc6a78363b',pg_temp.github_claim(1))),
  'revoked Accounts membership blocks a previously eligible claim');
RESET ROLE;
UPDATE cloud_accounts.memberships SET revoked_at=NULL
  WHERE organization_id='10000000-0000-4000-8000-000000000001' AND account_id='10000000-0000-4000-8000-000000000031';
SET ROLE github_test_accounts_owner;
SELECT pg_temp.assert_github_authority(NOT EXISTS (
  SELECT FROM cloud_accounts.lock_github_standing_work_registration_v1('f4cc691c-ad83-58b7-bb1e-20cc6a78363b',pg_temp.github_claim(1))),
  'restoring membership cannot revive the old Trust decision');
RESET ROLE;
SELECT pg_temp.refresh_fixture_trust_revisions();
SET ROLE github_test_accounts_owner;
SELECT pg_temp.assert_github_authority(EXISTS (
  SELECT FROM cloud_accounts.lock_github_standing_work_registration_v1('f4cc691c-ad83-58b7-bb1e-20cc6a78363b',pg_temp.github_claim(1))),
  'fresh Trust revisions restore the exact currently authorized scope');
RESET ROLE;

UPDATE paige_trust.fixture_authority SET ambiguous=true WHERE current_claim->>'project'='project-1';
UPDATE paige_trust.fixture_authority SET valid_until=clock_timestamp()-interval '1 second' WHERE current_claim->>'project'='project-2';
SET ROLE github_test_accounts_owner;
SELECT pg_temp.assert_github_authority(NOT EXISTS (
  SELECT FROM cloud_accounts.lock_github_standing_work_registration_v1('f4cc691c-ad83-58b7-bb1e-20cc6a78363b',pg_temp.github_claim(1))),
 'ambiguous Trust withheld');
SELECT pg_temp.assert_github_authority(NOT EXISTS (
  SELECT FROM cloud_accounts.lock_github_standing_work_registration_v1('b6d9cefd-8212-52dc-a3c0-f7a50d110aa7',pg_temp.github_claim(2))),
 'expired Trust withheld');
RESET ROLE;

UPDATE paige_trust.fixture_authority SET ambiguous=false,withdrawn=true WHERE current_claim->>'project'='project-1';
SET ROLE github_test_accounts_owner;
SELECT pg_temp.assert_github_authority(NOT EXISTS (
  SELECT FROM cloud_accounts.lock_github_standing_work_registration_v1('f4cc691c-ad83-58b7-bb1e-20cc6a78363b',pg_temp.github_claim(1))),
 'Trust withdrawal alone withheld');
RESET ROLE;
UPDATE paige_trust.fixture_authority SET withdrawn=false WHERE current_claim->>'project'='project-1';
UPDATE cloud_accounts.repository_bindings SET revoked_at=clock_timestamp() WHERE project_id='project-1';
-- Distinct live server-side proof is still required for the original Trust and hosted rollout.
SET ROLE github_test_accounts_owner;
SELECT pg_temp.assert_github_authority(NOT EXISTS (
  SELECT FROM cloud_accounts.lock_github_standing_work_registration_v1('f4cc691c-ad83-58b7-bb1e-20cc6a78363b',pg_temp.github_claim(1))),
 'revoked Accounts binding withheld even with matching Trust');
RESET ROLE;
ROLLBACK;
