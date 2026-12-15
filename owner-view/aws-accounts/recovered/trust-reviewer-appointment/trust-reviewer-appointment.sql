-- Isolated qualification only. Apply beside the original Trust schema.
-- A custody process must separately verify and publish subject bindings.
-- No consumer, Account runtime or source-author login owns that authority.
begin;

create role paige_cloud_trust_appointment_runtime nologin;
create role paige_cloud_trust_appointment_observer nologin;
grant usage on schema cloud_accounts to paige_cloud_trust_appointment_runtime, paige_cloud_trust_appointment_observer;

create table cloud_accounts.trust_appointment_bindings (
  organization_id uuid not null,
  project_id text not null,
  application_id text not null,
  environment_id text not null,
  cloud_reviewer_id uuid not null,
  repository_binding_id uuid not null references cloud_accounts.repository_bindings(id),
  trust_scope_id uuid not null references paige_trust.source_review_scopes(id),
  trust_reviewer_id uuid not null,
  provider_reviewer_id text not null check (provider_reviewer_id ~ '^[1-9][0-9]{0,19}$'),
  policy_version bigint not null check (policy_version > 0),
  identity_evidence_sha256 text not null check (identity_evidence_sha256 ~ '^[0-9a-f]{64}$'),
  verified_until timestamptz not null check (isfinite(verified_until)),
  revoked_at timestamptz,
  appointed_by uuid,
  trust_delegation_version bigint check (trust_delegation_version > 0),
  primary key (organization_id, project_id, application_id, environment_id, cloud_reviewer_id),
  unique (trust_scope_id, trust_reviewer_id),
  unique (trust_scope_id, provider_reviewer_id),
  foreign key (organization_id, project_id, application_id, environment_id)
    references cloud_accounts.registry_targets,
  foreign key (organization_id, cloud_reviewer_id) references cloud_accounts.memberships,
  foreign key (organization_id, appointed_by) references cloud_accounts.memberships,
  check ((appointed_by is null) = (trust_delegation_version is null))
);

alter table cloud_accounts.trust_appointment_bindings enable row level security;
revoke all on cloud_accounts.trust_appointment_bindings
  from public, paige_cloud_account_runtime, paige_cloud_trust_appointment_runtime, paige_cloud_trust_appointment_observer,
       paige_trust_review_reader, paige_trust_review_writer;

create function cloud_accounts.retire_changed_source_reviewer_binding()
returns trigger language plpgsql set search_path = pg_catalog, pg_temp
as $$
begin
  if (old.organization_id, old.project_id, old.application_id, old.environment_id, old.cloud_reviewer_id,
      old.repository_binding_id, old.trust_scope_id, old.trust_reviewer_id, old.provider_reviewer_id,
      old.policy_version, old.revoked_at)
     is distinct from
     (new.organization_id, new.project_id, new.application_id, new.environment_id, new.cloud_reviewer_id,
      new.repository_binding_id, new.trust_scope_id, new.trust_reviewer_id, new.provider_reviewer_id,
      new.policy_version, new.revoked_at) then
    new.appointed_by := null;
    new.trust_delegation_version := null;
  end if;
  return new;
end;
$$;
revoke all on function cloud_accounts.retire_changed_source_reviewer_binding()
  from public, paige_cloud_account_runtime, paige_cloud_trust_appointment_runtime,
       paige_cloud_trust_appointment_observer, paige_trust_review_reader, paige_trust_review_writer;
create trigger source_review_retire_changed_binding
  before update on cloud_accounts.trust_appointment_bindings
  for each row execute function cloud_accounts.retire_changed_source_reviewer_binding();

create function cloud_accounts.invalidate_source_reviewer_appointment()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_table_name = 'memberships' then
    if old.revoked_at is null and new.revoked_at is not null then
      update cloud_accounts.trust_appointment_bindings b
        set appointed_by = null, trust_delegation_version = null
        where b.organization_id = old.organization_id
          and old.account_id in (b.appointed_by, b.cloud_reviewer_id) and b.appointed_by is not null;
    end if;
  elsif tg_op = 'DELETE' then
    update cloud_accounts.trust_appointment_bindings b
      set appointed_by = null, trust_delegation_version = null
      where (b.organization_id, b.project_id) = (old.organization_id, old.project_id)
        and old.account_id in (b.appointed_by, b.cloud_reviewer_id) and b.appointed_by is not null;
  elsif old.role = 'owner' and new.role <> 'owner' then
    update cloud_accounts.trust_appointment_bindings b
      set appointed_by = null, trust_delegation_version = null
      where (b.organization_id, b.project_id, b.appointed_by)
        = (old.organization_id, old.project_id, old.account_id);
  end if;
  return null;
