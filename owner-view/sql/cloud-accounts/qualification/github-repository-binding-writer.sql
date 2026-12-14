-- Qualification only. An entitled server must verify the branch, commit, installation
-- and independent connection approval before invoking the original binding writer.
BEGIN;

DO $preimage$
DECLARE
  original regprocedure := 'cloud_accounts.record_repository_binding_operation_v2(uuid,uuid,uuid,text,text,text,uuid,uuid,text,text,text,text,text,text,text,text)'::regprocedure;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE oid=current_user::regrole
    AND NOT (rolcanlogin OR rolsuper OR rolbypassrls))
    OR NOT EXISTS (SELECT FROM pg_namespace WHERE nspname='cloud_accounts' AND nspowner=current_user::regrole)
    OR (SELECT count(*) FROM pg_class WHERE oid IN ('cloud_accounts.repository_bindings'::regclass,
      'cloud_accounts.repository_binding_operations'::regclass)
      AND relowner=current_user::regrole)<>2
    OR NOT EXISTS (SELECT FROM pg_proc WHERE oid=original AND proowner=current_user::regrole
      AND NOT prosecdef AND provolatile='v'
      AND proacl=ARRAY[makeaclitem(proowner,proowner,'EXECUTE',false)]
      AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')=
        '8b7a5ad41096ced0d7bf2f0af2ea3bc0af2861b66fbbf1578387f0ce715d244c') THEN
    RAISE EXCEPTION 'Original confined repository binding writer required';
  END IF;
END
$preimage$;

CREATE FUNCTION cloud_accounts.record_repository_binding_operation_v3(
  operation_id uuid, actor uuid, org uuid, project text, app text, environment text,
  expected_binding uuid, approval_receipt_id uuid, evidence text,
  source_id text, source_name text, source_ref text, source_connection text, reviewed_commit text,
  delivery_method text, delivery_workflow text, github_receipt uuid, github_installation text, provider_valid_until timestamptz
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $record$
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
$record$;

CREATE OR REPLACE FUNCTION cloud_accounts.record_repository_binding_operation_v2(
  operation_id uuid, actor uuid, org uuid, project text, app text, environment text,
  expected_binding uuid, approval_receipt_id uuid, evidence text,
  source_id text, source_name text, source_ref text, source_connection text, reviewed_commit text,
  delivery_method text, delivery_workflow text
) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $legacy$
  SELECT cloud_accounts.record_repository_binding_operation_v3(
    operation_id,actor,org,project,app,environment,expected_binding,approval_receipt_id,evidence,
    source_id,source_name,source_ref,source_connection,reviewed_commit,delivery_method,delivery_workflow,NULL,NULL,NULL)
$legacy$;

CREATE FUNCTION cloud_accounts.read_github_current_binding_receipt_v1(
  _actor uuid,_org uuid,_project text,_app text,_environment text
) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $receipt$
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
$receipt$;

REVOKE EXECUTE ON FUNCTION
  cloud_accounts.record_repository_binding_operation_v3(uuid,uuid,uuid,text,text,text,uuid,uuid,text,text,text,text,text,text,text,text,uuid,text,timestamptz),
  cloud_accounts.read_github_current_binding_receipt_v1(uuid,uuid,text,text,text)
FROM PUBLIC,paige_cloud_account_runtime;

DO $acl$
BEGIN
  IF (SELECT count(*) FROM pg_proc
    WHERE oid IN (
      'cloud_accounts.record_repository_binding_operation_v2(uuid,uuid,uuid,text,text,text,uuid,uuid,text,text,text,text,text,text,text,text)'::regprocedure,
      'cloud_accounts.record_repository_binding_operation_v3(uuid,uuid,uuid,text,text,text,uuid,uuid,text,text,text,text,text,text,text,text,uuid,text,timestamptz)'::regprocedure,
      'cloud_accounts.read_github_current_binding_receipt_v1(uuid,uuid,text,text,text)'::regprocedure)
    AND proacl=ARRAY[makeaclitem(proowner,proowner,'EXECUTE',false)])<>3 THEN
    RAISE EXCEPTION 'Repository binding qualification requires confined owner-only ACLs';
  END IF;
END
$acl$;
COMMIT;
