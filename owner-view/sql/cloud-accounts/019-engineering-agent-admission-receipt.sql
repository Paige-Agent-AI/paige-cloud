BEGIN;

-- The publisher can reconcile an uncertain reply against the original write.
-- This is a historical receipt for one exact payload, never current authority.
CREATE FUNCTION cloud_accounts.has_engineering_agent_admission_receipt(
  connection uuid, org uuid, project text, app text, environment text, sponsor_id uuid, client_key text,
  decision_version bigint, policy_version bigint, policy_digest text, evidence uuid, approved_until timestamptz
) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT current_setting('transaction_isolation') = 'read committed' AND NOT pg_is_in_recovery() AND EXISTS (
    SELECT 1
    FROM cloud_accounts.engineering_agent_connections c
    JOIN cloud_accounts.engineering_agent_admissions a ON a.connection_id = c.id
    WHERE c.id = connection
      AND (c.organization_id, c.project_id, c.application_id, c.environment_id, c.sponsor, c.public_key)
        = (org, project, app, environment, sponsor_id, client_key)
      AND (a.version, a.doctrine_version, a.doctrine_digest, a.evidence_id)
        = (decision_version, policy_version, policy_digest, evidence)
      AND a.valid_until IS NOT DISTINCT FROM approved_until
  )
$$;

REVOKE ALL ON FUNCTION cloud_accounts.has_engineering_agent_admission_receipt(
  uuid, uuid, text, text, text, uuid, text, bigint, bigint, text, uuid, timestamptz
) FROM PUBLIC, paige_cloud_account_runtime;

COMMIT;