end;
$$;
revoke all on function cloud_accounts.invalidate_source_reviewer_appointment()
  from public, paige_cloud_account_runtime, paige_cloud_trust_appointment_runtime,
       paige_cloud_trust_appointment_observer, paige_trust_review_reader, paige_trust_review_writer;
create trigger source_review_membership_revoked
  after update of revoked_at on cloud_accounts.memberships
  for each row execute function cloud_accounts.invalidate_source_reviewer_appointment();
create trigger source_review_project_grant_lost
  after update of role or delete on cloud_accounts.registry_grants
  for each row execute function cloud_accounts.invalidate_source_reviewer_appointment();

create function cloud_accounts.change_source_reviewer_appointment(
  p_actor uuid, p_organization uuid, p_project text, p_application text, p_environment text,
  p_reviewer uuid, p_action text, p_expected_version bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
declare
  binding cloud_accounts.trust_appointment_bindings%rowtype;
  repository cloud_accounts.repository_bindings%rowtype;
  scope_row paige_trust.source_review_scopes%rowtype;
  new_version bigint;
begin
  if current_setting('transaction_isolation') <> 'read committed' or pg_is_in_recovery()
     or p_actor is null or p_reviewer is null or p_actor = p_reviewer
     or p_action is null or p_action not in ('appoint', 'withdraw')
     or p_expected_version is null or p_expected_version < 0
     or not cloud_accounts.is_engineering_agent_sponsor(p_actor, p_organization, p_project) then
    return null;
  end if;

  select * into binding from cloud_accounts.trust_appointment_bindings b
    where (b.organization_id, b.project_id, b.application_id, b.environment_id, b.cloud_reviewer_id)
      = (p_organization, p_project, p_application, p_environment, p_reviewer)
    for update;
  if not found then return null; end if;

  select r.* into repository from cloud_accounts.repository_bindings r
    join cloud_accounts.registry_applications a on
      (a.organization_id, a.project_id, a.id) = (r.organization_id, r.project_id, r.application_id)
    where r.id = binding.repository_binding_id
      and (r.organization_id, r.project_id, r.application_id, r.environment_id)
        = (p_organization, p_project, p_application, p_environment)
      and (p_action = 'withdraw' or (r.revoked_at is null and lower(r.repository) = lower(a.source_repository)))
    for share of r, a;
  if not found then return null; end if;

  -- Withdrawal remains possible after provider verification, repository binding
  -- or reviewer membership lapses. Only a current project owner may request it.
  if p_action = 'appoint' then
    if binding.revoked_at is not null or binding.verified_until <= clock_timestamp() then return null; end if;
    perform 1 from cloud_accounts.memberships member
      join cloud_accounts.registry_grants project_grant
        on (project_grant.organization_id, project_grant.account_id) = (member.organization_id, member.account_id)
      where (member.organization_id, member.account_id, project_grant.project_id)
        = (p_organization, p_reviewer, p_project)
        and member.revoked_at is null
      for share of member, project_grant;
    if not found then return null; end if;
  end if;

  select * into scope_row from paige_trust.source_review_scopes s
    where s.id = binding.trust_scope_id and s.source_provider = 'github'
      and s.repository_id = repository.repository_id and s.environment_id = p_environment
      and (p_action = 'withdraw' or s.policy_version = binding.policy_version)
    for update;
  if not found then return null; end if;

  -- The Trust scope lock can wait across expiry. Check wall-clock time after
  -- the wait and again before accepting the transition. If it elapsed during
  -- the write, roll back both the Trust append and the Cloud binding.
  if p_action = 'appoint' and binding.verified_until <= clock_timestamp() then return null; end if;
  begin
    new_version := paige_trust.set_source_reviewer_delegation(
      scope_row.tenant_id, scope_row.application_id, scope_row.environment_id, scope_row.source_provider,
      scope_row.repository_id, binding.trust_reviewer_id, binding.provider_reviewer_id, p_expected_version,
      scope_row.policy_version, case when p_action = 'appoint' then binding.verified_until end
    );
    if new_version is null then return jsonb_build_object('error', 'reviewer_appointment_changed'); end if;
    update cloud_accounts.trust_appointment_bindings b
       set appointed_by = case when p_action = 'appoint' then p_actor end,
           trust_delegation_version = case when p_action = 'appoint' then new_version end
     where (b.organization_id, b.project_id, b.application_id, b.environment_id, b.cloud_reviewer_id)
       = (p_organization, p_project, p_application, p_environment, p_reviewer);
    if p_action = 'appoint' and binding.verified_until <= clock_timestamp() then
      raise exception using errcode = 'PR401', message = 'Reviewer identity verification expired during appointment';
    end if;
  exception when sqlstate 'PR401' then
    return null;
  end;
  return jsonb_build_object('version', new_version);
end;
$$;

-- The Cloud readback composes current registry evidence and the original Trust
-- reader. A historical Trust grant can outlive its Cloud sponsor or repository
-- binding. Consumers use this readback for the Cloud appointment input.
create function cloud_accounts.read_current_source_reviewer_appointment(
  p_organization uuid, p_project text, p_application text, p_environment text, p_reviewer uuid
) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select jsonb_build_object('delegationId', eligible.delegation_id, 'version', eligible.delegation_version,
    'policyVersion', eligible.policy_version, 'policySha256', eligible.policy_sha256,
    'expiresAt', eligible.expires_at)
  from cloud_accounts.trust_appointment_bindings b
  join cloud_accounts.repository_bindings r on r.id = b.repository_binding_id
    and (r.organization_id, r.project_id, r.application_id, r.environment_id)
      = (b.organization_id, b.project_id, b.application_id, b.environment_id)
  join cloud_accounts.registry_applications a
    on (a.organization_id, a.project_id, a.id) = (b.organization_id, b.project_id, b.application_id)
  join paige_trust.source_review_scopes s on s.id = b.trust_scope_id
  join cloud_accounts.memberships sponsor
    on (sponsor.organization_id, sponsor.account_id) = (b.organization_id, b.appointed_by)
  join cloud_accounts.registry_grants sponsor_grant
    on (sponsor_grant.organization_id, sponsor_grant.project_id, sponsor_grant.account_id)
      = (b.organization_id, b.project_id, b.appointed_by)
  join cloud_accounts.memberships reviewer
    on (reviewer.organization_id, reviewer.account_id) = (b.organization_id, b.cloud_reviewer_id)
  join cloud_accounts.registry_grants reviewer_grant
    on (reviewer_grant.organization_id, reviewer_grant.project_id, reviewer_grant.account_id)
      = (b.organization_id, b.project_id, b.cloud_reviewer_id)
  cross join lateral paige_trust.read_source_reviewer_delegation(
    s.tenant_id, s.application_id, s.environment_id, s.source_provider, s.repository_id,
    b.trust_reviewer_id, b.provider_reviewer_id) eligible
  where (b.organization_id, b.project_id, b.application_id, b.environment_id, b.cloud_reviewer_id)
      = (p_organization, p_project, p_application, p_environment, p_reviewer)
    and b.revoked_at is null and b.verified_until > statement_timestamp()
    and r.revoked_at is null and lower(r.repository) = lower(a.source_repository)
    and s.source_provider = 'github' and s.repository_id = r.repository_id and s.environment_id = p_environment
    and sponsor.revoked_at is null and sponsor_grant.role = 'owner' and reviewer.revoked_at is null
    and eligible.policy_version = b.policy_version and eligible.delegation_version = b.trust_delegation_version;
$$;
revoke all on function cloud_accounts.change_source_reviewer_appointment(uuid,uuid,text,text,text,uuid,text,bigint)
  from public, paige_cloud_account_runtime, paige_cloud_trust_appointment_observer,
       paige_trust_review_reader, paige_trust_review_writer;
grant execute on function cloud_accounts.change_source_reviewer_appointment(uuid,uuid,text,text,text,uuid,text,bigint)
  to paige_cloud_trust_appointment_runtime;
revoke all on function cloud_accounts.read_current_source_reviewer_appointment(uuid,text,text,text,uuid)
  from public, paige_cloud_account_runtime, paige_cloud_trust_appointment_runtime,
       paige_trust_review_reader, paige_trust_review_writer;
grant execute on function cloud_accounts.read_current_source_reviewer_appointment(uuid,text,text,text,uuid)
  to paige_cloud_trust_appointment_observer;
commit;
