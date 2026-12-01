BEGIN;

CREATE TABLE cloud_accounts.registry_private_previews (
  organization_id uuid NOT NULL,
  project_id text NOT NULL,
  application_id text NOT NULL,
  environment_id text NOT NULL DEFAULT 'preview' CHECK (environment_id = 'preview'),
  blueprint text NOT NULL DEFAULT 'hosted-private-preview-v1' CHECK (blueprint = 'hosted-private-preview-v1'),
  registered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, project_id, application_id, environment_id),
  FOREIGN KEY (organization_id, project_id, application_id, environment_id) REFERENCES cloud_accounts.registry_targets
);
REVOKE ALL ON cloud_accounts.registry_private_previews FROM PUBLIC, paige_cloud_account_runtime;

CREATE FUNCTION cloud_accounts.registry_register_private_preview(
  actor uuid, org uuid, project text, app text, display text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  registration jsonb;
  receipt jsonb;
BEGIN
  PERFORM 1 FROM cloud_accounts.registry_grants g JOIN cloud_accounts.memberships m
    ON m.organization_id = g.organization_id AND m.account_id = g.account_id
    WHERE g.organization_id = org AND g.project_id = project AND g.account_id = actor
      AND g.role = 'owner' AND m.revoked_at IS NULL FOR SHARE OF g, m;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM 1 FROM cloud_accounts.registry_projects p WHERE p.organization_id = org AND p.id = project FOR UPDATE;
  IF EXISTS (SELECT 1 FROM cloud_accounts.registry_applications a
    WHERE a.organization_id = org AND a.project_id = project)
    AND NOT EXISTS (SELECT 1 FROM cloud_accounts.registry_private_previews p
      WHERE p.organization_id = org AND p.project_id = project AND p.application_id = app) THEN
    RETURN jsonb_build_object('error', 'registration_conflict');
  END IF;

  registration := cloud_accounts.registry_register_application(actor, org, project, app, display, 'application', NULL, 'preview');
  IF registration IS NULL OR registration ? 'error' THEN
    RETURN registration;
  END IF;
  INSERT INTO cloud_accounts.registry_private_previews (organization_id, project_id, application_id)
    VALUES (org, project, app) ON CONFLICT DO NOTHING;
  SELECT jsonb_build_object('blueprint', p.blueprint, 'environment', p.environment_id, 'registeredAt', p.registered_at)
    INTO STRICT receipt
    FROM cloud_accounts.registry_private_previews p
    WHERE p.organization_id = org AND p.project_id = project AND p.application_id = app;
  RETURN registration || jsonb_build_object('privatePreview', receipt);
END;
$$;

CREATE FUNCTION cloud_accounts.registry_applications_with_previews(actor uuid, org uuid, project text) RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN p.application_id IS NULL THEN r.record
    ELSE (r.record::jsonb || jsonb_build_object('privatePreview',
      jsonb_build_object('blueprint', p.blueprint, 'environment', p.environment_id, 'registeredAt', p.registered_at)))::text
    END
  FROM cloud_accounts.registry_list_applications(actor, org, project) AS r(record)
  LEFT JOIN cloud_accounts.registry_private_previews p
    ON p.organization_id = org AND p.project_id = project
    AND p.application_id = (NULLIF(r.record, '')::jsonb ->> 'id')
  ORDER BY NULLIF(r.record, '')::jsonb ->> 'id'
$$;

REVOKE EXECUTE ON FUNCTION cloud_accounts.registry_register_private_preview(uuid, uuid, text, text, text),
  cloud_accounts.registry_applications_with_previews(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cloud_accounts.registry_register_private_preview(uuid, uuid, text, text, text),
  cloud_accounts.registry_applications_with_previews(uuid, uuid, text) TO paige_cloud_account_runtime;

COMMIT;
