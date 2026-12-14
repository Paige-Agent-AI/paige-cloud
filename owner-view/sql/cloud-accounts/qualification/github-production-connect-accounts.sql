-- Forward candidate for the original confined cloud_accounts owner.
-- Reject body drift and preserve OIDs, execution mode and every existing privilege.
DO $production_connect$
DECLARE
  item record;
  target_oid oid;
  definition text;
  old_acl aclitem[];
  old_definer boolean;
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR NOT EXISTS (SELECT FROM pg_namespace n JOIN pg_roles r ON r.oid=n.nspowner
      WHERE n.nspname='cloud_accounts' AND r.oid=current_user::regrole
        AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls))
  THEN RAISE EXCEPTION 'Original confined production Connect owner required'; END IF;

  FOR item IN SELECT * FROM (VALUES
    ($connect_value$cloud_accounts.record_repository_binding_operation_v3(uuid,uuid,uuid,text,text,text,uuid,uuid,text,text,text,text,text,text,text,text,uuid,text,timestamptz)$connect_value$, $connect_value$21a4e40666c29b5e9d4927eefabb3ee85ff54107aec653c4713521f9c2366a44$connect_value$, $connect_value$
DECLARE
  registered_source text;
  prior cloud_accounts.repository_binding_operations%ROWTYPE;
  current_binding cloud_accounts.repository_bindings%ROWTYPE;
  recorded_binding uuid;
  intent_data jsonb;
  receipt jsonb;
  revoking boolean := source_id IS NULL;
  app_method boolean := delivery_method IS NOT DISTINCT FROM 'paige-github-app.v1';
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' OR pg_is_in_recovery() THEN
    RETURN jsonb_build_object('error','unsupported_transaction_isolation');
  END IF;
  IF operation_id IS NULL OR approval_receipt_id IS NULL OR evidence IS NULL OR evidence !~ '^[a-f0-9]{64}$'
    OR (NOT app_method AND num_nonnulls(github_receipt,github_installation,provider_valid_until) <> 0)
    OR (revoking AND (expected_binding IS NULL OR
      num_nonnulls(source_name,source_ref,source_connection,reviewed_commit,delivery_method,delivery_workflow) <> 0))
    OR (NOT revoking AND (
      num_nonnulls(source_name,source_ref,reviewed_commit,delivery_method) <> 4
      OR source_id !~ '^[1-9][0-9]{0,19}$'
      OR source_name !~ '^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}/[a-zA-Z0-9_.-]{1,100}$'
      OR source_ref !~ '^refs/heads/[A-Za-z0-9][A-Za-z0-9_/-]{0,119}$' OR source_ref ~ '//|/$|/-'
      OR reviewed_commit !~ '^[a-f0-9]{40}$'
      OR delivery_method NOT IN ('codeconnections.v1','github-actions-oidc.v1','paige-github-app.v1')
      OR (delivery_method='codeconnections.v1' AND (
        source_connection IS NULL OR source_connection !~
          '^arn:aws:(codeconnections|codestar-connections):us-east-2:[0-9]{12}:connection/[a-f0-9-]{36}$'
        OR delivery_workflow IS NOT NULL))
      OR (delivery_method='github-actions-oidc.v1' AND (source_connection IS NOT NULL OR
        delivery_workflow IS NULL OR delivery_workflow !~ '^\.github/workflows/[A-Za-z0-9][A-Za-z0-9_.-]{0,119}\.ya?ml$'))
      OR (app_method AND (environment IS DISTINCT FROM 'preview' OR source_connection IS NOT NULL
        OR delivery_workflow IS NOT NULL OR github_receipt IS NULL OR github_receipt=approval_receipt_id
        OR (github_installation ~ '^[1-9][0-9]{0,19}$') IS DISTINCT FROM true
        OR reviewed_commit=repeat('0',40) OR isfinite(provider_valid_until) IS DISTINCT FROM true)))) THEN
    RETURN jsonb_build_object('error','invalid_binding_operation');
  END IF;

  PERFORM 1 FROM cloud_accounts.registry_grants g JOIN cloud_accounts.memberships m
    ON (m.organization_id,m.account_id)=(g.organization_id,g.account_id)
  WHERE (g.organization_id,g.project_id,g.account_id)=(org,project,actor)
    AND g.role='owner' AND m.revoked_at IS NULL
  FOR SHARE OF g,m;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT a.source_repository INTO registered_source
  FROM cloud_accounts.registry_targets t JOIN cloud_accounts.registry_applications a
    ON (a.organization_id,a.project_id,a.id)=(t.organization_id,t.project_id,t.application_id)
  WHERE (t.organization_id,t.project_id,t.application_id,t.environment_id)=(org,project,app,environment)
  FOR UPDATE OF t FOR SHARE OF a;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF app_method THEN
    PERFORM 1 FROM cloud_accounts.github_repository_installation_receipts i
    WHERE i.id=github_receipt AND i.requester=actor
      AND (i.organization_id,i.project_id,i.application_id,i.environment_id)=(org,project,app,environment)
      AND (i.installation_id,i.repository_id,i.repository)=(github_installation,source_id,lower(source_name))
      AND i.repository=lower(registered_source)
    FOR SHARE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    receipt := jsonb_build_object('operationId',operation_id,'repositoryId',source_id,'ref',source_ref);
  END IF;

  intent_data := jsonb_build_object('expectedBinding',expected_binding,'repositoryId',source_id,
    'repository',source_name,'ref',source_ref,'connection',source_connection,'reviewedCommit',reviewed_commit);
  IF delivery_method='github-actions-oidc.v1' THEN
    intent_data := intent_data || jsonb_build_object('deliveryMethod',delivery_method,'workflowPath',delivery_workflow);
  ELSIF app_method THEN
    intent_data := intent_data || jsonb_build_object('deliveryMethod',delivery_method,
      'installationReceiptId',github_receipt,'installationId',github_installation);
  END IF;

  SELECT * INTO prior FROM cloud_accounts.repository_binding_operations r WHERE r.id=operation_id;
  IF FOUND THEN
    IF (prior.organization_id,prior.project_id,prior.application_id,prior.environment_id,prior.requester,
        prior.authorization_receipt,prior.evidence_sha256,prior.intent)
       IS DISTINCT FROM (org,project,app,environment,actor,approval_receipt_id,evidence,intent_data) THEN
      RETURN jsonb_build_object('error','binding_operation_conflict');
    END IF;
    IF app_method AND NOT EXISTS (
      SELECT FROM cloud_accounts.repository_bindings b
      WHERE b.id=prior.result_binding_id AND b.revoked_at IS NULL
        AND b.delivery_method='paige-github-app.v1' AND b.github_installation_receipt_id=github_receipt
        AND (b.repository_id,b.ref)=(source_id,source_ref)
    ) THEN RETURN jsonb_build_object('error','binding_changed'); END IF;
    RETURN jsonb_build_object('operationId',operation_id,'bindingId',prior.result_binding_id,'replayed',true)
      || CASE WHEN app_method THEN jsonb_build_object('connection',receipt) ELSE '{}'::jsonb END;
  END IF;
  IF app_method AND provider_valid_until<=clock_timestamp() THEN RETURN NULL; END IF;

  SELECT * INTO current_binding FROM cloud_accounts.repository_bindings b
  WHERE (b.organization_id,b.project_id,b.application_id,b.environment_id)=(org,project,app,environment)
    AND b.revoked_at IS NULL;
  IF current_binding.id IS DISTINCT FROM expected_binding THEN
    RETURN jsonb_build_object('error','binding_changed');
  END IF;
  -- Legacy and GitHub App authority must not implicitly replace or revoke one another.
  IF current_binding.id IS NOT NULL AND
    (current_binding.delivery_method='paige-github-app.v1') IS DISTINCT FROM app_method THEN
    RETURN jsonb_build_object('error','binding_method_conflict');
  END IF;
  IF NOT revoking AND (registered_source IS NULL OR lower(registered_source)<>lower(source_name) OR EXISTS (
    SELECT FROM cloud_accounts.repository_bindings b
    WHERE (b.organization_id,b.project_id,b.application_id,b.environment_id)=(org,project,app,environment)
      AND lower(b.repository)=lower(source_name) AND b.repository_id<>source_id
  )) THEN RETURN jsonb_build_object('error','repository_identity_conflict'); END IF;

  IF expected_binding IS NOT NULL THEN
    UPDATE cloud_accounts.repository_bindings SET revoked_at=clock_timestamp() WHERE id=expected_binding;
  END IF;
  IF NOT revoking THEN
    INSERT INTO cloud_accounts.repository_bindings (
      organization_id,project_id,application_id,environment_id,repository_id,repository,ref,connection_arn,
      delivery_method,workflow_path,github_installation_receipt_id
    ) VALUES (org,project,app,environment,source_id,source_name,source_ref,source_connection,
      delivery_method,delivery_workflow,github_receipt)
    RETURNING id INTO recorded_binding;
  END IF;
  INSERT INTO cloud_accounts.repository_binding_operations(
    id,organization_id,project_id,application_id,environment_id,requester,
    authorization_receipt,evidence_sha256,intent,result_binding_id
  ) VALUES (operation_id,org,project,app,environment,actor,approval_receipt_id,evidence,intent_data,recorded_binding);
  IF app_method AND provider_valid_until<=clock_timestamp() THEN
    RAISE EXCEPTION 'GitHub binding provider proof expired during transition' USING ERRCODE='42501';
  END IF;
  RETURN jsonb_build_object('operationId',operation_id,'bindingId',recorded_binding,'replayed',false)
    || CASE WHEN app_method THEN jsonb_build_object('connection',receipt) ELSE '{}'::jsonb END;
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('error','binding_operation_conflict');
END
$connect_value$, $connect_value$
DECLARE
  registered_source text;
  prior cloud_accounts.repository_binding_operations%ROWTYPE;
  current_binding cloud_accounts.repository_bindings%ROWTYPE;
  recorded_binding uuid;
  intent_data jsonb;
  receipt jsonb;
  revoking boolean := source_id IS NULL;
  app_method boolean := delivery_method IS NOT DISTINCT FROM 'paige-github-app.v1';
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' OR pg_is_in_recovery() THEN
    RETURN jsonb_build_object('error','unsupported_transaction_isolation');
  END IF;
  IF operation_id IS NULL OR approval_receipt_id IS NULL OR evidence IS NULL OR evidence !~ '^[a-f0-9]{64}$'
    OR (NOT app_method AND num_nonnulls(github_receipt,github_installation,provider_valid_until) <> 0)
    OR (revoking AND (expected_binding IS NULL OR
      num_nonnulls(source_name,source_ref,source_connection,reviewed_commit,delivery_method,delivery_workflow) <> 0))
    OR (NOT revoking AND (
      num_nonnulls(source_name,source_ref,reviewed_commit,delivery_method) <> 4
      OR source_id !~ '^[1-9][0-9]{0,19}$'
      OR source_name !~ '^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}/[a-zA-Z0-9_.-]{1,100}$'
      OR source_ref !~ '^refs/heads/[A-Za-z0-9][A-Za-z0-9_/-]{0,119}$' OR source_ref ~ '//|/$|/-'
      OR reviewed_commit !~ '^[a-f0-9]{40}$'
      OR delivery_method NOT IN ('codeconnections.v1','github-actions-oidc.v1','paige-github-app.v1')
      OR (delivery_method='codeconnections.v1' AND (
        source_connection IS NULL OR source_connection !~
          '^arn:aws:(codeconnections|codestar-connections):us-east-2:[0-9]{12}:connection/[a-f0-9-]{36}$'
        OR delivery_workflow IS NOT NULL))
      OR (delivery_method='github-actions-oidc.v1' AND (source_connection IS NOT NULL OR
        delivery_workflow IS NULL OR delivery_workflow !~ '^\.github/workflows/[A-Za-z0-9][A-Za-z0-9_.-]{0,119}\.ya?ml$'))
      OR (app_method AND ((environment IS DISTINCT FROM 'preview' AND environment IS DISTINCT FROM 'production') OR source_connection IS NOT NULL
        OR delivery_workflow IS NOT NULL OR github_receipt IS NULL OR github_receipt=approval_receipt_id
        OR (github_installation ~ '^[1-9][0-9]{0,19}$') IS DISTINCT FROM true
        OR reviewed_commit=repeat('0',40) OR isfinite(provider_valid_until) IS DISTINCT FROM true)))) THEN
    RETURN jsonb_build_object('error','invalid_binding_operation');
  END IF;

  PERFORM 1 FROM cloud_accounts.registry_grants g JOIN cloud_accounts.memberships m
    ON (m.organization_id,m.account_id)=(g.organization_id,g.account_id)
  WHERE (g.organization_id,g.project_id,g.account_id)=(org,project,actor)
    AND g.role='owner' AND m.revoked_at IS NULL
  FOR SHARE OF g,m;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT a.source_repository INTO registered_source
  FROM cloud_accounts.registry_targets t JOIN cloud_accounts.registry_applications a
    ON (a.organization_id,a.project_id,a.id)=(t.organization_id,t.project_id,t.application_id)
  WHERE (t.organization_id,t.project_id,t.application_id,t.environment_id)=(org,project,app,environment)
  FOR UPDATE OF t FOR SHARE OF a;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF app_method THEN
    PERFORM 1 FROM cloud_accounts.github_repository_installation_receipts i
    WHERE i.id=github_receipt AND i.requester=actor
      AND (i.organization_id,i.project_id,i.application_id,i.environment_id)=(org,project,app,environment)
      AND (i.installation_id,i.repository_id,i.repository)=(github_installation,source_id,lower(source_name))
      AND i.repository=lower(registered_source)
    FOR SHARE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    receipt := jsonb_build_object('operationId',operation_id,'repositoryId',source_id,'ref',source_ref);
  END IF;

  intent_data := jsonb_build_object('expectedBinding',expected_binding,'repositoryId',source_id,
    'repository',source_name,'ref',source_ref,'connection',source_connection,'reviewedCommit',reviewed_commit);
  IF delivery_method='github-actions-oidc.v1' THEN
    intent_data := intent_data || jsonb_build_object('deliveryMethod',delivery_method,'workflowPath',delivery_workflow);
  ELSIF app_method THEN
    intent_data := intent_data || jsonb_build_object('deliveryMethod',delivery_method,
      'installationReceiptId',github_receipt,'installationId',github_installation);
  END IF;

  SELECT * INTO prior FROM cloud_accounts.repository_binding_operations r WHERE r.id=operation_id;
  IF FOUND THEN
    IF (prior.organization_id,prior.project_id,prior.application_id,prior.environment_id,prior.requester,
        prior.authorization_receipt,prior.evidence_sha256,prior.intent)
       IS DISTINCT FROM (org,project,app,environment,actor,approval_receipt_id,evidence,intent_data) THEN
      RETURN jsonb_build_object('error','binding_operation_conflict');
    END IF;
    IF app_method AND NOT EXISTS (
      SELECT FROM cloud_accounts.repository_bindings b
      WHERE b.id=prior.result_binding_id AND b.revoked_at IS NULL
        AND b.delivery_method='paige-github-app.v1' AND b.github_installation_receipt_id=github_receipt
        AND (b.repository_id,b.ref)=(source_id,source_ref)
    ) THEN RETURN jsonb_build_object('error','binding_changed'); END IF;
    RETURN jsonb_build_object('operationId',operation_id,'bindingId',prior.result_binding_id,'replayed',true)
      || CASE WHEN app_method THEN jsonb_build_object('connection',receipt) ELSE '{}'::jsonb END;
  END IF;
  IF app_method AND provider_valid_until<=clock_timestamp() THEN RETURN NULL; END IF;

  SELECT * INTO current_binding FROM cloud_accounts.repository_bindings b
  WHERE (b.organization_id,b.project_id,b.application_id,b.environment_id)=(org,project,app,environment)
    AND b.revoked_at IS NULL;
  IF current_binding.id IS DISTINCT FROM expected_binding THEN
    RETURN jsonb_build_object('error','binding_changed');
  END IF;
  -- Legacy and GitHub App authority must not implicitly replace or revoke one another.
  IF current_binding.id IS NOT NULL AND
    (current_binding.delivery_method='paige-github-app.v1') IS DISTINCT FROM app_method THEN
    RETURN jsonb_build_object('error','binding_method_conflict');
  END IF;
  IF NOT revoking AND (registered_source IS NULL OR lower(registered_source)<>lower(source_name) OR EXISTS (
    SELECT FROM cloud_accounts.repository_bindings b
    WHERE (b.organization_id,b.project_id,b.application_id,b.environment_id)=(org,project,app,environment)
      AND lower(b.repository)=lower(source_name) AND b.repository_id<>source_id
  )) THEN RETURN jsonb_build_object('error','repository_identity_conflict'); END IF;

  IF expected_binding IS NOT NULL THEN
    UPDATE cloud_accounts.repository_bindings SET revoked_at=clock_timestamp() WHERE id=expected_binding;
  END IF;
  IF NOT revoking THEN
    INSERT INTO cloud_accounts.repository_bindings (
      organization_id,project_id,application_id,environment_id,repository_id,repository,ref,connection_arn,
      delivery_method,workflow_path,github_installation_receipt_id
    ) VALUES (org,project,app,environment,source_id,source_name,source_ref,source_connection,
      delivery_method,delivery_workflow,github_receipt)
    RETURNING id INTO recorded_binding;
  END IF;
  INSERT INTO cloud_accounts.repository_binding_operations(
    id,organization_id,project_id,application_id,environment_id,requester,
    authorization_receipt,evidence_sha256,intent,result_binding_id
  ) VALUES (operation_id,org,project,app,environment,actor,approval_receipt_id,evidence,intent_data,recorded_binding);
  IF app_method AND provider_valid_until<=clock_timestamp() THEN
    RAISE EXCEPTION 'GitHub binding provider proof expired during transition' USING ERRCODE='42501';
  END IF;
  RETURN jsonb_build_object('operationId',operation_id,'bindingId',recorded_binding,'replayed',false)
    || CASE WHEN app_method THEN jsonb_build_object('connection',receipt) ELSE '{}'::jsonb END;
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('error','binding_operation_conflict');
END
$connect_value$),
    ($connect_value$cloud_accounts.read_github_current_binding_receipt_v1(uuid,uuid,text,text,text)$connect_value$, $connect_value$b497643d05064c25e9365e11cce4dfa2874536ab691cec66360717a546c65786$connect_value$, $connect_value$
  SELECT jsonb_build_object('operationId',r.id,'repositoryId',b.repository_id,'ref',b.ref)
  FROM cloud_accounts.repository_bindings b
  JOIN cloud_accounts.registry_applications a
    ON (a.organization_id,a.project_id,a.id)=(b.organization_id,b.project_id,b.application_id)
  JOIN cloud_accounts.registry_grants g ON (g.organization_id,g.project_id)=(b.organization_id,b.project_id)
  JOIN cloud_accounts.memberships m ON (m.organization_id,m.account_id)=(g.organization_id,g.account_id)
  JOIN cloud_accounts.repository_binding_operations r ON r.result_binding_id=b.id
  WHERE _environment='preview' AND (b.organization_id,b.project_id,b.application_id,b.environment_id)=(_org,_project,_app,_environment)
    AND b.delivery_method='paige-github-app.v1' AND b.revoked_at IS NULL AND lower(a.source_repository)=lower(b.repository)
    AND g.account_id=_actor AND g.role='owner' AND m.revoked_at IS NULL AND r.requester=_actor
    AND (r.organization_id,r.project_id,r.application_id,r.environment_id)=(_org,_project,_app,_environment)
    AND r.intent->>'installationReceiptId'=b.github_installation_receipt_id::text
    AND (r.intent->>'repositoryId',r.intent->>'ref')=(b.repository_id,b.ref)
$connect_value$, $connect_value$
  SELECT jsonb_build_object('operationId',r.id,'repositoryId',b.repository_id,'ref',b.ref)
  FROM cloud_accounts.repository_bindings b
  JOIN cloud_accounts.registry_applications a
    ON (a.organization_id,a.project_id,a.id)=(b.organization_id,b.project_id,b.application_id)
  JOIN cloud_accounts.registry_grants g ON (g.organization_id,g.project_id)=(b.organization_id,b.project_id)
  JOIN cloud_accounts.memberships m ON (m.organization_id,m.account_id)=(g.organization_id,g.account_id)
  JOIN cloud_accounts.repository_binding_operations r ON r.result_binding_id=b.id
  WHERE _environment IN ('preview','production') AND (b.organization_id,b.project_id,b.application_id,b.environment_id)=(_org,_project,_app,_environment)
    AND b.delivery_method='paige-github-app.v1' AND b.revoked_at IS NULL AND lower(a.source_repository)=lower(b.repository)
    AND g.account_id=_actor AND g.role='owner' AND m.revoked_at IS NULL AND r.requester=_actor
    AND (r.organization_id,r.project_id,r.application_id,r.environment_id)=(_org,_project,_app,_environment)
    AND r.intent->>'installationReceiptId'=b.github_installation_receipt_id::text
    AND (r.intent->>'repositoryId',r.intent->>'ref')=(b.repository_id,b.ref)
$connect_value$),
    ($connect_value$cloud_accounts.read_github_connect_review_snapshot_v1(uuid,uuid,text,text,text,text)$connect_value$, $connect_value$1586e932c3b1545a87a4db05a376bee0579d2548dc937d4d9662fd6bf99980dd$connect_value$, $connect_value$
DECLARE
  member_revision uuid;
  grant_revision uuid;
  registration jsonb;
  consent cloud_accounts.github_repository_installation_receipts%ROWTYPE;
  binding uuid;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' OR pg_is_in_recovery()
    OR num_nonnulls(_actor,_organization,_project,_application,_environment,_repository_id)<>6
    OR _environment<>'preview' OR _repository_id !~ '^[1-9][0-9]{0,19}$' THEN RETURN NULL; END IF;

  SELECT m.work_authority_revision,g.work_authority_revision INTO member_revision,grant_revision
  FROM cloud_accounts.registry_grants g JOIN cloud_accounts.memberships m
    ON (g.organization_id,g.account_id)=(m.organization_id,m.account_id)
  WHERE (g.organization_id,g.project_id,g.account_id)=(_organization,_project,_actor)
    AND g.role='owner' AND m.revoked_at IS NULL
  FOR SHARE OF g,m;
  IF NOT FOUND THEN RETURN NULL; END IF;

  PERFORM 1 FROM cloud_accounts.registry_targets t
  WHERE (t.organization_id,t.project_id,t.application_id,t.environment_id)=(_organization,_project,_application,_environment)
  FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  registration:=cloud_accounts.read_github_repository_installation_scope_v1(
    _actor,_organization,_project,_application,_environment);
  IF registration IS NULL OR (registration->>'repositoryId' IS NOT NULL
    AND registration->>'repositoryId'<>_repository_id) THEN RETURN NULL; END IF;

  SELECT i.* INTO consent FROM cloud_accounts.github_repository_installation_receipts i
  WHERE (i.organization_id,i.project_id,i.application_id,i.environment_id)=(_organization,_project,_application,_environment)
    AND i.requester=_actor AND i.repository_id=_repository_id
    AND i.repository=registration->>'repository' AND i.registration_witness=registration->>'witness'
    AND i.expires_at>clock_timestamp()
  ORDER BY i.recorded_at DESC,i.id DESC LIMIT 1 FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF EXISTS (
    SELECT FROM cloud_accounts.github_repository_installation_receipts i
    WHERE (i.organization_id,i.project_id,i.application_id,i.environment_id)=(_organization,_project,_application,_environment)
      AND i.requester=_actor AND i.repository_id=_repository_id AND i.repository=consent.repository
      AND i.registration_witness=consent.registration_witness AND i.expires_at>clock_timestamp()
      AND i.installation_id<>consent.installation_id
  ) THEN RETURN NULL; END IF;

  SELECT b.id INTO binding FROM cloud_accounts.repository_bindings b
  WHERE (b.organization_id,b.project_id,b.application_id,b.environment_id)=(_organization,_project,_application,_environment)
    AND b.revoked_at IS NULL
  FOR SHARE;
  IF consent.expires_at<=clock_timestamp() THEN RETURN NULL; END IF;

  RETURN jsonb_build_object('actor',_actor,'scope',jsonb_build_object('organization',_organization,
    'project',_project,'application',_application,'environment',_environment),
    'repositoryId',consent.repository_id,'repository',consent.repository,'installationId',consent.installation_id,
    'consentReceiptId',consent.id,'expectedBindingId',binding,'accountsMembershipRevision',member_revision,
    'accountsProjectGrantRevision',grant_revision,
    'consentExpiresAt',floor(extract(epoch FROM consent.expires_at)*1000)::bigint);
END
$connect_value$, $connect_value$
DECLARE
  member_revision uuid;
  grant_revision uuid;
  registration jsonb;
  consent cloud_accounts.github_repository_installation_receipts%ROWTYPE;
  binding uuid;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' OR pg_is_in_recovery()
    OR num_nonnulls(_actor,_organization,_project,_application,_environment,_repository_id)<>6
    OR _environment NOT IN ('preview','production') OR _repository_id !~ '^[1-9][0-9]{0,19}$' THEN RETURN NULL; END IF;

  SELECT m.work_authority_revision,g.work_authority_revision INTO member_revision,grant_revision
  FROM cloud_accounts.registry_grants g JOIN cloud_accounts.memberships m
    ON (g.organization_id,g.account_id)=(m.organization_id,m.account_id)
  WHERE (g.organization_id,g.project_id,g.account_id)=(_organization,_project,_actor)
    AND g.role='owner' AND m.revoked_at IS NULL
  FOR SHARE OF g,m;
  IF NOT FOUND THEN RETURN NULL; END IF;

  PERFORM 1 FROM cloud_accounts.registry_targets t
  WHERE (t.organization_id,t.project_id,t.application_id,t.environment_id)=(_organization,_project,_application,_environment)
  FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  registration:=cloud_accounts.read_github_repository_installation_scope_v1(
    _actor,_organization,_project,_application,_environment);
  IF registration IS NULL OR (registration->>'repositoryId' IS NOT NULL
    AND registration->>'repositoryId'<>_repository_id) THEN RETURN NULL; END IF;

  SELECT i.* INTO consent FROM cloud_accounts.github_repository_installation_receipts i
  WHERE (i.organization_id,i.project_id,i.application_id,i.environment_id)=(_organization,_project,_application,_environment)
    AND i.requester=_actor AND i.repository_id=_repository_id
    AND i.repository=registration->>'repository' AND i.registration_witness=registration->>'witness'
    AND i.expires_at>clock_timestamp()
  ORDER BY i.recorded_at DESC,i.id DESC LIMIT 1 FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF EXISTS (
    SELECT FROM cloud_accounts.github_repository_installation_receipts i
    WHERE (i.organization_id,i.project_id,i.application_id,i.environment_id)=(_organization,_project,_application,_environment)
      AND i.requester=_actor AND i.repository_id=_repository_id AND i.repository=consent.repository
      AND i.registration_witness=consent.registration_witness AND i.expires_at>clock_timestamp()
      AND i.installation_id<>consent.installation_id
  ) THEN RETURN NULL; END IF;

  SELECT b.id INTO binding FROM cloud_accounts.repository_bindings b
  WHERE (b.organization_id,b.project_id,b.application_id,b.environment_id)=(_organization,_project,_application,_environment)
    AND b.revoked_at IS NULL
  FOR SHARE;
  IF consent.expires_at<=clock_timestamp() THEN RETURN NULL; END IF;

  RETURN jsonb_build_object('actor',_actor,'scope',jsonb_build_object('organization',_organization,
    'project',_project,'application',_application,'environment',_environment),
    'repositoryId',consent.repository_id,'repository',consent.repository,'installationId',consent.installation_id,
    'consentReceiptId',consent.id,'expectedBindingId',binding,'accountsMembershipRevision',member_revision,
    'accountsProjectGrantRevision',grant_revision,
    'consentExpiresAt',floor(extract(epoch FROM consent.expires_at)*1000)::bigint);
END
$connect_value$),
    ($connect_value$cloud_accounts.record_approved_github_connect_v1(uuid,uuid,uuid,text,text,text,uuid,uuid,text,text,text,text,text,uuid,text,timestamptz)$connect_value$, $connect_value$e43df4bc72e37e695abcf5c5104414e2580bfb61bd7900415c87efd187ec40c0$connect_value$, $connect_value$
DECLARE
  decision_lock regprocedure;
  registered_source text;
  membership_revision uuid;
  project_grant_revision uuid;
  approval_valid_until timestamptz;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' OR pg_is_in_recovery()
    OR num_nonnulls(operation_id,actor,org,project,app,environment,approval_receipt_id,evidence,
      source_id,source_name,source_ref,reviewed_commit,github_receipt,github_installation,provider_valid_until)<>15
    OR environment<>'preview' OR NOT isfinite(provider_valid_until) OR provider_valid_until<=clock_timestamp()
    OR approval_receipt_id=github_receipt THEN RETURN NULL; END IF;

  decision_lock := to_regprocedure('paige_trust.lock_cloud_github_connect_decision_v1(uuid,text,jsonb)');
  IF NOT EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid=decision_lock AND n.nspname='paige_trust' AND p.proowner=n.nspowner
      AND p.proowner<>current_user::regrole AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND p.prosecdef AND p.provolatile='v' AND NOT p.proretset AND p.prorettype='timestamptz'::regtype
      AND has_schema_privilege(n.oid,'USAGE') AND has_function_privilege(p.oid,'EXECUTE')
      AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE a.grantee NOT IN (p.proowner,current_user::regrole)
          OR (a.grantee=current_user::regrole AND a.is_grantable))
  ) THEN RETURN NULL; END IF;

  -- Match the original writer's lock order and retain these locks through
  -- the Trust decision lock and v3 write in the same transaction.
  SELECT m.work_authority_revision,g.work_authority_revision INTO membership_revision,project_grant_revision
  FROM cloud_accounts.registry_grants g JOIN cloud_accounts.memberships m
    ON (m.organization_id,m.account_id)=(g.organization_id,g.account_id)
  WHERE (g.organization_id,g.project_id,g.account_id)=(org,project,actor)
    AND g.role='owner' AND m.revoked_at IS NULL
  FOR SHARE OF g,m;
  IF NOT FOUND OR num_nonnulls(membership_revision,project_grant_revision)<>2 THEN RETURN NULL; END IF;

  SELECT a.source_repository INTO registered_source
  FROM cloud_accounts.registry_targets t JOIN cloud_accounts.registry_applications a
    ON (a.organization_id,a.project_id,a.id)=(t.organization_id,t.project_id,t.application_id)
  WHERE (t.organization_id,t.project_id,t.application_id,t.environment_id)=(org,project,app,environment)
  FOR UPDATE OF t FOR SHARE OF a;
  IF NOT FOUND OR lower(registered_source) IS DISTINCT FROM lower(source_name) THEN RETURN NULL; END IF;

  PERFORM 1 FROM cloud_accounts.github_repository_installation_receipts i
  WHERE i.id=github_receipt AND i.requester=actor
    AND (i.organization_id,i.project_id,i.application_id,i.environment_id)=(org,project,app,environment)
    AND (i.installation_id,i.repository_id,i.repository)=(github_installation,source_id,lower(source_name))
  FOR SHARE;
  IF NOT FOUND OR provider_valid_until<=clock_timestamp() THEN RETURN NULL; END IF;

  approval_valid_until := paige_trust.lock_cloud_github_connect_decision_v1(approval_receipt_id,evidence,
    jsonb_build_object('operationId',operation_id,'actor',actor,'organization',org,'project',project,
      'application',app,'environment',environment,'expectedBindingId',expected_binding,'repositoryId',source_id,
      'repository',lower(source_name),'ref',source_ref,'commit',reviewed_commit,'installationId',github_installation,
      'consentReceiptId',github_receipt,'accountsMembershipRevision',membership_revision,
      'accountsProjectGrantRevision',project_grant_revision));
  IF (isfinite(approval_valid_until) AND approval_valid_until>clock_timestamp()) IS DISTINCT FROM true
    OR provider_valid_until<=clock_timestamp() THEN RETURN NULL; END IF;

  RETURN cloud_accounts.record_repository_binding_operation_v3(operation_id,actor,org,project,app,environment,
    expected_binding,approval_receipt_id,evidence,source_id,source_name,source_ref,NULL,reviewed_commit,
    'paige-github-app.v1',NULL,github_receipt,github_installation,least(approval_valid_until,provider_valid_until));
