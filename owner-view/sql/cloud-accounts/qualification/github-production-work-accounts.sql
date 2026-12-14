-- Add the production branch under the confined Accounts owner. The existing
-- Preview registration bodies and grants remain in place. No login or grant is added.
DO $preimage$
BEGIN
  IF current_user <> 'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR NOT EXISTS (SELECT FROM pg_roles r JOIN pg_namespace n ON n.nspowner=r.oid WHERE n.nspname='cloud_accounts'
      AND r.oid=current_user::regrole AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls))
    OR (SELECT count(*) FROM pg_proc p WHERE p.oid IN (
      'cloud_accounts.read_github_standing_work_principal_v1(uuid,jsonb)'::regprocedure,
      'cloud_accounts.lock_github_standing_work_registration_v1(uuid,jsonb)'::regprocedure)
      AND p.proowner=current_user::regrole AND p.prosecdef)<>2
  THEN RAISE EXCEPTION 'Original confined Accounts registration required'; END IF;
END
$preimage$;

DO $binding_family$
DECLARE
  prior text;
BEGIN
  LOCK TABLE cloud_accounts.repository_bindings IN ACCESS EXCLUSIVE MODE;
  SELECT pg_get_expr(conbin,conrelid) INTO STRICT prior FROM pg_constraint
    WHERE conrelid='cloud_accounts.repository_bindings'::regclass
      AND conname='repository_bindings_delivery_method' AND contype='c' AND convalidated;
  IF position('paige-github-app.v1' IN prior)=0 OR position('production' IN prior)>0
  THEN RAISE EXCEPTION 'Original GitHub binding family differs'; END IF;
  ALTER TABLE cloud_accounts.repository_bindings DROP CONSTRAINT repository_bindings_delivery_method;
  EXECUTE 'ALTER TABLE cloud_accounts.repository_bindings ADD CONSTRAINT repository_bindings_delivery_method CHECK (('
    || prior || $condition$) OR (delivery_method='paige-github-app.v1' AND environment_id='production'
      AND connection_arn IS NULL AND workflow_path IS NULL AND github_installation_receipt_id IS NOT NULL))$condition$;
END
$binding_family$;

-- Unlocked locator only. It conveys no authority before native identity and
-- the original Accounts/Trust checks are locked by the registrar.
CREATE FUNCTION cloud_accounts.read_github_production_work_principal_v1(_operation uuid,_claim jsonb)
RETURNS uuid LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $principal$
  SELECT i.requester
  FROM cloud_accounts.repository_bindings b
  JOIN cloud_accounts.github_repository_installation_receipts i ON i.id=b.github_installation_receipt_id
  WHERE b.id::text=_claim->>'bindingId' AND b.revoked_at IS NULL
    AND b.delivery_method='paige-github-app.v1' AND b.environment_id='production'
    AND (b.organization_id::text,b.project_id,b.application_id,b.environment_id,b.repository_id,b.ref)
      =(_claim->>'organization',_claim->>'project',_claim->>'application',_claim->>'environment',_claim->>'repositoryId',_claim->>'ref')
    AND (i.organization_id,i.project_id,i.application_id,i.environment_id,i.repository_id,i.repository,i.installation_id)
      =(b.organization_id,b.project_id,b.application_id,b.environment_id,b.repository_id,lower(b.repository),_claim->>'installationId')
    AND i.recorded_at<=b.recorded_at AND _claim->>'commit' ~ '^[a-f0-9]{40}$' AND _claim->>'commit'<>repeat('0',40)
    AND cloud_accounts.github_build_operation_id_v1(b.organization_id,b.id,b.ref,_claim->>'commit')=_operation
$principal$;

