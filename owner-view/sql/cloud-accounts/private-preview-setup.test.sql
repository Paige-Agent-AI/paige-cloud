BEGIN;
SELECT set_config('paige.preview.owner', cloud_accounts.record_verified_identity('preview', 'owner', 'preview-owner@example.test')::text, true);
SELECT set_config('paige.preview.member', cloud_accounts.record_verified_identity('preview', 'member', 'preview-member@example.test')::text, true);
SELECT set_config('paige.preview.foreign', cloud_accounts.record_verified_identity('preview', 'foreign', 'preview-foreign@example.test')::text, true);
SELECT set_config('paige.preview.org', cloud_accounts.onboard_organization(current_setting('paige.preview.owner')::uuid, 'Preview Alpha')->>'id', true);
SELECT set_config('paige.preview.other_org', cloud_accounts.onboard_organization(current_setting('paige.preview.foreign')::uuid, 'Preview Beta')->>'id', true);
SELECT cloud_accounts.registry_create_project(current_setting('paige.preview.owner')::uuid, current_setting('paige.preview.org')::uuid, 'company', 'Company');
SELECT cloud_accounts.registry_create_project(current_setting('paige.preview.foreign')::uuid, current_setting('paige.preview.other_org')::uuid, 'company', 'Company');
INSERT INTO cloud_accounts.memberships (organization_id, account_id, role)
  VALUES (current_setting('paige.preview.org')::uuid, current_setting('paige.preview.member')::uuid, 'member');
INSERT INTO cloud_accounts.registry_grants
  VALUES (current_setting('paige.preview.org')::uuid, 'company', current_setting('paige.preview.member')::uuid, 'member');

SET LOCAL ROLE paige_cloud_account_runtime;
DO $$
DECLARE
  owner_id uuid := current_setting('paige.preview.owner')::uuid;
  member_id uuid := current_setting('paige.preview.member')::uuid;
  foreign_id uuid := current_setting('paige.preview.foreign')::uuid;
  org uuid := current_setting('paige.preview.org')::uuid;
  other_org uuid := current_setting('paige.preview.other_org')::uuid;
  registration jsonb;
BEGIN
  IF (SELECT r FROM cloud_accounts.registry_applications_with_previews(owner_id, org, 'company') r) IS DISTINCT FROM ''
      OR cloud_accounts.registry_register_private_preview(member_id, org, 'company', 'solo', 'Solo') IS NOT NULL
      OR cloud_accounts.registry_register_private_preview(foreign_id, org, 'company', 'solo', 'Solo') IS NOT NULL
      OR has_table_privilege(current_user, 'cloud_accounts.registry_private_previews', 'SELECT, INSERT, UPDATE, DELETE') THEN
    RAISE EXCEPTION 'empty registry or scope isolation failed';
  END IF;

  registration := cloud_accounts.registry_register_private_preview(owner_id, org, 'company', 'solo', 'Solo');
  IF registration #>> '{privatePreview,blueprint}' IS DISTINCT FROM 'hosted-private-preview-v1'
      OR registration #>> '{privatePreview,environment}' IS DISTINCT FROM 'preview'
      OR registration #>> '{privatePreview,registeredAt}' IS NULL
      OR registration->'environments' IS DISTINCT FROM '["preview"]'::jsonb
      OR registration->'sourceRepository' IS DISTINCT FROM 'null'::jsonb
      OR (SELECT r::jsonb FROM cloud_accounts.registry_applications_with_previews(owner_id, org, 'company') r) IS DISTINCT FROM registration
      OR (SELECT r::jsonb FROM cloud_accounts.registry_applications_with_previews(member_id, org, 'company') r) IS DISTINCT FROM registration
      OR (SELECT r FROM cloud_accounts.registry_applications_with_previews(foreign_id, org, 'company') r) IS NOT NULL
      OR (SELECT r FROM cloud_accounts.registry_applications_with_previews(foreign_id, other_org, 'company') r) IS DISTINCT FROM '' THEN
    RAISE EXCEPTION 'private Preview registry readback failed';
  END IF;

  IF cloud_accounts.registry_register_private_preview(owner_id, org, 'company', 'solo', 'Solo') IS DISTINCT FROM registration
      OR cloud_accounts.registry_register_private_preview(owner_id, org, 'company', 'solo', 'Different')->>'error' IS DISTINCT FROM 'registration_conflict'
      OR cloud_accounts.registry_register_private_preview(owner_id, org, 'company', 'second', 'Second')->>'error' IS DISTINCT FROM 'registration_conflict'
      OR (SELECT r::jsonb FROM cloud_accounts.registry_list_applications(owner_id, org, 'company') r) IS DISTINCT FROM (registration - 'privatePreview')
      OR cloud_accounts.read_repository_binding(owner_id, org, 'company', 'solo', 'preview')->'binding' IS DISTINCT FROM 'null'::jsonb THEN
    RAISE EXCEPTION 'replay, rollback-compatible read or binding isolation failed';
  END IF;
END
$$;
RESET ROLE;

UPDATE cloud_accounts.memberships SET revoked_at = clock_timestamp()
  WHERE organization_id = current_setting('paige.preview.org')::uuid
    AND account_id = current_setting('paige.preview.owner')::uuid;
SET LOCAL ROLE paige_cloud_account_runtime;
DO $$
DECLARE
  owner_id uuid := current_setting('paige.preview.owner')::uuid;
  org uuid := current_setting('paige.preview.org')::uuid;
BEGIN
  IF (SELECT r FROM cloud_accounts.registry_applications_with_previews(owner_id, org, 'company') r) IS NOT NULL
      OR cloud_accounts.registry_register_private_preview(owner_id, org, 'company', 'solo', 'Solo') IS NOT NULL THEN
    RAISE EXCEPTION 'revoked membership retained Preview access';
  END IF;
END
$$;
ROLLBACK;
