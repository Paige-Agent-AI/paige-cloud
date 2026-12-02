BEGIN;

CREATE TABLE cloud_accounts.engineering_agent_grants (
  id uuid NOT NULL,
  organization_id uuid NOT NULL,
  project_id text NOT NULL,
  application_id text NOT NULL,
  environment_id text NOT NULL,
  sponsor uuid NOT NULL,
  credential_sha256 text NOT NULL CHECK (credential_sha256 ~ '^[0-9a-f]{64}$'),
  issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_by uuid REFERENCES cloud_accounts.accounts,
  PRIMARY KEY (organization_id, project_id, application_id, environment_id, id),
  FOREIGN KEY (organization_id, project_id, application_id, environment_id)
    REFERENCES cloud_accounts.registry_targets,
  FOREIGN KEY (organization_id, sponsor) REFERENCES cloud_accounts.memberships,
  CHECK (expires_at > issued_at),
  CHECK (id <> sponsor)
);

CREATE INDEX engineering_agent_grants_by_environment
  ON cloud_accounts.engineering_agent_grants (organization_id, project_id, application_id, environment_id, issued_at DESC);
CREATE INDEX engineering_agent_grants_by_sponsor
  ON cloud_accounts.engineering_agent_grants (organization_id, sponsor, project_id)
  WHERE revoked_at IS NULL;

REVOKE ALL ON cloud_accounts.engineering_agent_grants FROM PUBLIC, paige_cloud_account_runtime;

CREATE FUNCTION cloud_accounts.is_engineering_agent_sponsor(actor uuid, org uuid, project text)
RETURNS boolean
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM cloud_accounts.registry_grants g JOIN cloud_accounts.memberships m
      ON (m.organization_id, m.account_id) = (g.organization_id, g.account_id)
    WHERE (g.organization_id, g.project_id, g.account_id) = (org, project, actor)
      AND g.role = 'owner' AND m.revoked_at IS NULL
    FOR SHARE OF g, m
  )
$$;
REVOKE ALL ON FUNCTION cloud_accounts.is_engineering_agent_sponsor(uuid, uuid, text) FROM PUBLIC;

CREATE FUNCTION cloud_accounts.issue_engineering_agent(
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
        AND a.issued_at > issued - interval '1 hour') >= 16 THEN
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

CREATE FUNCTION cloud_accounts.list_engineering_agents(actor uuid, org uuid, project text, app text, environment text)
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
      ORDER BY (g.revoked_at IS NULL AND g.expires_at > statement_timestamp()) DESC, g.issued_at DESC, g.id
      LIMIT 32
    ) a
  );
END
$$;

CREATE FUNCTION cloud_accounts.revoke_engineering_agent(
  actor uuid, org uuid, project text, app text, environment text, grant_id uuid
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT cloud_accounts.is_engineering_agent_sponsor(actor, org, project) THEN RETURN false; END IF;
  UPDATE cloud_accounts.engineering_agent_grants a SET revoked_at = clock_timestamp(), revoked_by = actor
  WHERE a.id = grant_id AND a.revoked_at IS NULL
    AND (a.organization_id, a.project_id, a.application_id, a.environment_id) = (org, project, app, environment);
  IF FOUND THEN RETURN true; END IF;
  RETURN EXISTS(SELECT 1 FROM cloud_accounts.engineering_agent_grants a
    WHERE a.id = grant_id AND a.revoked_at IS NOT NULL
      AND (a.organization_id, a.project_id, a.application_id, a.environment_id) = (org, project, app, environment));
END
$$;

CREATE FUNCTION cloud_accounts.read_engineering_agent_authority(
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
$$;

-- A sponsor losing authority permanently invalidates their issued credentials.
CREATE FUNCTION cloud_accounts.revoke_agents_on_sponsor_loss()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'memberships' THEN
    IF OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL THEN
      UPDATE cloud_accounts.engineering_agent_grants a SET revoked_at = clock_timestamp()
      WHERE (a.organization_id, a.sponsor) = (OLD.organization_id, OLD.account_id) AND a.revoked_at IS NULL;
    END IF;
  ELSIF OLD.role = 'owner' THEN
    IF TG_OP = 'DELETE' OR NEW.role <> 'owner' THEN
      UPDATE cloud_accounts.engineering_agent_grants a SET revoked_at = clock_timestamp()
      WHERE (a.organization_id, a.project_id, a.sponsor) = (OLD.organization_id, OLD.project_id, OLD.account_id)
        AND a.revoked_at IS NULL;
    END IF;
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER engineering_agent_membership_revoked
  AFTER UPDATE OF revoked_at ON cloud_accounts.memberships
  FOR EACH ROW EXECUTE FUNCTION cloud_accounts.revoke_agents_on_sponsor_loss();
CREATE TRIGGER engineering_agent_owner_grant_removed
  AFTER UPDATE OF role OR DELETE ON cloud_accounts.registry_grants
  FOR EACH ROW EXECUTE FUNCTION cloud_accounts.revoke_agents_on_sponsor_loss();

REVOKE ALL ON FUNCTION cloud_accounts.revoke_agents_on_sponsor_loss() FROM PUBLIC;
REVOKE ALL ON FUNCTION
  cloud_accounts.issue_engineering_agent(uuid, uuid, text, text, text, uuid, text),
  cloud_accounts.list_engineering_agents(uuid, uuid, text, text, text),
  cloud_accounts.revoke_engineering_agent(uuid, uuid, text, text, text, uuid),
  cloud_accounts.read_engineering_agent_authority(uuid, text, text, text, uuid, text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  cloud_accounts.issue_engineering_agent(uuid, uuid, text, text, text, uuid, text),
  cloud_accounts.list_engineering_agents(uuid, uuid, text, text, text),
  cloud_accounts.revoke_engineering_agent(uuid, uuid, text, text, text, uuid),
  cloud_accounts.read_engineering_agent_authority(uuid, text, text, text, uuid, text)
  TO paige_cloud_account_runtime;

COMMIT;
