-- Original Accounts custody for the production evidence verifier. No writer
-- login or executable grant is installed by this migration.
CREATE TABLE cloud_accounts.github_production_website_run_evidence (
  organization_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  project_id text NOT NULL,
  application_id text NOT NULL,
  environment_id text NOT NULL DEFAULT 'production' CHECK (environment_id='production'),
  initiating_actor uuid NOT NULL,
  review_id uuid NOT NULL,
  binding_id uuid NOT NULL,
  website jsonb NOT NULL,
  proof jsonb NOT NULL,
  valid_until timestamptz NOT NULL CHECK (isfinite(valid_until)),
  PRIMARY KEY (organization_id,operation_id),
  FOREIGN KEY (organization_id,project_id,application_id,environment_id)
    REFERENCES cloud_accounts.registry_targets(organization_id,project_id,application_id,environment_id)
);

CREATE FUNCTION cloud_accounts.record_github_production_website_run_evidence_v1(
  _actor uuid,_tenant uuid,_project text,_app text,_review uuid,_operation uuid,_binding uuid,
  _website jsonb,_proof jsonb,_provider_until timestamptz
) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $record$
DECLARE
  selection jsonb;
  claim jsonb;
  authority jsonb;
  workflow jsonb;
  source jsonb := _website->'source';
  artifact jsonb := _website->'artifact';
  limits jsonb := _website->'limits';
  inventory jsonb := _website->'inventory';
  pin jsonb := _proof->'automaticPin';
  cutoff timestamptz;
  prior cloud_accounts.github_production_website_run_evidence%ROWTYPE;
  fields constant text[] := ARRAY['source','artifact','limits','inventory','revision','staticOnly'];
  source_keys constant text[] := ARRAY['repositoryId','ref','commit','workflowId','runId','runAttempt'];
  hex constant text := '^[0-9a-f]{64}$';
  id constant text := '^[1-9][0-9]{0,15}$';
  uuid_pattern constant text := '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$';
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_actor,_tenant,_project,_app,_review,_operation,_binding,_website,_proof,_provider_until)<>10
    OR (isfinite(_provider_until) AND _provider_until>clock_timestamp()) IS DISTINCT FROM true
    OR jsonb_typeof(_website) IS DISTINCT FROM 'object' OR pg_column_size(_website)>540000
    OR NOT (_website ?& fields) OR _website-fields<>'{}'::jsonb OR (_website->>'revision' ~ hex) IS DISTINCT FROM true
    OR jsonb_typeof(_website->'staticOnly') IS DISTINCT FROM 'boolean'
    OR jsonb_typeof(source) IS DISTINCT FROM 'object' OR NOT (source ?& source_keys) OR source-source_keys<>'{}'::jsonb
    OR jsonb_typeof(artifact) IS DISTINCT FROM 'object' OR artifact-ARRAY['id','sha256']<>'{}'::jsonb
    OR jsonb_typeof(artifact->'id') IS DISTINCT FROM 'string' OR (artifact->>'id' ~ id) IS DISTINCT FROM true
    OR jsonb_typeof(artifact->'sha256') IS DISTINCT FROM 'string' OR (artifact->>'sha256' ~ hex) IS DISTINCT FROM true
    OR jsonb_typeof(limits) IS DISTINCT FROM 'object' OR limits-ARRAY['files','bytes']<>'{}'::jsonb
    OR jsonb_typeof(limits->'files') IS DISTINCT FROM 'number' OR (limits->>'files' ~ '^[1-9][0-9]{0,8}$') IS DISTINCT FROM true
    OR jsonb_typeof(limits->'bytes') IS DISTINCT FROM 'number' OR (limits->>'bytes' ~ '^[1-9][0-9]{0,14}$') IS DISTINCT FROM true
    OR jsonb_typeof(inventory) IS DISTINCT FROM 'array' OR inventory='[]'::jsonb OR pg_column_size(inventory)>524288
    OR jsonb_typeof(_proof) IS DISTINCT FROM 'object' OR pg_column_size(_proof)>2048
    OR _proof-ARRAY['reviewEvidenceSha256','ciEvidenceSha256','automaticPin']<>'{}'::jsonb
    OR (_proof->>'reviewEvidenceSha256' ~ hex) IS DISTINCT FROM true OR (_proof->>'ciEvidenceSha256' ~ hex) IS DISTINCT FROM true
    OR NOT EXISTS (SELECT FROM pg_namespace n WHERE n.nspname='paige_trust' AND has_schema_privilege(n.oid,'USAGE'))
    OR has_function_privilege(to_regprocedure('paige_trust.find_github_production_evidence_selection_v1(uuid,uuid,text,text,uuid)')::oid,
      'EXECUTE') IS DISTINCT FROM true THEN RETURN 'denied'; END IF;
  IF _proof ? 'automaticPin' THEN
    IF jsonb_typeof(pin) IS DISTINCT FROM 'object'
      OR pin-ARRAY['policyRevision','generation','mergedAt','mergeProofSha256']<>'{}'::jsonb
      OR (pin->>'policyRevision' ~ uuid_pattern AND pin->>'generation' ~ uuid_pattern
        AND pin->>'mergeProofSha256' ~ hex
        AND pin->>'mergedAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{9}Z$') IS DISTINCT FROM true
      OR pg_input_is_valid(pin->>'mergedAt','timestamptz') IS DISTINCT FROM true
    THEN RETURN 'denied'; END IF;
    IF (pin->>'mergedAt')::timestamptz>clock_timestamp() THEN RETURN 'denied'; END IF;
  END IF;
  IF EXISTS (SELECT FROM jsonb_each(source) WHERE jsonb_typeof(value)<>'string')
    OR EXISTS (SELECT FROM jsonb_each_text(source) WHERE key IN ('repositoryId','workflowId','runId','runAttempt') AND value !~ id)
  THEN RETURN 'denied'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('cloud_github_build:'||_tenant::text||':'||_operation::text,0));
  selection := paige_trust.find_github_production_evidence_selection_v1(_actor,_tenant,_project,_app,_review);
  claim := selection->'claim';
  IF selection->>'operationId' IS DISTINCT FROM _operation::text OR claim->>'bindingId' IS DISTINCT FROM _binding::text
    OR (claim->>'repositoryId',claim->>'ref',claim->>'commit') IS DISTINCT FROM
      (source->>'repositoryId',source->>'ref',source->>'commit') THEN RETURN 'denied'; END IF;
  authority := cloud_accounts.lock_github_production_work_authority_v1(_operation,claim);
  workflow := authority#>'{authority,evidence}';
  cutoff := least(_provider_until,(authority->>'validUntil')::timestamptz);
  IF authority->>'actor' IS DISTINCT FROM _actor::text OR authority#>>'{authority,reviewId}' IS DISTINCT FROM _review::text
    OR authority#>>'{authority,reviewEvidenceSha256}' IS DISTINCT FROM _proof->>'reviewEvidenceSha256'
    OR authority#>>'{authority,ciEvidenceSha256}' IS DISTINCT FROM _proof->>'ciEvidenceSha256'
    OR (workflow->>'workflowId',workflow->>'runId',workflow->>'runAttempt') IS DISTINCT FROM
      (source->>'workflowId',source->>'runId',source->>'runAttempt')
    OR (isfinite(cutoff) AND cutoff>clock_timestamp()) IS DISTINCT FROM true THEN RETURN 'denied'; END IF;

  -- Verify the same canonical ordered inventory as the static publisher. No
  -- staged or serving claim follows from this signed package description.
  IF jsonb_array_length(inventory)>(limits->>'files')::integer OR NOT EXISTS (
    SELECT FROM jsonb_array_elements(inventory) WITH ORDINALITY AS f(file,pos)
    HAVING bool_and((jsonb_typeof(file)='object' AND file-ARRAY['path','bytes','sha256']='{}'::jsonb
      AND jsonb_typeof(file->'path')='string' AND length(file->>'path')<=512 AND right(file->>'path',1)<>'.'
      AND file->>'path' ~ '^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*$'
      AND file->>'path' ~ '\.(html|css|js|mjs|json|txt|xml|webmanifest|svg|png|jpg|jpeg|webp|avif|gif|ico|woff|woff2|ttf)$'
      AND (file->>'path' !~* '^(api|app|auth|account|sign-in|signup|sign-up|verify-email|recover|reset-password)([/.-]|$)'
        OR (file->>'path'='account.html' AND _website->>'staticOnly'='true'))
      AND jsonb_typeof(file->'bytes')='number' AND file->>'bytes' ~ '^(0|[1-9][0-9]{0,14})$'
      AND jsonb_typeof(file->'sha256')='string' AND file->>'sha256' ~ hex) IS TRUE)
      AND count(DISTINCT lower(file->>'path'))=count(*) AND bool_or(file->>'path'='index.html')
      AND array_agg(file->>'path' ORDER BY pos)=array_agg(file->>'path' ORDER BY (file->>'path') COLLATE "C")
      AND sum(CASE WHEN file->>'bytes' ~ '^(0|[1-9][0-9]{0,14})$' THEN (file->>'bytes')::bigint END)<=(limits->>'bytes')::bigint
      AND encode(sha256(convert_to('['||string_agg('{"path":'||to_json(file->>'path')::text
        ||',"bytes":'||(file->>'bytes')||',"sha256":'||to_json(file->>'sha256')::text||'}',',' ORDER BY pos)||']','UTF8')),'hex')
        =_website->>'revision'
  ) THEN RETURN 'denied'; END IF;

  INSERT INTO cloud_accounts.github_production_website_run_evidence
    (organization_id,operation_id,project_id,application_id,initiating_actor,review_id,binding_id,website,proof,valid_until)
  VALUES (_tenant,_operation,_project,_app,_actor,_review,_binding,_website,_proof,cutoff)
  ON CONFLICT (organization_id,operation_id) DO NOTHING;
  IF FOUND THEN
    IF cutoff<=clock_timestamp() THEN RAISE EXCEPTION 'Production website evidence expired' USING ERRCODE='42501'; END IF;
    RETURN 'committed';
  END IF;
  SELECT * INTO prior FROM cloud_accounts.github_production_website_run_evidence r
  WHERE (r.organization_id,r.operation_id)=(_tenant,_operation) FOR SHARE;
  IF FOUND AND (prior.project_id,prior.application_id,prior.initiating_actor,prior.review_id,prior.binding_id,prior.website,prior.proof)
      =(_project,_app,_actor,_review,_binding,_website,_proof) AND prior.valid_until>clock_timestamp() THEN RETURN 'same'; END IF;
  RETURN 'denied';
