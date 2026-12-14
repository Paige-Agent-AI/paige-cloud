BEGIN;

CREATE INDEX engineering_agent_connections_scope
  ON cloud_accounts.engineering_agent_connections (organization_id, project_id, application_id, environment_id, id);

CREATE FUNCTION cloud_accounts.list_engineering_agent_connections(
  actor uuid, org uuid, project text, app text, environment text, after_id uuid
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT cloud_accounts.is_engineering_agent_sponsor(actor, org, project) OR NOT EXISTS (
    SELECT 1 FROM cloud_accounts.registry_targets t
    WHERE (t.organization_id, t.project_id, t.application_id, t.environment_id) = (org, project, app, environment)
  ) THEN RETURN NULL; END IF;

  RETURN (
    WITH page AS (
      SELECT c.id, c.accepted_at, c.revoked_at, c.sponsor
      FROM cloud_accounts.engineering_agent_connections c
      WHERE (c.organization_id, c.project_id, c.application_id, c.environment_id) = (org, project, app, environment)
        AND (after_id IS NULL OR c.id > after_id)
      ORDER BY c.id
      LIMIT 31
    ), visible AS (
      SELECT p.id, p.accepted_at, p.revoked_at,
        CASE
          WHEN p.revoked_at IS NOT NULL THEN 'revoked'
          WHEN cloud_accounts.is_engineering_agent_sponsor(p.sponsor, org, project) AND EXISTS (
            SELECT 1
            FROM (
              SELECT a.valid_until, a.doctrine_version, a.doctrine_digest
              FROM cloud_accounts.engineering_agent_admissions a
              WHERE a.connection_id = p.id
              ORDER BY a.version DESC
              LIMIT 1
            ) admission
            JOIN cloud_accounts.engineering_agent_doctrine d
              ON d.version = admission.doctrine_version AND d.digest = admission.doctrine_digest
            WHERE admission.valid_until > clock_timestamp()
          ) THEN 'eligible'
          ELSE 'pending_admission'
        END AS state
      FROM page p
      ORDER BY p.id
      LIMIT 30
    )
    SELECT jsonb_build_object(
      'connections', COALESCE(jsonb_agg(jsonb_build_object(
        'id', v.id, 'acceptedAt', v.accepted_at, 'revokedAt', v.revoked_at, 'state', v.state
      ) ORDER BY v.id), '[]'::jsonb),
      'nextCursor', CASE WHEN (SELECT count(*) FROM page) > 30
        THEN (SELECT page.id FROM page ORDER BY page.id LIMIT 1 OFFSET 29) END
    )
    FROM visible v
  );
END
$$;

REVOKE ALL ON FUNCTION
  cloud_accounts.list_engineering_agent_connections(uuid, uuid, text, text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  cloud_accounts.list_engineering_agent_connections(uuid, uuid, text, text, text, uuid) TO paige_cloud_account_runtime;

CREATE OR REPLACE FUNCTION cloud_accounts.read_engineering_agent_authority(
  org uuid, project text, app text, environment text, grant_id uuid, digest text
) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('id', a.id, 'sponsor', a.sponsor, 'expiresAt', a.expires_at,
    'renewable', a.connection_id IS NOT NULL)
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

COMMIT;