END
$connect_value$, $connect_value$
DECLARE
  decision_lock regprocedure;
  registered_source text;
  membership_revision uuid;
  project_grant_revision uuid;
  approval_valid_until timestamptz;
  consent_valid_until timestamptz;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' OR pg_is_in_recovery()
    OR num_nonnulls(operation_id,actor,org,project,app,environment,approval_receipt_id,evidence,
      source_id,source_name,source_ref,reviewed_commit,github_receipt,github_installation,provider_valid_until)<>15
    OR environment NOT IN ('preview','production') OR NOT isfinite(provider_valid_until) OR provider_valid_until<=clock_timestamp()
    OR approval_receipt_id=github_receipt THEN RETURN NULL; END IF;

  decision_lock := to_regprocedure('paige_trust.lock_cloud_github_connect_decision_v1(uuid,text,jsonb)');
  IF NOT EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid=decision_lock AND n.nspname='paige_trust' AND p.proowner=n.nspowner
      AND p.proowner<>current_user::regrole AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND p.prosecdef AND p.provolatile='v' AND NOT p.proretset AND p.prorettype='timestamptz'::regtype
      AND has_schema_privilege(n.oid,'USAGE') AND has_function_privilege(p.oid,'EXECUTE')
      AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE a.grantee NOT IN (p.proowner,current_user::regrole)
          OR (a.grantee=current_user::regrole AND a.is_grantable))
  ) THEN RETURN NULL; END IF;

  -- Match the original writer's lock order and retain these locks through
  -- the Trust decision lock and v3 write in the same transaction.
  SELECT m.work_authority_revision,g.work_authority_revision INTO membership_revision,project_grant_revision
  FROM cloud_accounts.registry_grants g JOIN cloud_accounts.memberships m
    ON (m.organization_id,m.account_id)=(g.organization_id,g.account_id)
  WHERE (g.organization_id,g.project_id,g.account_id)=(org,project,actor)
    AND g.role='owner' AND m.revoked_at IS NULL
  FOR SHARE OF g,m;
  IF NOT FOUND OR num_nonnulls(membership_revision,project_grant_revision)<>2 THEN RETURN NULL; END IF;

  SELECT a.source_repository INTO registered_source
  FROM cloud_accounts.registry_targets t JOIN cloud_accounts.registry_applications a
    ON (a.organization_id,a.project_id,a.id)=(t.organization_id,t.project_id,t.application_id)
  WHERE (t.organization_id,t.project_id,t.application_id,t.environment_id)=(org,project,app,environment)
  FOR UPDATE OF t FOR SHARE OF a;
  IF NOT FOUND OR lower(registered_source) IS DISTINCT FROM lower(source_name) THEN RETURN NULL; END IF;

  SELECT i.expires_at INTO consent_valid_until FROM cloud_accounts.github_repository_installation_receipts i
  WHERE i.id=github_receipt AND i.requester=actor
    AND (i.organization_id,i.project_id,i.application_id,i.environment_id)=(org,project,app,environment)
    AND (i.installation_id,i.repository_id,i.repository)=(github_installation,source_id,lower(source_name))
  FOR SHARE;
  IF NOT FOUND OR provider_valid_until<=clock_timestamp() OR
    (environment='production' AND consent_valid_until<=clock_timestamp()) THEN RETURN NULL; END IF;
  IF environment='production' AND NOT EXISTS (
    SELECT FROM cloud_accounts.github_repository_installation_receipts i WHERE i.id=github_receipt
      AND i.registration_witness=cloud_accounts.read_github_repository_installation_scope_v1(
        actor,org,project,app,environment)->>'witness'
  ) THEN RETURN NULL; END IF;

  approval_valid_until := paige_trust.lock_cloud_github_connect_decision_v1(approval_receipt_id,evidence,
    jsonb_build_object('operationId',operation_id,'actor',actor,'organization',org,'project',project,
      'application',app,'environment',environment,'expectedBindingId',expected_binding,'repositoryId',source_id,
      'repository',lower(source_name),'ref',source_ref,'commit',reviewed_commit,'installationId',github_installation,
      'consentReceiptId',github_receipt,'accountsMembershipRevision',membership_revision,
      'accountsProjectGrantRevision',project_grant_revision));
  IF (isfinite(approval_valid_until) AND approval_valid_until>clock_timestamp()) IS DISTINCT FROM true
    OR provider_valid_until<=clock_timestamp() THEN RETURN NULL; END IF;

  RETURN cloud_accounts.record_repository_binding_operation_v3(operation_id,actor,org,project,app,environment,
    expected_binding,approval_receipt_id,evidence,source_id,source_name,source_ref,NULL,reviewed_commit,
    'paige-github-app.v1',NULL,github_receipt,github_installation,least(approval_valid_until,provider_valid_until,CASE WHEN environment='production' THEN consent_valid_until END));
