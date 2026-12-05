BEGIN;

-- Credentials continue to use the original Accounts grant and catalog authority.
-- The connection is the owner's durable authorization for one registered client.
CREATE TABLE cloud_accounts.engineering_agent_connections (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  project_id text NOT NULL,
  application_id text NOT NULL,
  environment_id text NOT NULL,
  sponsor uuid NOT NULL,
  public_key text NOT NULL CHECK (public_key ~ '^[A-Za-z0-9_-]{43}$'),
  accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz,
  CHECK (id <> sponsor),
  FOREIGN KEY (organization_id, project_id, application_id, environment_id)
    REFERENCES cloud_accounts.registry_targets,
  FOREIGN KEY (organization_id, sponsor) REFERENCES cloud_accounts.memberships
);

-- A restricted projection of current Trust and Evals evidence. The Accounts
-- runtime can consume this evidence but cannot attest admission or change policy.
CREATE TABLE cloud_accounts.engineering_agent_doctrine (
  singleton boolean PRIMARY KEY CHECK (singleton),
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$')
);

CREATE TABLE cloud_accounts.engineering_agent_admissions (
  connection_id uuid PRIMARY KEY REFERENCES cloud_accounts.engineering_agent_connections,
  doctrine_digest text NOT NULL CHECK (doctrine_digest ~ '^[0-9a-f]{64}$'),
  evidence_id uuid NOT NULL UNIQUE,
  valid_until timestamptz NOT NULL CHECK (isfinite(valid_until)),
  revoked_at timestamptz
);

CREATE TABLE cloud_accounts.engineering_agent_assertions (
  connection_id uuid NOT NULL REFERENCES cloud_accounts.engineering_agent_connections,
  id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (connection_id, id)
);

ALTER TABLE cloud_accounts.engineering_agent_grants
  ADD COLUMN connection_id uuid REFERENCES cloud_accounts.engineering_agent_connections,
  ADD COLUMN admission_evidence_id uuid,
  ADD CHECK ((connection_id IS NULL) = (admission_evidence_id IS NULL));

CREATE INDEX engineering_agent_connections_sponsor
  ON cloud_accounts.engineering_agent_connections (organization_id, sponsor, project_id)
  WHERE revoked_at IS NULL;
CREATE INDEX engineering_agent_renewed_grants
  ON cloud_accounts.engineering_agent_grants (connection_id, expires_at)
  WHERE connection_id IS NOT NULL;

REVOKE ALL ON cloud_accounts.engineering_agent_connections,
  cloud_accounts.engineering_agent_doctrine, cloud_accounts.engineering_agent_admissions,
  cloud_accounts.engineering_agent_assertions FROM PUBLIC, paige_cloud_account_runtime;

