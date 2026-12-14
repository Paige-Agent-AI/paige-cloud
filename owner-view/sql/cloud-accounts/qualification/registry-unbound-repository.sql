-- Update the source of an existing unbound application through Accounts.
-- This never records a repository binding or admits a deployment.
BEGIN;

CREATE FUNCTION cloud_accounts.registry_replace_unbound_repository(
  actor uuid, org uuid, project text, app text, expected_repository text, repository text
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $replace_repository$
DECLARE
  current_repository text;
  repository_pattern constant text := '^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}/[a-zA-Z0-9_.-]{1,100}$';
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' OR pg_is_in_recovery() THEN RETURN NULL; END IF;
  IF (repository ~ repository_pattern) IS DISTINCT FROM true
    OR (expected_repository IS NOT NULL AND expected_repository !~ repository_pattern) THEN
    RETURN jsonb_build_object('error','invalid_repository');
  END IF;

  PERFORM 1 FROM cloud_accounts.registry_grants g JOIN cloud_accounts.memberships m
    ON (m.organization_id,m.account_id)=(g.organization_id,g.account_id)
  WHERE (g.organization_id,g.project_id,g.account_id)=(org,project,actor)
    AND g.role='owner' AND m.revoked_at IS NULL
  FOR SHARE OF g,m;
  IF NOT FOUND THEN RETURN NULL; END IF;

  -- The original binding writer takes a SHARE lock on the same application.
  SELECT a.source_repository INTO current_repository FROM cloud_accounts.registry_applications a
    WHERE (a.organization_id,a.project_id,a.id)=(org,project,app)
    FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF lower(current_repository)=lower(repository) THEN
    RETURN jsonb_build_object('id',app,'sourceRepository',current_repository);
  END IF;
  IF lower(current_repository) IS DISTINCT FROM lower(expected_repository) THEN
    RETURN jsonb_build_object('error','repository_changed');
  END IF;
  IF EXISTS (SELECT FROM cloud_accounts.repository_bindings b
    WHERE (b.organization_id,b.project_id,b.application_id)=(org,project,app) AND b.revoked_at IS NULL) THEN
    RETURN jsonb_build_object('error','repository_already_bound');
  END IF;

  UPDATE cloud_accounts.registry_applications SET source_repository=repository
    WHERE (organization_id,project_id,id)=(org,project,app);
  RETURN jsonb_build_object('id',app,'sourceRepository',repository);
END
$replace_repository$;

REVOKE EXECUTE ON FUNCTION cloud_accounts.registry_replace_unbound_repository(uuid,uuid,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cloud_accounts.registry_replace_unbound_repository(uuid,uuid,text,text,text,text)
TO paige_cloud_account_runtime;
COMMIT;