END
$connect_value$)
  ) v(signature,sha256,old_body,new_body) LOOP
    target_oid := to_regprocedure(item.signature);
    SELECT pg_get_functiondef(p.oid),p.proacl,p.prosecdef INTO definition,old_acl,old_definer
    FROM pg_proc p
    WHERE p.oid=target_oid AND p.proowner=current_user::regrole AND p.prokind='f' AND NOT p.proretset
      AND p.prosrc=item.old_body AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=item.sha256
      AND cardinality(p.proconfig)=1
      AND replace(p.proconfig[1],' ','')='search_path=pg_catalog,pg_temp'
      AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
        WHERE acl.grantee NOT IN (p.proowner) OR acl.is_grantable);
    IF NOT FOUND OR strpos(definition,item.old_body)=0
      OR length(definition)-length(replace(definition,item.old_body,''))<>length(item.old_body)
    THEN RAISE EXCEPTION 'Production Connect preimage differs for %', item.signature
      USING DETAIL=coalesce((SELECT format('owner=%s body=%s exact=%s mode=%s path=%s ACL=%s definition match=%s',
        p.proowner::regrole,encode(sha256(convert_to(p.prosrc,'UTF8')),'hex'),p.prosrc=item.old_body,
        p.prosecdef,p.proconfig,p.proacl,strpos(pg_get_functiondef(p.oid),item.old_body)>0)
        FROM pg_proc p WHERE p.oid=target_oid),'Routine signature did not resolve'); END IF;
    EXECUTE replace(definition,item.old_body,item.new_body);
    IF NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid=target_oid AND p.proowner=current_user::regrole
      AND p.prosrc=item.new_body AND p.proacl IS NOT DISTINCT FROM old_acl AND p.prosecdef=old_definer)
    THEN RAISE EXCEPTION 'Production Connect callable boundary differs for %', item.signature; END IF;
  END LOOP;
END
$production_connect$;