END
$record$;

-- The website worker may use this projection only from the eventual confined
-- Accounts adapter. An existing Trust decision alone cannot authorize staging.
CREATE FUNCTION cloud_accounts.lock_github_production_website_run_state_v1(
  _actor uuid,_tenant uuid,_project text,_app text,_review uuid,_operation uuid
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $read$
DECLARE
  receipt cloud_accounts.github_production_website_run_evidence%ROWTYPE;
  selection jsonb;
  authority jsonb;
  cutoff timestamptz;
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_actor,_tenant,_project,_app,_review,_operation)<>6
    OR NOT EXISTS (SELECT FROM pg_namespace n WHERE n.nspname='paige_trust' AND has_schema_privilege(n.oid,'USAGE'))
    OR has_function_privilege(to_regprocedure('paige_trust.find_github_production_evidence_selection_v1(uuid,uuid,text,text,uuid)')::oid,
      'EXECUTE') IS DISTINCT FROM true THEN RETURN NULL; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('cloud_github_build:'||_tenant::text||':'||_operation::text,0));
  selection := paige_trust.find_github_production_evidence_selection_v1(_actor,_tenant,_project,_app,_review);
  IF selection->>'operationId' IS DISTINCT FROM _operation::text THEN RETURN NULL; END IF;
  authority := cloud_accounts.lock_github_production_work_authority_v1(_operation,selection->'claim');
  IF authority->>'actor' IS DISTINCT FROM _actor::text OR authority#>>'{authority,reviewId}' IS DISTINCT FROM _review::text
    THEN RETURN NULL; END IF;
  cutoff := (authority->>'validUntil')::timestamptz;
  IF (isfinite(cutoff) AND cutoff>clock_timestamp()) IS DISTINCT FROM true THEN RETURN NULL; END IF;

  SELECT * INTO receipt FROM cloud_accounts.github_production_website_run_evidence r
  WHERE (r.organization_id,r.operation_id)=(_tenant,_operation) FOR SHARE;
  IF NOT FOUND THEN RETURN CASE WHEN cutoff>clock_timestamp() THEN '{"status":"missing"}'::jsonb END; END IF;
  IF (receipt.project_id,receipt.application_id,receipt.initiating_actor,receipt.review_id,receipt.binding_id) IS DISTINCT FROM
      (_project,_app,_actor,_review,(selection#>>'{claim,bindingId}')::uuid)
    OR (receipt.proof->>'reviewEvidenceSha256',receipt.proof->>'ciEvidenceSha256') IS DISTINCT FROM
    (authority#>>'{authority,reviewEvidenceSha256}',authority#>>'{authority,ciEvidenceSha256}')
    OR (receipt.website#>>'{source,repositoryId}',receipt.website#>>'{source,ref}',receipt.website#>>'{source,commit}') IS DISTINCT FROM
      (selection#>>'{claim,repositoryId}',selection#>>'{claim,ref}',selection#>>'{claim,commit}')
    OR (receipt.website#>>'{source,workflowId}',receipt.website#>>'{source,runId}',receipt.website#>>'{source,runAttempt}') IS DISTINCT FROM
      (authority#>>'{authority,evidence,workflowId}',authority#>>'{authority,evidence,runId}',authority#>>'{authority,evidence,runAttempt}')
  THEN RETURN NULL; END IF;
  cutoff := least(receipt.valid_until,cutoff);
  IF (isfinite(cutoff) AND cutoff>clock_timestamp()) IS DISTINCT FROM true THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('source',receipt.website->'source','artifact',receipt.website->'artifact',
    'limits',receipt.website->'limits','toRevision',receipt.website->'revision','cutoff',cutoff);
END
$read$;

CREATE FUNCTION cloud_accounts.lock_github_production_website_run_evidence_v1(
  _actor uuid,_tenant uuid,_project text,_app text,_review uuid,_operation uuid
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $current$
DECLARE
  state jsonb;
BEGIN
  state := cloud_accounts.lock_github_production_website_run_state_v1(_actor,_tenant,_project,_app,_review,_operation);
  IF state ? 'source' THEN RETURN state; END IF;
  RETURN NULL;
END
$current$;

-- The original Work owner calls this inside its admission transaction, after
-- taking the operation and native identity locks. No table grant is required.
CREATE FUNCTION cloud_accounts.lock_github_production_website_review_admission_v1(
  _actor uuid,_review uuid,_operation uuid,_claim jsonb
) RETURNS timestamptz LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $admit$
DECLARE
  evidence jsonb;
BEGIN
  IF jsonb_typeof(_claim) IS DISTINCT FROM 'object' OR pg_column_size(_claim)>4096
    OR _claim->>'environment' IS DISTINCT FROM 'production'
    OR (_claim->>'organization' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') IS DISTINCT FROM true
  THEN RETURN NULL; END IF;
  evidence := cloud_accounts.lock_github_production_website_run_evidence_v1(
    _actor,(_claim->>'organization')::uuid,_claim->>'project',_claim->>'application',_review,_operation);
  IF evidence IS NULL OR (evidence#>>'{source,repositoryId}',evidence#>>'{source,ref}',evidence#>>'{source,commit}') IS DISTINCT FROM
    (_claim->>'repositoryId',_claim->>'ref',_claim->>'commit') THEN RETURN NULL; END IF;
  RETURN (evidence->>'cutoff')::timestamptz;
END
$admit$;

-- Work reads the pin before its first insert. It still validates the active
-- target generation under its own lock and never retrofits older Work.
CREATE FUNCTION cloud_accounts.read_github_production_website_automatic_admission_v1(
  _actor uuid,_tenant uuid,_project text,_app text,_review uuid,_operation uuid
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $automatic$
DECLARE
  evidence jsonb;
  pin jsonb;
BEGIN
  evidence := cloud_accounts.lock_github_production_website_run_evidence_v1(_actor,_tenant,_project,_app,_review,_operation);
  IF evidence IS NULL THEN RETURN NULL; END IF;
  SELECT r.proof->'automaticPin' INTO STRICT pin FROM cloud_accounts.github_production_website_run_evidence r
  WHERE (r.organization_id,r.operation_id)=(_tenant,_operation);
  IF pin IS NULL OR (evidence->>'cutoff')::timestamptz<=clock_timestamp() THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('cutoff',evidence->'cutoff','automaticPin',pin);
END
$automatic$;

REVOKE ALL ON cloud_accounts.github_production_website_run_evidence FROM PUBLIC;
REVOKE ALL ON FUNCTION cloud_accounts.record_github_production_website_run_evidence_v1(uuid,uuid,text,text,uuid,uuid,uuid,jsonb,jsonb,timestamptz),
  cloud_accounts.lock_github_production_website_run_state_v1(uuid,uuid,text,text,uuid,uuid),
  cloud_accounts.lock_github_production_website_run_evidence_v1(uuid,uuid,text,text,uuid,uuid),
  cloud_accounts.lock_github_production_website_review_admission_v1(uuid,uuid,uuid,jsonb),
  cloud_accounts.read_github_production_website_automatic_admission_v1(uuid,uuid,text,text,uuid,uuid)
  FROM PUBLIC;

DO $acl$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery() OR NOT EXISTS (
    SELECT FROM pg_class c JOIN pg_roles r ON r.oid=c.relowner
    WHERE c.oid='cloud_accounts.github_production_website_run_evidence'::regclass AND c.relowner=current_user::regrole
      AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND coalesce(c.relacl,acldefault('r',c.relowner))=acldefault('r',c.relowner)
  ) OR (SELECT count(*) FROM pg_proc f JOIN (VALUES
      ('cloud_accounts.record_github_production_website_run_evidence_v1(uuid,uuid,text,text,uuid,uuid,uuid,jsonb,jsonb,timestamptz)'::regprocedure,false),
      ('cloud_accounts.lock_github_production_website_run_state_v1(uuid,uuid,text,text,uuid,uuid)'::regprocedure,false),
      ('cloud_accounts.lock_github_production_website_run_evidence_v1(uuid,uuid,text,text,uuid,uuid)'::regprocedure,false),
      ('cloud_accounts.lock_github_production_website_review_admission_v1(uuid,uuid,uuid,jsonb)'::regprocedure,true),
      ('cloud_accounts.read_github_production_website_automatic_admission_v1(uuid,uuid,text,text,uuid,uuid)'::regprocedure,true)
    ) expected(entry,definer) ON f.oid=expected.entry
      WHERE f.proowner=current_user::regrole AND f.provolatile='v' AND f.prosecdef=expected.definer
        AND f.proacl=ARRAY[makeaclitem(f.proowner,f.proowner,'EXECUTE',false)])<>5
  THEN RAISE EXCEPTION 'Website evidence requires the original Accounts owner-only ACL'; END IF;
END
$acl$;
