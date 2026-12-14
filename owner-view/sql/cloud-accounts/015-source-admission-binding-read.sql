BEGIN;

-- Private input for preparation. The ordinary repository catalog keeps its
-- existing projection. Accounts still has no permission to write admission.
CREATE FUNCTION cloud_accounts.read_source_admission_binding_v1(
  actor uuid, org uuid, project text, app text, environment text
) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('id', b.id, 'repositoryId', b.repository_id, 'ref', b.ref,
    'deliveryMethod', b.delivery_method, 'workflowPath', b.workflow_path)
  FROM cloud_accounts.registry_targets t
  JOIN cloud_accounts.registry_grants g USING (organization_id, project_id)
  JOIN cloud_accounts.memberships m
    ON m.organization_id = g.organization_id AND m.account_id = g.account_id
  JOIN cloud_accounts.registry_applications a
    ON (a.organization_id, a.project_id, a.id) = (t.organization_id, t.project_id, t.application_id)
  JOIN cloud_accounts.repository_bindings b
    ON (b.organization_id, b.project_id, b.application_id, b.environment_id)
       = (t.organization_id, t.project_id, t.application_id, t.environment_id)
    AND b.revoked_at IS NULL AND lower(b.repository) = lower(a.source_repository)
  WHERE (t.organization_id, t.project_id, t.application_id, t.environment_id) = (org, project, app, environment)
    AND g.account_id = actor AND g.role = 'owner' AND m.revoked_at IS NULL
$$;

REVOKE EXECUTE ON FUNCTION cloud_accounts.read_source_admission_binding_v1(uuid, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cloud_accounts.read_source_admission_binding_v1(uuid, uuid, text, text, text)
  TO paige_cloud_account_runtime;

COMMIT;