CREATE FUNCTION cloud_accounts.lock_github_production_work_authority_v1(_operation uuid,_claim jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $effect$
DECLARE
  candidate uuid;
  tenant uuid;
  membership_revision uuid;
  project_revision uuid;
  authority jsonb;
  cutoff timestamptz;
  funding_until timestamptz;
  funding oid;
  uuid_pattern constant text := '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$';
  claim_keys constant text[] := ARRAY['organization','project','application','environment','bindingId','installationId',
    'repositoryId','ref','commit','grantId','grantGeneration'];
BEGIN
  IF current_user <> 'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation')<>'read committed' OR _operation IS NULL
    OR jsonb_typeof(_claim) IS DISTINCT FROM 'object' OR pg_column_size(_claim)>4096
    OR NOT (_claim ?& claim_keys) OR _claim-claim_keys<>'{}'::jsonb
    OR EXISTS (SELECT FROM jsonb_each(_claim) WHERE jsonb_typeof(value)<>'string')
    OR _claim->>'environment'<>'production' OR _claim->>'organization' !~ uuid_pattern
    OR _claim->>'bindingId' !~ uuid_pattern OR _claim->>'grantId' !~ uuid_pattern
  THEN RETURN NULL; END IF;
  candidate := cloud_accounts.read_github_production_work_principal_v1(_operation,_claim);
  IF candidate IS NULL THEN RETURN NULL; END IF;
  tenant := (_claim->>'organization')::uuid;

  SELECT m.work_authority_revision,g.work_authority_revision INTO membership_revision,project_revision
  FROM cloud_accounts.memberships m JOIN cloud_accounts.registry_grants g
    ON (g.organization_id,g.account_id)=(m.organization_id,m.account_id)
  WHERE (m.organization_id,m.account_id,g.project_id)=(tenant,candidate,_claim->>'project')
    AND m.revoked_at IS NULL AND g.role='owner' FOR SHARE OF m,g;
  IF NOT FOUND OR membership_revision IS NULL OR project_revision IS NULL THEN RETURN NULL; END IF;

  PERFORM 1 FROM cloud_accounts.registry_targets t JOIN cloud_accounts.registry_applications a
    ON (t.organization_id,t.project_id,t.application_id)=(a.organization_id,a.project_id,a.id)
  JOIN cloud_accounts.repository_bindings b
    ON (b.organization_id,b.project_id,b.application_id,b.environment_id)=(t.organization_id,t.project_id,t.application_id,t.environment_id)
  JOIN cloud_accounts.github_repository_installation_receipts i ON i.id=b.github_installation_receipt_id
  WHERE (t.organization_id,t.project_id,t.application_id,t.environment_id)=(tenant,_claim->>'project',_claim->>'application','production')
    AND b.id=(_claim->>'bindingId')::uuid AND b.revoked_at IS NULL AND b.delivery_method='paige-github-app.v1'
    AND lower(b.repository)=lower(a.source_repository)
    AND (b.repository_id,b.ref)=(_claim->>'repositoryId',_claim->>'ref')
    AND (i.organization_id,i.project_id,i.application_id,i.environment_id,i.repository_id,i.repository,i.installation_id)
      =(b.organization_id,b.project_id,b.application_id,b.environment_id,b.repository_id,lower(b.repository),_claim->>'installationId')
    AND i.requester=candidate AND i.recorded_at<=b.recorded_at
    AND cloud_accounts.github_build_operation_id_v1(tenant,b.id,b.ref,_claim->>'commit')=_operation
  FOR SHARE OF t,a,b,i;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF NOT EXISTS (SELECT FROM pg_namespace n WHERE n.nspname='paige_trust' AND has_schema_privilege(n.oid,'USAGE'))
    OR has_function_privilege(to_regprocedure('paige_trust.lock_github_production_review_v1(uuid,uuid,uuid,jsonb)')::oid,'EXECUTE')
      IS DISTINCT FROM true THEN RETURN NULL; END IF;
  authority := paige_trust.lock_github_production_review_v1((_claim->>'grantId')::uuid,_operation,candidate,
    _claim-ARRAY['grantId','grantGeneration']);
  IF authority IS NULL OR authority#>>'{authority,generation}' IS DISTINCT FROM _claim->>'grantGeneration'
    OR authority#>>'{authority,accountsMembershipRevision}' IS DISTINCT FROM membership_revision::text
    OR authority#>>'{authority,accountsProjectGrantRevision}' IS DISTINCT FROM project_revision::text
    OR (authority#>>'{authority,fundingReservationId}' ~ uuid_pattern) IS DISTINCT FROM true THEN RETURN NULL; END IF;
  cutoff := (authority->>'validUntil')::timestamptz;

  -- The funding link must be the current authoritative reservation for the same
  -- tenant, operation and build purpose. Absence fails closed before Work.
  funding := to_regprocedure('cloud_accounts.lock_github_production_work_funding_v1(uuid,uuid,uuid)');
  IF NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid=funding AND p.proowner=current_user::regrole
    AND p.prokind='f' AND p.provolatile='v' AND NOT p.proretset AND p.prorettype='timestamptz'::regtype
    AND coalesce(p.proacl,acldefault('f',p.proowner))=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])
  THEN RETURN NULL; END IF;
  funding_until := cloud_accounts.lock_github_production_work_funding_v1(tenant,_operation,
    (authority#>>'{authority,fundingReservationId}')::uuid);
  IF (isfinite(cutoff) AND cutoff>clock_timestamp() AND isfinite(funding_until) AND funding_until>clock_timestamp())
    IS DISTINCT FROM true THEN RETURN NULL; END IF;
  RETURN authority||jsonb_build_object('actor',candidate,'validUntil',least(cutoff,funding_until));
END
$effect$;

CREATE FUNCTION cloud_accounts.lock_github_production_review_admission_v1(
  _viewer uuid,_review uuid,_operation uuid,_native_actor uuid,_claim jsonb,_review_evidence text,_ci_evidence text
) RETURNS timestamptz LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $admit$
DECLARE
  verified jsonb;
BEGIN
  IF num_nonnulls(_viewer,_review,_operation,_native_actor,_claim,_review_evidence,_ci_evidence)<>7
    OR _viewer IS DISTINCT FROM _native_actor THEN RETURN NULL; END IF;
  verified := cloud_accounts.lock_github_production_work_authority_v1(_operation,_claim);
  IF verified IS NULL OR verified->>'actor' IS DISTINCT FROM _native_actor::text
    OR verified#>>'{authority,reviewId}' IS DISTINCT FROM _review::text
    OR verified#>>'{authority,reviewEvidenceSha256}' IS DISTINCT FROM _review_evidence
    OR verified#>>'{authority,ciEvidenceSha256}' IS DISTINCT FROM _ci_evidence THEN RETURN NULL; END IF;
  RETURN (verified->>'validUntil')::timestamptz;
END
$admit$;

CREATE FUNCTION cloud_accounts.lock_github_production_work_read_v1(
  _viewer uuid,_review uuid,_tenant uuid,_native_actor uuid,_operation uuid,_work uuid,_source jsonb
) RETURNS timestamptz LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $saved$
BEGIN
  IF pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_viewer,_review,_tenant,_native_actor,_operation,_source)<>6
    OR jsonb_typeof(_source) IS DISTINCT FROM 'object' OR pg_column_size(_source)>4096
    OR _viewer IS DISTINCT FROM _native_actor OR _source->>'organization' IS DISTINCT FROM _tenant::text
    OR _source->>'environment' IS DISTINCT FROM 'production' THEN RETURN NULL; END IF;
  PERFORM 1 FROM cloud_accounts.memberships m JOIN cloud_accounts.registry_grants g
    ON (g.organization_id,g.account_id)=(m.organization_id,m.account_id)
  JOIN cloud_accounts.registry_targets t ON (t.organization_id,t.project_id)=(g.organization_id,g.project_id)
  WHERE (m.organization_id,m.account_id,g.project_id,t.application_id,t.environment_id)
    =(_tenant,_viewer,_source->>'project',_source->>'application','production')
    AND m.revoked_at IS NULL FOR SHARE OF m,g,t;
  IF NOT FOUND OR NOT EXISTS (SELECT FROM pg_namespace n WHERE n.nspname='paige_trust' AND has_schema_privilege(n.oid,'USAGE'))
    OR has_function_privilege(to_regprocedure('paige_trust.lock_github_production_review_read_v1(uuid,uuid,uuid,jsonb)')::oid,'EXECUTE')
      IS DISTINCT FROM true THEN RETURN NULL; END IF;
  RETURN paige_trust.lock_github_production_review_read_v1(_review,_operation,_native_actor,_source);
END
$saved$;

DO $delegate$
DECLARE
  principal text:=pg_get_functiondef('cloud_accounts.read_github_standing_work_principal_v1(uuid,jsonb)'::regprocedure);
  registration text:=pg_get_functiondef('cloud_accounts.lock_github_standing_work_registration_v1(uuid,jsonb)'::regprocedure);
  principal_anchor text:=$p$SELECT i.requester$p$;
  principal_where text:=$p$WHERE b.id = CASE$p$;
  registration_anchor text:=$r$BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' OR pg_is_in_recovery()$r$;
BEGIN
  IF (length(principal)-length(replace(principal,principal_anchor,'')))<>length(principal_anchor)
    OR (length(principal)-length(replace(principal,principal_where,'')))<>length(principal_where)
    OR (length(registration)-length(replace(registration,registration_anchor,'')))<>length(registration_anchor)
  THEN RAISE EXCEPTION 'Original GitHub Accounts projection differs'; END IF;
  principal := replace(principal,principal_where,$p$WHERE _claim->>'environment' IS DISTINCT FROM 'production' AND b.id = CASE$p$);
  EXECUTE replace(principal,principal_anchor,$p$SELECT cloud_accounts.read_github_production_work_principal_v1(_operation,_claim)
  WHERE _claim->>'environment'='production'
  UNION ALL
  SELECT i.requester$p$);
  EXECUTE replace(registration,registration_anchor,$r$BEGIN
  IF _claim->>'environment'='production' THEN
    snapshot := cloud_accounts.lock_github_production_work_authority_v1(_operation,_claim);
    IF snapshot IS NOT NULL THEN
      RETURN QUERY SELECT _operation,(_claim->>'organization')::uuid,(snapshot->>'actor')::uuid,
        _claim,(snapshot->>'validUntil')::timestamptz;
    END IF;
    RETURN;
  END IF;
  IF current_setting('transaction_isolation') <> 'read committed' OR pg_is_in_recovery()$r$);
END
$delegate$;

REVOKE ALL ON FUNCTION cloud_accounts.read_github_production_work_principal_v1(uuid,jsonb),
  cloud_accounts.lock_github_production_work_authority_v1(uuid,jsonb),
  cloud_accounts.lock_github_production_review_admission_v1(uuid,uuid,uuid,uuid,jsonb,text,text),
  cloud_accounts.lock_github_production_work_read_v1(uuid,uuid,uuid,uuid,uuid,uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role,paige_cloud_account_runtime;

DO $acl$
BEGIN
  IF (SELECT count(*) FROM pg_proc p WHERE p.oid IN (
      'cloud_accounts.read_github_production_work_principal_v1(uuid,jsonb)'::regprocedure,
      'cloud_accounts.lock_github_production_work_authority_v1(uuid,jsonb)'::regprocedure,
      'cloud_accounts.lock_github_production_review_admission_v1(uuid,uuid,uuid,uuid,jsonb,text,text)'::regprocedure,
      'cloud_accounts.lock_github_production_work_read_v1(uuid,uuid,uuid,uuid,uuid,uuid,jsonb)'::regprocedure)
      AND p.proowner=current_user::regrole AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])<>4
  THEN RAISE EXCEPTION 'Production Accounts functions require owner-only ACLs'; END IF;
END
$acl$;
