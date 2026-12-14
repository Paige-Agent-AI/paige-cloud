-- Add HTTPS readback to the existing environment DNS binding.
BEGIN;

DO $$
BEGIN
  IF current_user <> 'paige_cloud_accounts_owner' OR pg_is_in_recovery() THEN
    RAISE EXCEPTION 'The original Accounts primary owner is required';
  END IF;
END
$$;

ALTER TABLE cloud_accounts.managed_dns_bindings
  ADD COLUMN certificate_id uuid UNIQUE,
  ADD COLUMN edge_distribution_id text UNIQUE,
  ADD CONSTRAINT managed_https_production_binding CHECK (
    (certificate_id IS NULL AND edge_distribution_id IS NULL) OR
    (environment_id = 'production' AND certificate_id IS NOT NULL
      AND edge_distribution_id IS NOT NULL AND edge_distribution_id ~ '^[A-Z0-9]{5,32}$')
  );

CREATE FUNCTION cloud_accounts.read_managed_https_binding(
  _actor uuid, _organization uuid, _project text, _application text, _environment text
) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object('actor', _actor,
    'scope', jsonb_build_object('organization', _organization, 'project', _project,
      'application', _application, 'environment', _environment),
    'hostname', binding.domain, 'revision', binding.revision,
    'certificateId', binding.certificate_id, 'distributionId', binding.edge_distribution_id)
  FROM cloud_accounts.managed_dns_bindings binding
  JOIN cloud_accounts.registry_grants grant_row
    ON (grant_row.organization_id, grant_row.project_id, grant_row.account_id) = (_organization, _project, _actor)
  JOIN cloud_accounts.memberships member
    ON (member.organization_id, member.account_id) = (_organization, _actor) AND member.revoked_at IS NULL
  WHERE (binding.organization_id, binding.project_id, binding.application_id, binding.environment_id) =
    (_organization, _project, _application, _environment)
    AND _environment = 'production' AND binding.revoked_at IS NULL
    AND binding.certificate_id IS NOT NULL AND binding.edge_distribution_id IS NOT NULL
    AND (grant_row.role = 'owner' OR binding.verified_at <= statement_timestamp())
$$;

REVOKE ALL ON FUNCTION cloud_accounts.read_managed_https_binding(uuid, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cloud_accounts.read_managed_https_binding(uuid, uuid, text, text, text)
  TO paige_cloud_account_runtime;

DO $$
BEGIN
  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS a
    WHERE p.oid = 'cloud_accounts.read_managed_https_binding(uuid,uuid,text,text,text)'::regprocedure
      AND (a.grantee NOT IN (p.proowner, 'paige_cloud_account_runtime'::regrole::oid)
        OR (a.grantee <> p.proowner AND a.is_grantable))
  ) THEN
    RAISE EXCEPTION 'Unexpected HTTPS read access';
  END IF;
END
$$;

COMMIT;
