-- Private qualification candidate for a Cloud-owned original Work primary.
-- In that substrate, Work tenant/user UUIDs are the verified Cloud organization
-- and account UUIDs. Native Work still checks its tenant, memberships and C3.
BEGIN;

ALTER TABLE cloud_accounts.memberships
  ADD COLUMN work_authority_revision uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE cloud_accounts.registry_grants
  ADD COLUMN work_authority_revision uuid NOT NULL DEFAULT gen_random_uuid();

CREATE FUNCTION cloud_accounts.version_source_work_authority() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.work_authority_revision := gen_random_uuid();
  ELSIF (to_jsonb(NEW) - 'work_authority_revision') IS DISTINCT FROM
        (to_jsonb(OLD) - 'work_authority_revision') THEN
    NEW.work_authority_revision := gen_random_uuid();
  ELSE
    NEW.work_authority_revision := OLD.work_authority_revision;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER version_source_work_membership
BEFORE INSERT OR UPDATE ON cloud_accounts.memberships
FOR EACH ROW EXECUTE FUNCTION cloud_accounts.version_source_work_authority();
CREATE TRIGGER version_source_work_grant
BEFORE INSERT OR UPDATE ON cloud_accounts.registry_grants
FOR EACH ROW EXECUTE FUNCTION cloud_accounts.version_source_work_authority();

CREATE FUNCTION cloud_accounts.lock_source_work_identity_v1(
  native_tenant uuid, native_requester uuid, native_sponsor uuid, destination jsonb
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  scope jsonb;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' OR pg_is_in_recovery()
    OR jsonb_typeof(destination) IS DISTINCT FROM 'object'
    OR NOT (destination ?& ARRAY['organization','project','application','environment','bindingId'])
    OR destination - ARRAY['organization','project','application','environment','bindingId'] <> '{}'::jsonb
    OR (destination->>'organization') IS DISTINCT FROM native_tenant::text
    OR coalesce(destination->>'bindingId', '') !~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' THEN
    RETURN NULL;
  END IF;

  SELECT jsonb_build_object(
    'requesterMembershipRevision', requester_membership.work_authority_revision,
    'sponsorMembershipRevision', sponsor_membership.work_authority_revision,
    'requesterGrantRevision', requester_grant.work_authority_revision,
    'sponsorGrantRevision', sponsor_grant.work_authority_revision,
    'cloudRequester', native_requester, 'cloudSponsor', native_sponsor,
    'repositoryId', binding.repository_id, 'ref', binding.ref, 'workflowPath', binding.workflow_path
  ) INTO scope
  FROM cloud_accounts.registry_targets AS target
  JOIN cloud_accounts.memberships AS requester_membership ON requester_membership.organization_id = target.organization_id
    AND requester_membership.account_id = native_requester AND requester_membership.revoked_at IS NULL
  JOIN cloud_accounts.memberships AS sponsor_membership ON sponsor_membership.organization_id = target.organization_id
    AND sponsor_membership.account_id = native_sponsor AND sponsor_membership.revoked_at IS NULL
  JOIN cloud_accounts.registry_grants AS requester_grant ON requester_grant.organization_id = target.organization_id
    AND requester_grant.project_id = target.project_id AND requester_grant.account_id = native_requester
    AND requester_grant.role = 'owner'
  JOIN cloud_accounts.registry_grants AS sponsor_grant ON sponsor_grant.organization_id = target.organization_id
    AND sponsor_grant.project_id = target.project_id AND sponsor_grant.account_id = native_sponsor
    AND sponsor_grant.role = 'owner'
  JOIN cloud_accounts.registry_applications AS app ON (app.organization_id, app.project_id, app.id)
    = (target.organization_id, target.project_id, target.application_id)
  JOIN cloud_accounts.repository_bindings AS binding
    ON (binding.organization_id, binding.project_id, binding.application_id, binding.environment_id)
       = (target.organization_id, target.project_id, target.application_id, target.environment_id)
    AND binding.revoked_at IS NULL AND lower(binding.repository) = lower(app.source_repository)
    AND binding.delivery_method = 'github-actions-oidc.v1'
  WHERE (target.organization_id, target.project_id, target.application_id, target.environment_id, binding.id)
    = (native_tenant, destination->>'project', destination->>'application', destination->>'environment',
       (destination->>'bindingId')::uuid)
  FOR SHARE OF target, requester_membership, sponsor_membership, requester_grant, sponsor_grant, app, binding;
  RETURN scope;
END
$$;

REVOKE ALL ON FUNCTION cloud_accounts.version_source_work_authority(),
  cloud_accounts.lock_source_work_identity_v1(uuid, uuid, uuid, jsonb) FROM PUBLIC, paige_cloud_account_runtime;

CREATE FUNCTION cloud_accounts.lock_source_admission_dispatch_v1(
  native_tenant uuid, native_requester uuid, native_sponsor uuid, operation_id uuid,
  work_id uuid, work_version bigint, work_attempt integer, projection jsonb
) RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  mapping jsonb;
  valid_until timestamptz;
BEGIN
  IF native_tenant IS NULL OR native_requester IS NULL OR native_sponsor IS NULL
    OR operation_id IS NULL OR work_id IS NULL OR work_version IS NULL OR work_version < 1
    OR work_attempt IS NULL OR work_attempt < 1
    OR jsonb_typeof(projection) IS DISTINCT FROM 'object'
    OR NOT (projection ?& ARRAY['approvalDecisionId','sourceIntentSha256','evidenceSha256','destination'])
    OR projection - ARRAY['approvalDecisionId','sourceIntentSha256','evidenceSha256','destination'] <> '{}'::jsonb
    OR coalesce(projection->>'approvalDecisionId', '') !~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
    OR coalesce(projection->>'sourceIntentSha256', '') !~ '^[a-f0-9]{64}$'
    OR coalesce(projection->>'evidenceSha256', '') !~ '^[a-f0-9]{64}$'
    OR NOT EXISTS (
      SELECT 1 FROM pg_proc AS fn
      WHERE fn.oid = to_regprocedure('paige_trust.lock_cloud_source_dispatch_decision_v1(uuid,uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb)')
        AND fn.prokind = 'f' AND fn.provolatile = 'v' AND NOT fn.proretset AND fn.prorettype = 'timestamptz'::regtype
    ) THEN
    RETURN NULL;
  END IF;

  mapping := cloud_accounts.lock_source_work_identity_v1(
    native_tenant, native_requester, native_sponsor, projection->'destination');
  IF mapping IS NULL THEN RETURN NULL; END IF;

  -- The original Trust function must lock the current authoritative grant,
  -- match this mapping and the exact operation/attempt, and hold until commit.
  valid_until := paige_trust.lock_cloud_source_dispatch_decision_v1(
    native_tenant, native_requester, native_sponsor, operation_id, work_id, work_version, work_attempt,
    projection, mapping);
  IF (isfinite(valid_until) AND valid_until > clock_timestamp()) IS DISTINCT FROM true THEN
    RETURN NULL;
  END IF;
  RETURN valid_until;
END
$$;

REVOKE ALL ON FUNCTION cloud_accounts.lock_source_admission_dispatch_v1(
  uuid, uuid, uuid, uuid, uuid, bigint, integer, jsonb
) FROM PUBLIC, paige_cloud_account_runtime;

COMMIT;
