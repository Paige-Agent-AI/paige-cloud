BEGIN;

-- Keep one environment binding and one guarded transition path for both methods.
ALTER TABLE cloud_accounts.repository_bindings
  ALTER COLUMN connection_arn DROP NOT NULL,
  ADD COLUMN delivery_method text NOT NULL DEFAULT 'codeconnections.v1',
  ADD COLUMN workflow_path text,
  ADD CONSTRAINT repository_bindings_delivery_method CHECK (
    (delivery_method = 'codeconnections.v1' AND connection_arn IS NOT NULL AND workflow_path IS NULL)
    OR (delivery_method = 'github-actions-oidc.v1' AND connection_arn IS NULL AND workflow_path IS NOT NULL
        AND workflow_path ~ '^\.github/workflows/[A-Za-z0-9][A-Za-z0-9_.-]{0,119}\.ya?ml$')
  );

-- The operator receives the original authorization and verified evidence before
-- calling this function. The account runtime cannot execute it.
CREATE FUNCTION cloud_accounts.record_repository_binding_operation_v2(
  operation_id uuid, actor uuid, org uuid, project text, app text, environment text,
  expected_binding uuid, approval_receipt_id uuid, evidence text,
  source_id text, source_name text, source_ref text, source_connection text, reviewed_commit text,
  delivery_method text, delivery_workflow text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  registered_source text;
  prior cloud_accounts.repository_binding_operations%ROWTYPE;
  current_binding cloud_accounts.repository_bindings%ROWTYPE;
  recorded_binding uuid;
  intent_data jsonb;
  revoking boolean := source_id IS NULL;
BEGIN
  -- Following the target lock, the next statement must see the preceding
  -- transition's committed rows across every supported writer.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RETURN jsonb_build_object('error', 'unsupported_transaction_isolation');
  END IF;

  IF operation_id IS NULL OR approval_receipt_id IS NULL OR evidence IS NULL OR evidence !~ '^[a-f0-9]{64}$' OR
     (revoking AND (expected_binding IS NULL OR
       num_nonnulls(source_name, source_ref, source_connection, reviewed_commit, delivery_method, delivery_workflow) <> 0)) OR
     (NOT revoking AND (
       num_nonnulls(source_name, source_ref, reviewed_commit, delivery_method) <> 4 OR
       source_id !~ '^[1-9][0-9]{0,19}$' OR
       source_name !~ '^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}/[a-zA-Z0-9_.-]{1,100}$' OR
       source_ref !~ '^refs/heads/[A-Za-z0-9][A-Za-z0-9_/-]{0,119}$' OR source_ref ~ '//|/$|/-' OR
       reviewed_commit !~ '^[a-f0-9]{40}$' OR
       delivery_method NOT IN ('codeconnections.v1', 'github-actions-oidc.v1') OR
       (delivery_method = 'codeconnections.v1' AND
         (source_connection IS NULL OR source_connection !~
           '^arn:aws:(codeconnections|codestar-connections):us-east-2:[0-9]{12}:connection/[a-f0-9-]{36}$'
           OR delivery_workflow IS NOT NULL)) OR
       (delivery_method = 'github-actions-oidc.v1' AND (source_connection IS NOT NULL OR
         delivery_workflow IS NULL OR delivery_workflow !~ '^\.github/workflows/[A-Za-z0-9][A-Za-z0-9_.-]{0,119}\.ya?ml$')))) THEN
    RETURN jsonb_build_object('error', 'invalid_binding_operation');
  END IF;

  PERFORM 1 FROM cloud_accounts.registry_grants g JOIN cloud_accounts.memberships m
    ON m.organization_id = g.organization_id AND m.account_id = g.account_id
    WHERE g.organization_id = org AND g.project_id = project AND g.account_id = actor
      AND g.role = 'owner' AND m.revoked_at IS NULL FOR SHARE OF g, m;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT a.source_repository INTO registered_source FROM cloud_accounts.registry_targets t
    JOIN cloud_accounts.registry_applications a
      ON a.organization_id = t.organization_id AND a.project_id = t.project_id AND a.id = t.application_id
    WHERE t.organization_id = org AND t.project_id = project AND t.application_id = app
      AND t.environment_id = environment FOR UPDATE OF t;
  IF NOT FOUND THEN RETURN NULL; END IF;

  intent_data := jsonb_build_object('expectedBinding', expected_binding, 'repositoryId', source_id,
    'repository', source_name, 'ref', source_ref, 'connection', source_connection, 'reviewedCommit', reviewed_commit);
  -- Keep the original intent exact for existing CodeConnections and revocation receipts.
  IF delivery_method = 'github-actions-oidc.v1' THEN
    intent_data := intent_data || jsonb_build_object('deliveryMethod', delivery_method, 'workflowPath', delivery_workflow);
  END IF;
  SELECT * INTO prior FROM cloud_accounts.repository_binding_operations r WHERE r.id = operation_id;
  IF FOUND THEN
    IF (prior.organization_id, prior.project_id, prior.application_id, prior.environment_id, prior.requester,
        prior.authorization_receipt, prior.evidence_sha256, prior.intent)
       IS DISTINCT FROM (org, project, app, environment, actor, approval_receipt_id, evidence, intent_data) THEN
      RETURN jsonb_build_object('error', 'binding_operation_conflict');
    END IF;
    RETURN jsonb_build_object('operationId', operation_id, 'bindingId', prior.result_binding_id, 'replayed', true);
  END IF;

  SELECT * INTO current_binding FROM cloud_accounts.repository_bindings b WHERE b.organization_id = org
    AND b.project_id = project AND b.application_id = app AND b.environment_id = environment AND b.revoked_at IS NULL;
  IF current_binding.id IS DISTINCT FROM expected_binding THEN
    RETURN jsonb_build_object('error', 'binding_changed');
  END IF;
  IF NOT revoking AND (registered_source IS NULL OR lower(registered_source) <> lower(source_name) OR
    EXISTS (SELECT 1 FROM cloud_accounts.repository_bindings b
      WHERE b.organization_id = org AND b.project_id = project AND b.application_id = app
        AND b.environment_id = environment AND lower(b.repository) = lower(source_name) AND b.repository_id <> source_id)) THEN
    RETURN jsonb_build_object('error', 'repository_identity_conflict');
  END IF;

  IF expected_binding IS NOT NULL THEN
    UPDATE cloud_accounts.repository_bindings SET revoked_at = clock_timestamp() WHERE id = expected_binding;
  END IF;
  IF NOT revoking THEN
    INSERT INTO cloud_accounts.repository_bindings (
      organization_id, project_id, application_id, environment_id, repository_id, repository, ref, connection_arn,
      delivery_method, workflow_path
    ) VALUES (org, project, app, environment, source_id, source_name, source_ref, source_connection,
      delivery_method, delivery_workflow)
    RETURNING id INTO recorded_binding;
  END IF;
  INSERT INTO cloud_accounts.repository_binding_operations (
    id, organization_id, project_id, application_id, environment_id, requester,
    authorization_receipt, evidence_sha256, intent, result_binding_id
  ) VALUES (operation_id, org, project, app, environment, actor, approval_receipt_id, evidence, intent_data, recorded_binding);
  RETURN jsonb_build_object('operationId', operation_id, 'bindingId', recorded_binding, 'replayed', false);
EXCEPTION WHEN unique_violation THEN
  -- Conflicting operation or approval reuse rolls back the entire transition.
  RETURN jsonb_build_object('error', 'binding_operation_conflict');
END
$$;

REVOKE EXECUTE ON FUNCTION cloud_accounts.record_repository_binding_operation_v2(
  uuid, uuid, uuid, text, text, text, uuid, uuid, text, text, text, text, text, text, text, text
) FROM PUBLIC, paige_cloud_account_runtime;

CREATE OR REPLACE FUNCTION cloud_accounts.record_repository_binding_operation(
  operation_id uuid, actor uuid, org uuid, project text, app text, environment text,
  expected_binding uuid, approval_receipt_id uuid, evidence text,
  source_id text, source_name text, source_ref text, source_connection text, reviewed_commit text
) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT cloud_accounts.record_repository_binding_operation_v2(
    operation_id, actor, org, project, app, environment, expected_binding, approval_receipt_id, evidence,
    source_id, source_name, source_ref, source_connection, reviewed_commit,
    CASE WHEN source_id IS NOT NULL THEN 'codeconnections.v1' END, NULL
  )
$$;

-- A scoped read keeps the legacy response shape and exposes only the OIDC
-- mechanism and workflow where applicable. Provider policy and objects stay private.
CREATE OR REPLACE FUNCTION cloud_accounts.read_repository_binding(actor uuid, org uuid, project text, app text, environment text)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('binding', CASE WHEN b.id IS NOT NULL THEN jsonb_build_object(
    'repository', b.repository, 'repositoryId', b.repository_id, 'ref', b.ref, 'recordedAt', b.recorded_at
  ) || CASE WHEN b.delivery_method = 'github-actions-oidc.v1' THEN jsonb_build_object(
    'deliveryMethod', b.delivery_method, 'workflowPath', b.workflow_path
  ) ELSE '{}'::jsonb END END)
  FROM cloud_accounts.registry_targets t
  JOIN cloud_accounts.registry_grants g USING (organization_id, project_id)
  JOIN cloud_accounts.memberships m ON m.organization_id = g.organization_id AND m.account_id = g.account_id
  JOIN cloud_accounts.registry_applications a
    ON a.organization_id = t.organization_id AND a.project_id = t.project_id AND a.id = t.application_id
  LEFT JOIN cloud_accounts.repository_bindings b
    ON b.organization_id = t.organization_id AND b.project_id = t.project_id AND b.application_id = t.application_id
    AND b.environment_id = t.environment_id AND b.revoked_at IS NULL AND lower(b.repository) = lower(a.source_repository)
  WHERE t.organization_id = org AND t.project_id = project AND t.application_id = app
    AND t.environment_id = environment AND g.account_id = actor AND m.revoked_at IS NULL
$$;

CREATE TABLE cloud_accounts.repository_source_admissions (
  id uuid PRIMARY KEY,
  binding_id uuid NOT NULL REFERENCES cloud_accounts.repository_bindings(id),
  requester uuid NOT NULL REFERENCES cloud_accounts.accounts(id),
  rail_receipt uuid NOT NULL UNIQUE,
  evidence_sha256 text NOT NULL CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$'),
  proof jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX repository_source_admissions_binding ON cloud_accounts.repository_source_admissions (binding_id);
REVOKE ALL ON cloud_accounts.repository_source_admissions FROM PUBLIC, paige_cloud_account_runtime;

-- Record a verified GitHub workflow and immutable S3 version under the binding.
-- Only the reviewed operator may call this function after independently verifying
-- the original Rail receipt and provider proof. No storage or build effect occurs here.
CREATE FUNCTION cloud_accounts.record_repository_source_admission_v1(
  operation_id uuid, actor uuid, org uuid, project text, app text, environment text,
  expected_binding uuid, rail_receipt_id uuid, evidence text, source_proof jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  prior cloud_accounts.repository_source_admissions%ROWTYPE;
  binding cloud_accounts.repository_bindings%ROWTYPE;
  registered_source text;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RETURN jsonb_build_object('error', 'unsupported_transaction_isolation');
  END IF;

  IF operation_id IS NULL OR expected_binding IS NULL OR rail_receipt_id IS NULL
    OR evidence IS NULL OR evidence !~ '^[a-f0-9]{64}$'
    OR jsonb_typeof(source_proof) IS DISTINCT FROM 'object' THEN
    RETURN jsonb_build_object('error', 'invalid_source_proof');
  END IF;

  IF EXISTS (SELECT FROM jsonb_each(source_proof) field WHERE jsonb_typeof(field.value) <> 'string')
    OR source_proof - ARRAY['repositoryId', 'ref', 'workflowPath', 'workflowRunId', 'runAttempt',
      'workflowCommit', 'sourceCommit', 'bucket', 'key', 'versionId', 'byteCount', 'sha256'] <> '{}'::jsonb
    OR num_nonnulls(source_proof->>'repositoryId', source_proof->>'ref', source_proof->>'workflowPath',
      source_proof->>'workflowRunId', source_proof->>'runAttempt', source_proof->>'workflowCommit',
      source_proof->>'sourceCommit', source_proof->>'bucket', source_proof->>'key', source_proof->>'versionId',
      source_proof->>'byteCount', source_proof->>'sha256') <> 12
    OR source_proof->>'workflowRunId' !~ '^[1-9][0-9]{0,19}$'
    OR source_proof->>'runAttempt' !~ '^[1-9][0-9]{0,8}$'
    OR source_proof->>'workflowCommit' !~ '^[a-f0-9]{40}$'
    OR source_proof->>'sourceCommit' !~ '^[a-f0-9]{40}$'
    OR source_proof->>'bucket' !~ '^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$'
    OR length(source_proof->>'key') > 768
    OR source_proof->>'key' !~ '^[A-Za-z0-9][A-Za-z0-9._/-]*$'
    OR source_proof->>'key' ~ '(^|/)\.\.?(/|$)|//|/$'
    OR source_proof->>'versionId' = 'null'
    OR length(source_proof->>'versionId') > 1024
    OR source_proof->>'versionId' !~ '^[A-Za-z0-9._+=/-]+$'
    OR source_proof->>'byteCount' !~ '^[1-9][0-9]{0,17}$'
    OR source_proof->>'sha256' !~ '^[a-f0-9]{64}$' THEN
    RETURN jsonb_build_object('error', 'invalid_source_proof');
  END IF;

  PERFORM 1 FROM cloud_accounts.registry_grants g JOIN cloud_accounts.memberships m
    ON m.organization_id = g.organization_id AND m.account_id = g.account_id
    WHERE g.organization_id = org AND g.project_id = project AND g.account_id = actor
      AND g.role = 'owner' AND m.revoked_at IS NULL FOR SHARE OF g, m;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT a.source_repository INTO registered_source FROM cloud_accounts.registry_targets t
    JOIN cloud_accounts.registry_applications a
      ON a.organization_id = t.organization_id AND a.project_id = t.project_id AND a.id = t.application_id
    WHERE t.organization_id = org AND t.project_id = project AND t.application_id = app
      AND t.environment_id = environment FOR UPDATE OF t;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT * INTO binding FROM cloud_accounts.repository_bindings b WHERE b.id = expected_binding
    AND (b.organization_id, b.project_id, b.application_id, b.environment_id) = (org, project, app, environment);
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'binding_changed'); END IF;

  SELECT * INTO prior FROM cloud_accounts.repository_source_admissions r WHERE r.id = operation_id;
  IF FOUND THEN
    IF (prior.binding_id, prior.requester, prior.rail_receipt, prior.evidence_sha256, prior.proof)
       IS DISTINCT FROM (binding.id, actor, rail_receipt_id, evidence, source_proof) THEN
      RETURN jsonb_build_object('error', 'source_admission_conflict');
    END IF;
    RETURN jsonb_build_object('admissionId', prior.id, 'bindingId', binding.id, 'replayed', true);
  END IF;

  IF binding.revoked_at IS NOT NULL OR lower(binding.repository) IS DISTINCT FROM lower(registered_source) THEN
    RETURN jsonb_build_object('error', 'binding_changed');
  END IF;
  IF binding.delivery_method <> 'github-actions-oidc.v1' OR
     (binding.repository_id, binding.ref, binding.workflow_path) IS DISTINCT FROM
     (source_proof->>'repositoryId', source_proof->>'ref', source_proof->>'workflowPath') THEN
    RETURN jsonb_build_object('error', 'source_authority_mismatch');
  END IF;

  -- Replacement retains the target lock and history. It cannot readmit an
  -- archive version or workflow attempt already admitted for this target.
  IF EXISTS (
    SELECT 1 FROM cloud_accounts.repository_source_admissions r
    JOIN cloud_accounts.repository_bindings b ON b.id = r.binding_id
    WHERE (b.organization_id, b.project_id, b.application_id, b.environment_id) = (org, project, app, environment)
      AND ((r.proof->>'bucket', r.proof->>'key', r.proof->>'versionId') =
           (source_proof->>'bucket', source_proof->>'key', source_proof->>'versionId')
        OR (b.repository_id, r.proof->>'workflowRunId', r.proof->>'runAttempt') =
           (binding.repository_id, source_proof->>'workflowRunId', source_proof->>'runAttempt'))
  ) THEN
    RETURN jsonb_build_object('error', 'source_admission_conflict');
  END IF;

  INSERT INTO cloud_accounts.repository_source_admissions (id, binding_id, requester, rail_receipt, evidence_sha256, proof)
    VALUES (operation_id, binding.id, actor, rail_receipt_id, evidence, source_proof);
  RETURN jsonb_build_object('admissionId', operation_id, 'bindingId', binding.id, 'replayed', false);
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('error', 'source_admission_conflict');
END
$$;

REVOKE EXECUTE ON FUNCTION cloud_accounts.record_repository_source_admission_v1(
  uuid, uuid, uuid, text, text, text, uuid, uuid, text, jsonb
) FROM PUBLIC, paige_cloud_account_runtime;

COMMIT;
