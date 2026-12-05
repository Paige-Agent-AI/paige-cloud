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
  version bigint NOT NULL CHECK (version > 0),
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$')
);

CREATE TABLE cloud_accounts.engineering_agent_admissions (
  connection_id uuid NOT NULL REFERENCES cloud_accounts.engineering_agent_connections,
  version bigint NOT NULL CHECK (version > 0),
  doctrine_version bigint NOT NULL CHECK (doctrine_version > 0),
  doctrine_digest text NOT NULL CHECK (doctrine_digest ~ '^[0-9a-f]{64}$'),
  evidence_id uuid NOT NULL UNIQUE,
  -- A new decision with no validity is an irreversible revocation at that version.
  valid_until timestamptz CHECK (isfinite(valid_until)),
  PRIMARY KEY (connection_id, version)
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
  ON cloud_accounts.engineering_agent_grants (connection_id, issued_at)
  WHERE connection_id IS NOT NULL;

REVOKE ALL ON cloud_accounts.engineering_agent_connections,
  cloud_accounts.engineering_agent_doctrine, cloud_accounts.engineering_agent_admissions,
  cloud_accounts.engineering_agent_assertions FROM PUBLIC, paige_cloud_account_runtime;

-- Only an independently authorized evidence publisher may be granted these
-- projection functions. Accounts has neither publisher nor table privileges.
CREATE FUNCTION cloud_accounts.project_engineering_agent_doctrine(policy_version bigint, policy_digest text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF policy_version IS NULL OR policy_version <= 0 OR policy_digest IS NULL
    OR policy_digest !~ '^[0-9a-f]{64}$' THEN RETURN false; END IF;
  INSERT INTO cloud_accounts.engineering_agent_doctrine AS d (singleton, version, digest)
    VALUES (true, policy_version, policy_digest)
  ON CONFLICT (singleton) DO UPDATE SET version = EXCLUDED.version, digest = EXCLUDED.digest
    WHERE d.version < EXCLUDED.version;
  RETURN FOUND OR EXISTS (
    SELECT 1 FROM cloud_accounts.engineering_agent_doctrine d
    WHERE d.version = policy_version AND d.digest = policy_digest
  );
END
$$;

CREATE FUNCTION cloud_accounts.project_engineering_agent_admission(
  connection uuid, decision_version bigint, policy_version bigint, policy_digest text,
  evidence uuid, approved_until timestamptz
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE latest cloud_accounts.engineering_agent_admissions%ROWTYPE;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' OR decision_version IS NULL
    OR decision_version <= 0 OR evidence IS NULL OR policy_version IS NULL OR policy_version <= 0
    OR policy_digest IS NULL OR policy_digest !~ '^[0-9a-f]{64}$'
    OR (approved_until IS NOT NULL AND NOT isfinite(approved_until))
    THEN RETURN false; END IF;
  PERFORM 1 FROM cloud_accounts.engineering_agent_connections c
    WHERE c.id = connection AND c.revoked_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  -- Only positive decisions need the current policy. A newer revocation must
  -- still take effect if its publisher observed an earlier policy version.
  IF approved_until IS NOT NULL THEN
    PERFORM 1 FROM cloud_accounts.engineering_agent_doctrine d
      WHERE d.version = policy_version AND d.digest = policy_digest FOR SHARE;
    IF NOT FOUND THEN RETURN false; END IF;
  END IF;

  SELECT * INTO latest FROM cloud_accounts.engineering_agent_admissions a
    WHERE a.connection_id = connection ORDER BY a.version DESC LIMIT 1;
  IF FOUND AND decision_version <= latest.version THEN
    RETURN decision_version = latest.version AND evidence = latest.evidence_id
      AND policy_version = latest.doctrine_version AND policy_digest = latest.doctrine_digest
      AND approved_until IS NOT DISTINCT FROM latest.valid_until;
  END IF;
  INSERT INTO cloud_accounts.engineering_agent_admissions
    (connection_id, version, doctrine_version, doctrine_digest, evidence_id, valid_until)
    VALUES (connection, decision_version, policy_version, policy_digest, evidence, approved_until)
    ON CONFLICT (evidence_id) DO NOTHING;
  RETURN FOUND;
END
$$;

REVOKE ALL ON FUNCTION cloud_accounts.project_engineering_agent_doctrine(bigint, text),
  cloud_accounts.project_engineering_agent_admission(uuid, bigint, bigint, text, uuid, timestamptz)
  FROM PUBLIC, paige_cloud_account_runtime;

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
  JOIN cloud_accounts.engineering_agent_doctrine d ON (a.doctrine_version, a.doctrine_digest) = (d.version, d.digest)
  WHERE a.connection_id = connection AND a.version = (
    SELECT max(p.version) FROM cloud_accounts.engineering_agent_admissions p WHERE p.connection_id = connection
  )
  FOR SHARE OF a, d;
  issued := clock_timestamp();
  IF admission_end IS NULL OR admission_end <= issued OR assertion_expires <= issued
    OR assertion_expires > issued + interval '2 minutes' THEN RETURN NULL; END IF;
  expires := LEAST(issued + interval '5 minutes', admission_end);

  IF (SELECT count(*) FROM cloud_accounts.engineering_agent_grants g
      WHERE g.connection_id = connection AND g.issued_at > issued - interval '5 minutes') >= 8 THEN RETURN NULL; END IF;
  DELETE FROM cloud_accounts.engineering_agent_assertions j
    WHERE j.connection_id = connection AND j.expires_at <= issued;
  INSERT INTO cloud_accounts.engineering_agent_assertions (connection_id, id, expires_at)
    VALUES (connection, assertion_id, assertion_expires) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN NULL; END IF;

  DELETE FROM cloud_accounts.engineering_agent_grants a WHERE a.connection_id = connection
    AND a.expires_at <= issued AND a.issued_at <= issued - interval '5 minutes';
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
      JOIN cloud_accounts.engineering_agent_doctrine d ON (d.version, d.digest) = (p.doctrine_version, p.doctrine_digest)
      WHERE c.id = a.connection_id AND c.sponsor = a.sponsor AND c.revoked_at IS NULL
        AND (c.organization_id, c.project_id, c.application_id, c.environment_id) = (org, project, app, environment)
        AND p.evidence_id = a.admission_evidence_id AND p.valid_until > clock_timestamp()
        AND p.version = (SELECT max(q.version) FROM cloud_accounts.engineering_agent_admissions q WHERE q.connection_id = c.id)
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
