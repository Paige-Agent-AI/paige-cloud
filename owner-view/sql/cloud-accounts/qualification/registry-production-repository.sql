-- A production target can select its own GitHub repository while other
-- environments continue to use the registered application repository.
DO $owner$
BEGIN
  IF current_user <> 'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation') <> 'read committed'
  THEN RAISE EXCEPTION 'Current Accounts owner on the primary required'; END IF;
END
$owner$;

ALTER TABLE cloud_accounts.registry_targets
  ADD COLUMN production_repository text,
  ADD CONSTRAINT registry_targets_production_repository CHECK (
    production_repository IS NULL OR (environment_id='production'
      AND production_repository ~ '^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}/[a-zA-Z0-9_.-]{1,100}$')
  );

CREATE FUNCTION cloud_accounts.registry_replace_unbound_production_repository(
  actor uuid, org uuid, project text, app text, expected_repository text, repository text
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $replace_repository$
DECLARE
  current_repository text;
  repository_pattern constant text := '^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}/[a-zA-Z0-9_.-]{1,100}$';
BEGIN
  IF pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed' THEN RETURN NULL; END IF;
  IF (repository ~ repository_pattern) IS DISTINCT FROM true
    OR (expected_repository IS NOT NULL AND expected_repository !~ repository_pattern) THEN
    RETURN jsonb_build_object('error','invalid_repository');
  END IF;

  PERFORM 1 FROM cloud_accounts.registry_grants g JOIN cloud_accounts.memberships m
    ON (m.organization_id,m.account_id)=(g.organization_id,g.account_id)
  WHERE (g.organization_id,g.project_id,g.account_id)=(org,project,actor)
    AND g.role='owner' AND m.revoked_at IS NULL FOR SHARE OF g,m;
  IF NOT FOUND THEN RETURN NULL; END IF;

  -- The Connect writers use the same target lock before admitting a binding.
  SELECT coalesce(t.production_repository,a.source_repository) INTO current_repository
  FROM cloud_accounts.registry_targets t JOIN cloud_accounts.registry_applications a
    ON (a.organization_id,a.project_id,a.id)=(t.organization_id,t.project_id,t.application_id)
  WHERE (t.organization_id,t.project_id,t.application_id,t.environment_id)=(org,project,app,'production')
  FOR UPDATE OF t FOR SHARE OF a;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF lower(current_repository)=lower(repository) THEN
    RETURN jsonb_build_object('id',app,'sourceRepository',current_repository);
  END IF;
  IF lower(current_repository) IS DISTINCT FROM lower(expected_repository) THEN
    RETURN jsonb_build_object('error','repository_changed');
  END IF;
  IF EXISTS (SELECT FROM cloud_accounts.repository_bindings b
    WHERE (b.organization_id,b.project_id,b.application_id,b.environment_id)=(org,project,app,'production')
      AND b.revoked_at IS NULL) THEN
    RETURN jsonb_build_object('error','repository_already_bound');
  END IF;

  UPDATE cloud_accounts.registry_targets SET production_repository=repository
  WHERE (organization_id,project_id,application_id,environment_id)=(org,project,app,'production');
  RETURN jsonb_build_object('id',app,'sourceRepository',repository);
END
$replace_repository$;

REVOKE ALL ON FUNCTION cloud_accounts.registry_replace_unbound_production_repository(uuid,uuid,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cloud_accounts.registry_replace_unbound_production_repository(uuid,uuid,text,text,text,text)
  TO paige_cloud_account_runtime;

DO $scoped_repository$
DECLARE
  change record;
  routine oid;
  definition text;
BEGIN
  FOR change IN SELECT * FROM (VALUES
    ('cloud_accounts.read_github_repository_installation_scope_v1(uuid,uuid,text,text,text)',
     'c7bc966bb5aa386ac15cd0a105ea379865ab65a09620bbc80c16ecdd8d47b128',
     'lower(a.source_repository), a.xmin::text',
     'lower(coalesce(t.production_repository,a.source_repository)), a.xmin::text'),
    ('cloud_accounts.record_approved_github_connect_v1(uuid,uuid,uuid,text,text,text,uuid,uuid,text,text,text,text,text,uuid,text,timestamptz)',
     '34757ccc1be11a391f0df4c0f7e184418f31c859c9953e4a6888306b39057304',
     'SELECT a.source_repository INTO registered_source',
     'SELECT coalesce(t.production_repository,a.source_repository) INTO registered_source'),
    ('cloud_accounts.record_repository_binding_operation_v3(uuid,uuid,uuid,text,text,text,uuid,uuid,text,text,text,text,text,text,text,text,uuid,text,timestamptz)',
     '14a452c3eb1b30371e612caea6c560d2a455eb178290965ba33da1cb6f8711a3',
     'SELECT a.source_repository INTO registered_source',
     'SELECT coalesce(t.production_repository,a.source_repository) INTO registered_source'),
    ('cloud_accounts.read_repository_binding(uuid,uuid,text,text,text)',
     'c422cbf7432374b3b1ee0dcd2d752c987b480bddee58fa308499a38432c75ce2',
     'lower(b.repository) = lower(a.source_repository)',
     'lower(b.repository) = lower(coalesce(t.production_repository,a.source_repository))'),
    ('cloud_accounts.lock_github_production_work_authority_v1(uuid,jsonb)',
     '31adda3d263bc7405afadd37bc6f401019be2b10647fe0ec242219cbf976d670',
     'lower(b.repository)=lower(a.source_repository)',
     'lower(b.repository)=lower(coalesce(t.production_repository,a.source_repository))'),
    ('cloud_accounts.read_github_current_binding_receipt_v1(uuid,uuid,text,text,text)',
     '312311b007fdc605e5da514a28553a6fe646c692d88141bf38a12e7c0b9ee171',
     'lower(a.source_repository)=lower(b.repository)',
     'lower(coalesce((SELECT t.production_repository FROM cloud_accounts.registry_targets t WHERE '
       || '(t.organization_id,t.project_id,t.application_id,t.environment_id)='
       || '(b.organization_id,b.project_id,b.application_id,b.environment_id)),a.source_repository))=lower(b.repository)')
  ) AS x(signature,body_sha,original,revised)
  LOOP
    routine := to_regprocedure(change.signature);
    SELECT pg_get_functiondef(p.oid) INTO STRICT definition FROM pg_proc p WHERE p.oid=routine
      AND p.proowner=current_user::regrole AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=change.body_sha;
    IF length(definition)-length(replace(definition,change.original,''))<>length(change.original) THEN
      RAISE EXCEPTION 'Unexpected source-selector shape for %', change.signature;
    END IF;
    EXECUTE replace(definition,change.original,change.revised);
  END LOOP;
END
$scoped_repository$;
