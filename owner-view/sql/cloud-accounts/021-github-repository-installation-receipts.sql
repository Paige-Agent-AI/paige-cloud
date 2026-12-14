BEGIN;

-- This records verified GitHub consent. Repository binding, standing deployment
-- approval, and release remain separate operations in their existing owners.
CREATE TABLE cloud_accounts.github_repository_installation_receipts (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  project_id text NOT NULL,
  application_id text NOT NULL,
  environment_id text NOT NULL,
  requester uuid NOT NULL REFERENCES cloud_accounts.accounts(id),
  installation_id text NOT NULL CHECK (installation_id ~ '^[1-9][0-9]{0,19}$'),
  repository_id text NOT NULL CHECK (repository_id ~ '^[1-9][0-9]{0,19}$'),
  repository text NOT NULL CHECK (repository ~ '^[a-z0-9][a-z0-9-]{0,38}/[a-z0-9_.-]{1,100}$'),
  github_user_id text NOT NULL CHECK (github_user_id ~ '^[1-9][0-9]{0,19}$'),
  registration_witness text NOT NULL CHECK (registration_witness ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (recorded_at < expires_at),
  FOREIGN KEY (organization_id, project_id, application_id, environment_id)
    REFERENCES cloud_accounts.registry_targets
);

REVOKE ALL ON cloud_accounts.github_repository_installation_receipts
  FROM PUBLIC, paige_cloud_account_runtime, paige_cloud_source_preparation_reader;

CREATE FUNCTION cloud_accounts.read_github_repository_installation_scope_v1(
  actor uuid, org uuid, project text, app text, environment text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  membership_version text;
  grant_version text;
  app_version text;
  target_version text;
  registered_source text;
  repository_count bigint;
  registered_id text;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' OR environment IS DISTINCT FROM 'preview' THEN
    RETURN NULL;
  END IF;
  SELECT m.xmin::text, g.xmin::text INTO membership_version, grant_version
    FROM cloud_accounts.registry_grants g
    JOIN cloud_accounts.memberships m
      ON (m.organization_id, m.account_id) = (g.organization_id, g.account_id)
    WHERE (g.organization_id, g.project_id, g.account_id) = (org, project, actor)
      AND g.role = 'owner' AND m.revoked_at IS NULL
    FOR SHARE OF g, m;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT lower(a.source_repository), a.xmin::text, t.xmin::text INTO registered_source, app_version, target_version
    FROM cloud_accounts.registry_targets t
    JOIN cloud_accounts.registry_applications a
      ON (a.organization_id, a.project_id, a.id) = (t.organization_id, t.project_id, t.application_id)
    WHERE (t.organization_id, t.project_id, t.application_id, t.environment_id) = (org, project, app, environment)
    FOR SHARE OF t, a;
  IF NOT FOUND OR registered_source IS NULL THEN RETURN NULL; END IF;

  -- The target lock fences additions through the original binding writer in 013.
  SELECT count(DISTINCT b.repository_id), min(b.repository_id) INTO repository_count, registered_id
    FROM cloud_accounts.repository_bindings b
    WHERE (b.organization_id, b.project_id, b.application_id, b.environment_id) = (org, project, app, environment)
      AND lower(b.repository) = registered_source;
  IF repository_count > 1 THEN RETURN NULL; END IF;

  -- Same-primary row versions fence one short consent callback. They are never a standing grant generation.
  RETURN jsonb_build_object('repository', registered_source, 'repositoryId', registered_id,
    'witness', encode(sha256(convert_to(jsonb_build_array(actor, org, project, app, environment,
      registered_source, registered_id, membership_version, grant_version, app_version, target_version)::text, 'UTF8')), 'hex'));
END
$$;

CREATE FUNCTION cloud_accounts.record_github_repository_installation_v1(
  operation_id uuid, actor uuid, org uuid, project text, app text, environment text,
  installation text, source_id text, source_name text, github_actor text, expected_witness text, deadline timestamptz
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  registration jsonb;
  receipt cloud_accounts.github_repository_installation_receipts%ROWTYPE;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RETURN jsonb_build_object('error', 'unsupported_transaction_isolation');
  END IF;

  IF num_nonnulls(operation_id, actor, org, project, app, environment, installation,
                  source_id, source_name, github_actor, expected_witness, deadline) <> 12
     OR installation !~ '^[1-9][0-9]{0,19}$' OR source_id !~ '^[1-9][0-9]{0,19}$'
     OR github_actor !~ '^[1-9][0-9]{0,19}$'
     OR source_name !~ '^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}/[a-zA-Z0-9_.-]{1,100}$'
     OR expected_witness !~ '^[a-f0-9]{64}$' OR NOT isfinite(deadline) THEN
    RETURN jsonb_build_object('error', 'invalid_github_installation_receipt');
  END IF;

  IF deadline <= clock_timestamp() OR deadline > clock_timestamp() + interval '10 minutes' THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('cloud-github-installation-receipt:' || operation_id, 0));
  registration := cloud_accounts.read_github_repository_installation_scope_v1(actor, org, project, app, environment);
  IF registration->>'witness' IS DISTINCT FROM expected_witness
     OR registration->>'repository' IS DISTINCT FROM lower(source_name)
     OR COALESCE(registration->>'repositoryId', source_id) <> source_id THEN RETURN NULL; END IF;

  INSERT INTO cloud_accounts.github_repository_installation_receipts (
    id, organization_id, project_id, application_id, environment_id, requester,
    installation_id, repository_id, repository, github_user_id, registration_witness, expires_at, recorded_at
  ) SELECT operation_id, org, project, app, environment, actor,
    installation, source_id, lower(source_name), github_actor, expected_witness, deadline, stamp.recorded_at
    FROM (SELECT clock_timestamp() AS recorded_at) stamp WHERE stamp.recorded_at < deadline
  ON CONFLICT (id) DO NOTHING
  RETURNING * INTO receipt;

  IF FOUND THEN
    RETURN jsonb_build_object('operationId', receipt.id, 'recordedAt', receipt.recorded_at, 'replayed', false);
  END IF;
  IF clock_timestamp() >= deadline THEN RETURN NULL; END IF;

  SELECT * INTO receipt FROM cloud_accounts.github_repository_installation_receipts r WHERE r.id = operation_id;
  IF NOT FOUND OR
     (receipt.organization_id, receipt.project_id, receipt.application_id, receipt.environment_id, receipt.requester,
      receipt.installation_id, receipt.repository_id, receipt.repository, receipt.github_user_id,
      receipt.registration_witness, receipt.expires_at)
     IS DISTINCT FROM (org, project, app, environment, actor, installation, source_id, lower(source_name), github_actor,
       expected_witness, deadline) THEN
    RETURN jsonb_build_object('error', 'github_installation_operation_conflict');
  END IF;

  RETURN jsonb_build_object('operationId', receipt.id, 'recordedAt', receipt.recorded_at, 'replayed', true);
END
$$;

CREATE FUNCTION cloud_accounts.read_github_repository_installation_v1(
  operation_id uuid, actor uuid, org uuid, project text, app text, environment text,
  installation text, expected_witness text, deadline timestamptz
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE registration jsonb;
BEGIN
  IF expected_witness IS NULL OR deadline IS NULL OR deadline <= clock_timestamp() THEN RETURN NULL; END IF;
  registration := cloud_accounts.read_github_repository_installation_scope_v1(actor, org, project, app, environment);
  IF registration->>'witness' IS DISTINCT FROM expected_witness OR deadline <= clock_timestamp() THEN RETURN NULL; END IF;
  RETURN (
    SELECT jsonb_build_object('operationId', r.id, 'installationId', r.installation_id,
      'repositoryId', r.repository_id, 'repository', r.repository, 'recordedAt', r.recorded_at)
    FROM cloud_accounts.github_repository_installation_receipts r
    WHERE (r.id, r.requester, r.organization_id, r.project_id, r.application_id, r.environment_id,
           r.installation_id, r.registration_witness, r.expires_at)
      = (operation_id, actor, org, project, app, environment, installation, expected_witness, deadline)
  );
END
$$;

REVOKE ALL ON FUNCTION
  cloud_accounts.read_github_repository_installation_scope_v1(uuid, uuid, text, text, text),
  cloud_accounts.record_github_repository_installation_v1(uuid, uuid, uuid, text, text, text, text, text, text, text, text, timestamptz),
  cloud_accounts.read_github_repository_installation_v1(uuid, uuid, uuid, text, text, text, text, text, timestamptz)
FROM PUBLIC, paige_cloud_account_runtime, paige_cloud_source_preparation_reader;

DO $receipt_acl$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_class c, LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a
    WHERE c.oid = 'cloud_accounts.github_repository_installation_receipts'::regclass AND a.grantee <> c.relowner
  ) OR EXISTS (
    SELECT 1 FROM pg_proc p, LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
    WHERE p.oid IN (
      'cloud_accounts.read_github_repository_installation_scope_v1(uuid,uuid,text,text,text)'::regprocedure,
      'cloud_accounts.record_github_repository_installation_v1(uuid,uuid,uuid,text,text,text,text,text,text,text,text,timestamptz)'::regprocedure,
      'cloud_accounts.read_github_repository_installation_v1(uuid,uuid,uuid,text,text,text,text,text,timestamptz)'::regprocedure
    ) AND a.grantee <> p.proowner
  ) THEN
    RAISE EXCEPTION 'GitHub installation receipts require owner-only privileges';
  END IF;
END
$receipt_acl$;

COMMIT;