CREATE FUNCTION cloud_accounts.accept_engineering_agent_connection(
  actor uuid, org uuid, project text, app text, environment text, connection uuid, client_key text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT cloud_accounts.is_engineering_agent_sponsor(actor, org, project) OR NOT EXISTS (
    SELECT 1 FROM cloud_accounts.registry_targets t
    WHERE (t.organization_id, t.project_id, t.application_id, t.environment_id) = (org, project, app, environment)
  ) THEN RETURN false; END IF;
  IF connection IS NULL OR connection = actor OR client_key IS NULL OR client_key !~ '^[A-Za-z0-9_-]{43}$' THEN
    RETURN false;
  END IF;

  INSERT INTO cloud_accounts.engineering_agent_connections
    (id, organization_id, project_id, application_id, environment_id, sponsor, public_key)
    VALUES (connection, org, project, app, environment, actor, client_key)
    ON CONFLICT (id) DO NOTHING;
  RETURN FOUND OR EXISTS (
    SELECT 1 FROM cloud_accounts.engineering_agent_connections c
    WHERE c.id = connection AND c.sponsor = actor AND c.public_key = client_key AND c.revoked_at IS NULL
      AND (c.organization_id, c.project_id, c.application_id, c.environment_id) = (org, project, app, environment)
  );
END
$$;

CREATE FUNCTION cloud_accounts.revoke_engineering_agent_connection(
  actor uuid, org uuid, project text, app text, environment text, connection uuid
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT cloud_accounts.is_engineering_agent_sponsor(actor, org, project) THEN RETURN false; END IF;
  UPDATE cloud_accounts.engineering_agent_connections c SET revoked_at = COALESCE(c.revoked_at, clock_timestamp())
  WHERE c.id = connection
    AND (c.organization_id, c.project_id, c.application_id, c.environment_id) = (org, project, app, environment);
  RETURN FOUND;
END
$$;

CREATE FUNCTION cloud_accounts.read_engineering_agent_connection_key(
  org uuid, project text, app text, environment text, connection uuid
) RETURNS text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT c.public_key FROM cloud_accounts.engineering_agent_connections c
  WHERE c.id = connection AND c.revoked_at IS NULL
    AND (c.organization_id, c.project_id, c.application_id, c.environment_id) = (org, project, app, environment)
$$;

CREATE FUNCTION cloud_accounts.renew_engineering_agent(
  org uuid, project text, app text, environment text, connection uuid, client_key text,
  assertion_id uuid, assertion_expires timestamptz, grant_id uuid, digest text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE owner_id uuid;
DECLARE admission_end timestamptz;
DECLARE admission_evidence uuid;
DECLARE issued timestamptz;
DECLARE expires timestamptz;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Engineering Agent renewal requires read committed isolation';
  END IF;
  IF assertion_id IS NULL OR assertion_expires IS NULL OR grant_id IS NULL OR digest IS NULL
    OR digest !~ '^[0-9a-f]{64}$' THEN RETURN NULL; END IF;

  SELECT c.sponsor INTO owner_id FROM cloud_accounts.engineering_agent_connections c
  WHERE c.id = connection
    AND (c.organization_id, c.project_id, c.application_id, c.environment_id) = (org, project, app, environment);
  IF NOT FOUND OR owner_id = grant_id OR NOT cloud_accounts.is_engineering_agent_sponsor(owner_id, org, project)
    THEN RETURN NULL; END IF;

  -- Lock in sponsor, connection, then admission order. A committed revocation
  -- stops renewal and invalidates already issued credentials at the catalog.
  PERFORM 1 FROM cloud_accounts.engineering_agent_connections c
  WHERE c.id = connection AND c.revoked_at IS NULL AND c.public_key = client_key FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT a.valid_until, a.evidence_id INTO admission_end, admission_evidence
  FROM cloud_accounts.engineering_agent_admissions a
  JOIN cloud_accounts.engineering_agent_doctrine d ON a.doctrine_digest = d.digest
  WHERE a.connection_id = connection AND a.revoked_at IS NULL
  FOR SHARE OF a, d;
  issued := clock_timestamp();
  IF admission_end IS NULL OR admission_end <= issued OR assertion_expires <= issued
    OR assertion_expires > issued + interval '2 minutes' THEN RETURN NULL; END IF;
  expires := LEAST(issued + interval '5 minutes', admission_end);

  IF (SELECT count(*) FROM cloud_accounts.engineering_agent_assertions j
      WHERE j.connection_id = connection AND j.expires_at > issued) >= 8 THEN RETURN NULL; END IF;
  DELETE FROM cloud_accounts.engineering_agent_assertions j
    WHERE j.connection_id = connection AND j.expires_at <= issued;
  INSERT INTO cloud_accounts.engineering_agent_assertions (connection_id, id, expires_at)
    VALUES (connection, assertion_id, assertion_expires) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN NULL; END IF;

  DELETE FROM cloud_accounts.engineering_agent_grants a WHERE a.connection_id = connection AND a.expires_at <= issued;
  INSERT INTO cloud_accounts.engineering_agent_grants
    (id, organization_id, project_id, application_id, environment_id, sponsor, credential_sha256,
     issued_at, expires_at, connection_id, admission_evidence_id)
    VALUES (grant_id, org, project, app, environment, owner_id, digest, issued, expires, connection, admission_evidence);
  RETURN jsonb_build_object('id', grant_id, 'issuedAt', issued, 'expiresAt', expires);
EXCEPTION WHEN unique_violation THEN
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION cloud_accounts.read_engineering_agent_authority(
  org uuid, project text, app text, environment text, grant_id uuid, digest text
) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('id', a.id, 'sponsor', a.sponsor, 'expiresAt', a.expires_at)
  FROM cloud_accounts.engineering_agent_grants a
  JOIN cloud_accounts.registry_grants g
    ON (g.organization_id, g.project_id, g.account_id) = (a.organization_id, a.project_id, a.sponsor)
  JOIN cloud_accounts.memberships m ON (m.organization_id, m.account_id) = (a.organization_id, a.sponsor)
  WHERE a.id = grant_id AND a.credential_sha256 = digest AND a.revoked_at IS NULL
    AND a.expires_at > clock_timestamp() AND g.role = 'owner' AND m.revoked_at IS NULL
    AND (a.organization_id, a.project_id, a.application_id, a.environment_id) = (org, project, app, environment)
    AND (a.connection_id IS NULL OR EXISTS (
      SELECT 1 FROM cloud_accounts.engineering_agent_connections c
      JOIN cloud_accounts.engineering_agent_admissions p ON p.connection_id = c.id
      JOIN cloud_accounts.engineering_agent_doctrine d ON d.digest = p.doctrine_digest
      WHERE c.id = a.connection_id AND c.sponsor = a.sponsor AND c.revoked_at IS NULL
        AND (c.organization_id, c.project_id, c.application_id, c.environment_id) = (org, project, app, environment)
        AND p.evidence_id = a.admission_evidence_id AND p.revoked_at IS NULL AND p.valid_until > clock_timestamp()
    ))
$$;

CREATE OR REPLACE FUNCTION cloud_accounts.revoke_agents_on_sponsor_loss()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'memberships' THEN
    IF OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL THEN
      UPDATE cloud_accounts.engineering_agent_connections c SET revoked_at = clock_timestamp()
      WHERE (c.organization_id, c.sponsor) = (OLD.organization_id, OLD.account_id) AND c.revoked_at IS NULL;
      UPDATE cloud_accounts.engineering_agent_grants a SET revoked_at = clock_timestamp()
      WHERE (a.organization_id, a.sponsor) = (OLD.organization_id, OLD.account_id) AND a.revoked_at IS NULL;
    END IF;
  ELSIF OLD.role = 'owner' AND (TG_OP = 'DELETE' OR NEW.role <> 'owner') THEN
    UPDATE cloud_accounts.engineering_agent_connections c SET revoked_at = clock_timestamp()
    WHERE (c.organization_id, c.project_id, c.sponsor) = (OLD.organization_id, OLD.project_id, OLD.account_id)
      AND c.revoked_at IS NULL;
    UPDATE cloud_accounts.engineering_agent_grants a SET revoked_at = clock_timestamp()
    WHERE (a.organization_id, a.project_id, a.sponsor) = (OLD.organization_id, OLD.project_id, OLD.account_id)
      AND a.revoked_at IS NULL;
  END IF;
  RETURN NULL;
END
$$;

-- The established preview quota excludes background credential renewal.
CREATE OR REPLACE FUNCTION cloud_accounts.issue_engineering_agent(
  actor uuid, org uuid, project text, app text, environment text, grant_id uuid, digest text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE issued timestamptz;
DECLARE expires timestamptz;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Engineering Agent issuance requires read committed isolation';
  END IF;
  IF NOT cloud_accounts.is_engineering_agent_sponsor(actor, org, project) THEN RETURN NULL; END IF;
  PERFORM 1 FROM cloud_accounts.registry_targets t
    WHERE (t.organization_id, t.project_id, t.application_id, t.environment_id) = (org, project, app, environment)
    FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF grant_id IS NULL OR grant_id = actor OR digest IS NULL OR digest !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('error', 'invalid_grant');
  END IF;
  IF EXISTS(SELECT 1 FROM cloud_accounts.engineering_agent_grants a WHERE a.id = grant_id
      AND (a.organization_id, a.project_id, a.application_id, a.environment_id) = (org, project, app, environment)) THEN
    RETURN jsonb_build_object('error', 'agent_grant_conflict');
  END IF;

  issued := clock_timestamp();
  expires := issued + interval '1 hour';
  IF (SELECT count(*) FROM cloud_accounts.engineering_agent_grants a
      WHERE (a.organization_id, a.project_id, a.application_id, a.environment_id) = (org, project, app, environment)
        AND a.connection_id IS NULL AND a.issued_at > issued - interval '1 hour') >= 16 THEN
    RETURN jsonb_build_object('error', 'agent_issuance_limited');
  END IF;
  INSERT INTO cloud_accounts.engineering_agent_grants
    (id, organization_id, project_id, application_id, environment_id, sponsor, credential_sha256, issued_at, expires_at)
    VALUES (grant_id, org, project, app, environment, actor, digest, issued, expires);
  RETURN jsonb_build_object('id', grant_id, 'issuedAt', issued, 'expiresAt', expires);
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('error', 'agent_grant_conflict');
END
$$;

-- The released preview UI lists temporary grants. Connection identity and
-- replacement credentials are managed by the separate owner connection flow.
CREATE OR REPLACE FUNCTION cloud_accounts.list_engineering_agents(actor uuid, org uuid, project text, app text, environment text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT cloud_accounts.is_engineering_agent_sponsor(actor, org, project) OR NOT EXISTS (
    SELECT 1 FROM cloud_accounts.registry_targets t
    WHERE (t.organization_id, t.project_id, t.application_id, t.environment_id) = (org, project, app, environment)
  ) THEN RETURN NULL; END IF;
  RETURN (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', a.id, 'issuedAt', a.issued_at,
      'expiresAt', a.expires_at, 'revokedAt', a.revoked_at) ORDER BY a.issued_at DESC, a.id), '[]'::jsonb)
    FROM (
      SELECT g.id, g.issued_at, g.expires_at, g.revoked_at FROM cloud_accounts.engineering_agent_grants g
      WHERE (g.organization_id, g.project_id, g.application_id, g.environment_id) = (org, project, app, environment)
        AND g.connection_id IS NULL
      ORDER BY (g.revoked_at IS NULL AND g.expires_at > statement_timestamp()) DESC, g.issued_at DESC, g.id
      LIMIT 32
    ) a
  );
END
$$;

REVOKE ALL ON FUNCTION
  cloud_accounts.accept_engineering_agent_connection(uuid, uuid, text, text, text, uuid, text),
  cloud_accounts.revoke_engineering_agent_connection(uuid, uuid, text, text, text, uuid),
  cloud_accounts.read_engineering_agent_connection_key(uuid, text, text, text, uuid),
  cloud_accounts.renew_engineering_agent(uuid, text, text, text, uuid, text, uuid, timestamptz, uuid, text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  cloud_accounts.accept_engineering_agent_connection(uuid, uuid, text, text, text, uuid, text),
  cloud_accounts.revoke_engineering_agent_connection(uuid, uuid, text, text, text, uuid),
  cloud_accounts.read_engineering_agent_connection_key(uuid, text, text, text, uuid),
  cloud_accounts.renew_engineering_agent(uuid, text, text, text, uuid, text, uuid, timestamptz, uuid, text)
  TO paige_cloud_account_runtime;

COMMIT;
