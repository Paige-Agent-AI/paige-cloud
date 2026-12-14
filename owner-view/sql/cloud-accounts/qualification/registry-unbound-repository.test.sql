-- Run against the existing two-scope Accounts registry and installation fixture.
CREATE FUNCTION pg_temp.replace_fixture_source(scope_number integer, member_number integer, expected text, target text)
RETURNS jsonb LANGUAGE sql VOLATILE AS $replace$
  SELECT cloud_accounts.registry_replace_unbound_repository(
    ('10000000-0000-4000-8000-00000000003'||member_number)::uuid,
    ('10000000-0000-4000-8000-00000000000'||scope_number)::uuid,'project-'||scope_number,'delivery',expected,target)
$replace$;

SET ROLE paige_cloud_account_runtime;
SELECT pg_temp.assert_github_authority(pg_temp.replace_fixture_source(2,1,'Example/Repo','Example/Private') IS NULL,
  'foreign project owner cannot update registry source');
SELECT pg_temp.assert_github_authority(pg_temp.replace_fixture_source(1,1,'Example/Older','Example/Private')
  ->>'error'='repository_changed','changed expected source fails without writing');
SELECT pg_temp.assert_github_authority(pg_temp.replace_fixture_source(1,1,'Example/Repo','Example/Private')
  = '{"id":"delivery","sourceRepository":"Example/Private"}'::jsonb,'owner updates the existing unbound application');
SELECT pg_temp.assert_github_authority(pg_temp.replace_fixture_source(1,1,'Example/Repo','example/private')
  = '{"id":"delivery","sourceRepository":"Example/Private"}'::jsonb,'exact retry reads the stored source selector');
RESET ROLE;

SELECT pg_temp.assert_github_authority(
  (SELECT count(*) FROM cloud_accounts.registry_applications)=2
  AND (SELECT count(*) FROM cloud_accounts.registry_targets)=2
  AND (SELECT count(*) FROM cloud_accounts.repository_bindings)=0,
  'source update preserves app and target identities and creates no binding');

INSERT INTO cloud_accounts.registry_environments VALUES
  ('10000000-0000-4000-8000-000000000002','project-2','production');
INSERT INTO cloud_accounts.registry_targets VALUES
  ('10000000-0000-4000-8000-000000000002','project-2','delivery','production');
INSERT INTO cloud_accounts.repository_bindings
  (organization_id,project_id,application_id,environment_id,repository_id,repository,ref,delivery_method,workflow_path)
VALUES ('10000000-0000-4000-8000-000000000002','project-2','delivery','production','456','Example/Repo',
  'refs/heads/main','github-actions-oidc.v1','.github/workflows/delivery.yml');

SET ROLE paige_cloud_account_runtime;
SELECT pg_temp.assert_github_authority(pg_temp.replace_fixture_source(2,2,'Example/Repo','Example/Private')
  ->>'error'='repository_already_bound','a binding in another environment protects the application source');
RESET ROLE;
ROLLBACK;
