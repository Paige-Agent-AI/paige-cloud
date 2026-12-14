BEGIN;

-- The restricted Trust publisher supplies the binding from its verified decision.
-- Only the existing projection writes or supersedes the durable evidence row.
CREATE FUNCTION cloud_accounts.project_scoped_engineering_agent_admission(
  connection uuid, org uuid, project text, app text, environment text, sponsor_id uuid, client_key text,
  decision_version bigint, policy_version bigint, policy_digest text, evidence uuid, approved_until timestamptz
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN RETURN false; END IF;

  PERFORM 1 FROM cloud_accounts.engineering_agent_connections c
  WHERE c.id = connection AND c.revoked_at IS NULL
    AND (c.organization_id, c.project_id, c.application_id, c.environment_id, c.sponsor, c.public_key)
      = (org, project, app, environment, sponsor_id, client_key)
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  RETURN cloud_accounts.project_engineering_agent_admission(
    connection, decision_version, policy_version, policy_digest, evidence, approved_until
  );
END
$$;

REVOKE ALL ON FUNCTION cloud_accounts.project_scoped_engineering_agent_admission(
  uuid, uuid, text, text, text, uuid, text, bigint, bigint, text, uuid, timestamptz
) FROM PUBLIC, paige_cloud_account_runtime;

COMMIT;
