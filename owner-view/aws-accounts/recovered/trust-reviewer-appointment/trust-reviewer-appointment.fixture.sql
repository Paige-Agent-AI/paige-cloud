\set ON_ERROR_STOP on
do $$
begin
  if current_database() <> 'paige_trust_source_review_fixture' then
    raise exception 'Disposable Trust qualification database required';
  end if;
end;
$$;

insert into cloud_accounts.accounts(id, identity_issuer, identity_subject, email) values
  ('20000000-0000-4000-8000-000000000001', 'fixture-cloud', 'owner', 'owner@example.test'),
  ('20000000-0000-4000-8000-000000000002', 'fixture-cloud', 'reviewer', 'reviewer@example.test'),
  ('20000000-0000-4000-8000-000000000003', 'fixture-cloud', 'foreign', 'foreign@example.test');
insert into cloud_accounts.organizations(id, created_by, name) values
  ('20000000-0000-4000-8000-000000000010', '20000000-0000-4000-8000-000000000001', 'Synthetic Cloud');
insert into cloud_accounts.memberships(organization_id, account_id, role) values
  ('20000000-0000-4000-8000-000000000010', '20000000-0000-4000-8000-000000000001', 'owner'),
  ('20000000-0000-4000-8000-000000000010', '20000000-0000-4000-8000-000000000002', 'member');

set role paige_cloud_account_runtime;
select cloud_accounts.registry_create_project(
  '20000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000010','workspace','Workspace');
select cloud_accounts.registry_register_application(
  '20000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000010',
  'workspace','app','Synthetic Application','application','example/source','preview');
select cloud_accounts.registry_register_application(
  '20000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000010',
  'workspace','app','Synthetic Application','application','example/source','production');
reset role;

insert into cloud_accounts.registry_grants values
  ('20000000-0000-4000-8000-000000000010','workspace','20000000-0000-4000-8000-000000000002','member');
insert into cloud_accounts.repository_bindings(id, organization_id, project_id, application_id, environment_id,
  repository_id, repository, ref, connection_arn) values (
    '20000000-0000-4000-8000-000000000020','20000000-0000-4000-8000-000000000010','workspace','app','preview',
    '42','Example/Source','refs/heads/main','arn:aws:codeconnections:us-east-2:111111111111:connection/11111111-1111-4111-8111-111111111111'
  );
set role paige_trust_review_writer;
select paige_trust.set_source_review_policy(
  '10000000-0000-4000-8000-000000000001','workspace:app','preview','github','42',0,repeat('c',64));
reset role;

-- A synthetic pre-verified crosswalk. The qualification does not claim that an
-- actual provider has proved the linkage between these two fixture identities.
insert into cloud_accounts.trust_appointment_bindings(
  organization_id, project_id, application_id, environment_id, cloud_reviewer_id, repository_binding_id, trust_scope_id,
  trust_reviewer_id, provider_reviewer_id, policy_version, identity_evidence_sha256, verified_until)
select '20000000-0000-4000-8000-000000000010','workspace','app','preview','20000000-0000-4000-8000-000000000002',
  '20000000-0000-4000-8000-000000000020',id,'10000000-0000-4000-8000-000000000003','321',1,
  repeat('d',64), statement_timestamp() + interval '14 days'
from paige_trust.source_review_scopes
where tenant_id = '10000000-0000-4000-8000-000000000001' and application_id = 'workspace:app' and environment_id = 'preview';
