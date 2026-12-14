-- Qualification source for the original Accounts owner, without a migration
-- slot. Admission writes belong to domain verification, not the Console login.
BEGIN;

DO $$
BEGIN
  IF current_user <> 'paige_cloud_accounts_owner' OR pg_is_in_recovery() THEN
    RAISE EXCEPTION 'The original Accounts primary owner is required';
  END IF;
END
$$;

CREATE TABLE cloud_accounts.managed_dns_bindings (
  organization_id uuid NOT NULL,
  project_id text NOT NULL,
  application_id text NOT NULL,
  environment_id text NOT NULL,
  domain text NOT NULL CHECK (length(domain) <= 254 AND domain ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+\.$'),
  mode text NOT NULL CHECK (mode IN ('managed', 'external')),
  provider_zone_id text UNIQUE,
  revision uuid NOT NULL DEFAULT gen_random_uuid(),
  verified_at timestamptz,
  authority_digest text CHECK (authority_digest ~ '^[a-f0-9]{64}$'),
  revoked_at timestamptz,
  PRIMARY KEY (organization_id, project_id, application_id, environment_id),
  UNIQUE (domain),
  FOREIGN KEY (organization_id, project_id, application_id, environment_id) REFERENCES cloud_accounts.registry_targets,
  CHECK ((mode = 'managed' AND provider_zone_id IS NOT NULL AND provider_zone_id ~ '^[A-Z0-9]{5,32}$') OR
         (mode = 'external' AND provider_zone_id IS NULL)),
  CHECK ((verified_at IS NULL) = (authority_digest IS NULL)),
  CHECK (domain <> 'paigecloud.tech.' AND right(domain, length('.paigecloud.tech.')) <> '.paigecloud.tech.')
);

ALTER TABLE cloud_accounts.managed_dns_bindings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE cloud_accounts.managed_dns_bindings FROM PUBLIC, paige_cloud_account_runtime;

CREATE TABLE cloud_accounts.managed_dns_pending_changes (
  zone_id text NOT NULL REFERENCES cloud_accounts.managed_dns_bindings(provider_zone_id),
  record_name text NOT NULL CHECK (length(record_name) <= 254),
  record_type text NOT NULL CHECK (record_type IN ('A', 'AAAA', 'CNAME', 'TXT')),
  reservation uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  next_version text CHECK (next_version ~ '^[a-f0-9]{64}$'),
  accepted_change text CHECK (accepted_change ~ '^/change/[A-Z0-9]{5,64}$'),
  reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (zone_id, record_name, record_type)
);

ALTER TABLE cloud_accounts.managed_dns_pending_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE cloud_accounts.managed_dns_pending_changes FROM PUBLIC, paige_cloud_account_runtime;

CREATE FUNCTION cloud_accounts.read_managed_dns_binding(
  _actor uuid, _organization uuid, _project text, _application text, _environment text
) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object('actor', _actor, 'scope', jsonb_build_object('organization', _organization,
    'project', _project, 'application', _application, 'environment', _environment), 'domain', binding.domain,
    'mode', binding.mode, 'revision', binding.revision, 'providerZone', binding.provider_zone_id,
    'verified', true, 'canWrite', grant_row.role = 'owner' AND binding.mode = 'managed')
  FROM cloud_accounts.managed_dns_bindings binding
  JOIN cloud_accounts.registry_grants grant_row
    ON (grant_row.organization_id, grant_row.project_id, grant_row.account_id) = (_organization, _project, _actor)
  JOIN cloud_accounts.memberships member
    ON (member.organization_id, member.account_id) = (_organization, _actor) AND member.revoked_at IS NULL
  WHERE (binding.organization_id, binding.project_id, binding.application_id, binding.environment_id) =
    (_organization, _project, _application, _environment)
    AND binding.verified_at IS NOT NULL AND binding.verified_at <= statement_timestamp() AND binding.revoked_at IS NULL
$$;

CREATE FUNCTION cloud_accounts.reserve_managed_dns_change(
  _actor uuid, _organization uuid, _project text, _application text, _environment text,
  _revision uuid, _name text, _type text, _before text, _next text
) RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  zone text;
  reservation_id uuid;
BEGIN
  IF _name IS NULL OR length(_name) > 254 OR _name !~ '^[a-z0-9_-]+(\.[a-z0-9_-]+)+\.$' OR
     _type IS NULL OR _type NOT IN ('A', 'AAAA', 'CNAME', 'TXT') OR
     (_before IS NOT NULL AND _before !~ '^[a-f0-9]{64}$') OR
     (_next IS NOT NULL AND _next !~ '^[a-f0-9]{64}$') OR _before IS NOT DISTINCT FROM _next THEN
    RETURN NULL;
  END IF;

  SELECT binding.provider_zone_id INTO zone
  FROM cloud_accounts.managed_dns_bindings binding
  JOIN cloud_accounts.registry_grants grant_row
    ON (grant_row.organization_id, grant_row.project_id, grant_row.account_id) = (_organization, _project, _actor)
    AND grant_row.role = 'owner'
  JOIN cloud_accounts.memberships member
    ON (member.organization_id, member.account_id) = (_organization, _actor) AND member.revoked_at IS NULL
  WHERE (binding.organization_id, binding.project_id, binding.application_id, binding.environment_id) =
    (_organization, _project, _application, _environment)
    AND binding.verified_at <= clock_timestamp() AND binding.revoked_at IS NULL AND binding.mode = 'managed'
    AND binding.revision = _revision
    AND ((_name = binding.domain AND _type <> 'CNAME') OR
         right(_name, length(binding.domain) + 1) = '.' || binding.domain)
  FOR SHARE OF binding, grant_row, member;
  IF zone IS NULL THEN RETURN NULL; END IF;

  INSERT INTO cloud_accounts.managed_dns_pending_changes AS pending (zone_id, record_name, record_type, next_version)
    VALUES (zone, _name, _type, _next)
    ON CONFLICT (zone_id, record_name, record_type) DO UPDATE
    SET reservation = excluded.reservation, next_version = excluded.next_version,
      accepted_change = NULL, reserved_at = excluded.reserved_at
    WHERE pending.accepted_change IS NOT NULL AND pending.next_version IS NOT DISTINCT FROM _before
    RETURNING reservation INTO reservation_id;
  RETURN reservation_id;
END
$$;

CREATE FUNCTION cloud_accounts.record_managed_dns_provider_result(_reservation uuid, _change text)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF _change IS NULL THEN
    -- A confirmed provider rejection permits a new attempt on a fresh read.
    DELETE FROM cloud_accounts.managed_dns_pending_changes WHERE reservation = _reservation AND accepted_change IS NULL;
  ELSE
    IF _change !~ '^/change/[A-Z0-9]{5,64}$' THEN RETURN false; END IF;
    UPDATE cloud_accounts.managed_dns_pending_changes SET accepted_change = _change
    WHERE reservation = _reservation AND accepted_change IS NULL;
  END IF;
  RETURN FOUND;
END
$$;

REVOKE ALL ON FUNCTION cloud_accounts.read_managed_dns_binding(uuid, uuid, text, text, text)
  FROM PUBLIC, paige_cloud_account_runtime;
GRANT EXECUTE ON FUNCTION cloud_accounts.read_managed_dns_binding(uuid, uuid, text, text, text)
  TO paige_cloud_account_runtime;
REVOKE ALL ON FUNCTION cloud_accounts.reserve_managed_dns_change(uuid, uuid, text, text, text, uuid, text, text, text, text),
  cloud_accounts.record_managed_dns_provider_result(uuid, text) FROM PUBLIC, paige_cloud_account_runtime;
GRANT EXECUTE ON FUNCTION cloud_accounts.reserve_managed_dns_change(uuid, uuid, text, text, text, uuid, text, text, text, text),
  cloud_accounts.record_managed_dns_provider_result(uuid, text) TO paige_cloud_account_runtime;

DO $$
BEGIN
  IF EXISTS (
    SELECT FROM pg_class relation, LATERAL aclexplode(COALESCE(relation.relacl, acldefault('r', relation.relowner))) grant_row
    WHERE relation.oid IN ('cloud_accounts.managed_dns_bindings'::regclass, 'cloud_accounts.managed_dns_pending_changes'::regclass)
      AND grant_row.grantee <> relation.relowner
  ) OR EXISTS (
    SELECT FROM pg_proc routine, LATERAL aclexplode(COALESCE(routine.proacl, acldefault('f', routine.proowner))) grant_row
    WHERE routine.oid IN ('cloud_accounts.read_managed_dns_binding(uuid,uuid,text,text,text)'::regprocedure,
      'cloud_accounts.reserve_managed_dns_change(uuid,uuid,text,text,text,uuid,text,text,text,text)'::regprocedure,
      'cloud_accounts.record_managed_dns_provider_result(uuid,text)'::regprocedure)
      AND grant_row.grantee <> routine.proowner
      AND (grant_row.grantee <> 'paige_cloud_account_runtime'::regrole OR grant_row.is_grantable)
  ) THEN
    RAISE EXCEPTION 'Unexpected managed DNS binding grant';
  END IF;
END
$$;

COMMIT;
