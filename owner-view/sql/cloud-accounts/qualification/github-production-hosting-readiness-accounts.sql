-- Private Accounts snapshot behind the current-session decision. The original
-- event and Work admission continue to own effect-time policy and funding.
BEGIN;

CREATE FUNCTION cloud_accounts.read_github_production_hosting_readiness_v1(
  actor uuid, organization uuid, project text, application text
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $readiness$
DECLARE
  target jsonb := jsonb_build_object('organization', organization, 'project', project,
    'application', application, 'environment', 'production');
  binding cloud_accounts.repository_bindings%ROWTYPE;
  policy cloud_accounts.github_production_website_event_policies%ROWTYPE;
  binding_evidence jsonb;
  policy_evidence jsonb;
  may_start boolean;
BEGIN
  IF current_user <> 'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation') <> 'read committed' THEN RETURN NULL; END IF;
  IF cloud_accounts.can_access_github_production_delivery_v1(actor, organization, project, application, 'read')
    IS DISTINCT FROM true THEN RETURN '{"state":"denied"}'; END IF;
  may_start := cloud_accounts.can_access_github_production_delivery_v1(actor, organization, project, application, 'start');

  SELECT b.* INTO binding
  FROM cloud_accounts.repository_bindings b
  JOIN cloud_accounts.registry_applications a ON (a.organization_id, a.project_id, a.id) =
    (b.organization_id, b.project_id, b.application_id)
  JOIN cloud_accounts.registry_targets t ON (t.organization_id,t.project_id,t.application_id,t.environment_id) =
    (b.organization_id,b.project_id,b.application_id,b.environment_id)
  WHERE (b.organization_id, b.project_id, b.application_id, b.environment_id) =
    (organization, project, application, 'production') AND b.revoked_at IS NULL
    AND lower(b.repository) = lower(coalesce(t.production_repository, a.source_repository))
  FOR SHARE OF b,a,t;

  IF FOUND THEN
    binding_evidence := jsonb_build_object('id', binding.id, 'scope', target);
    SELECT p.* INTO policy
    FROM cloud_accounts.github_production_website_event_policies p
    JOIN cloud_accounts.github_repository_installation_receipts i ON i.id = binding.github_installation_receipt_id
      AND (i.organization_id,i.project_id,i.application_id,i.environment_id,i.repository_id,i.repository) =
        (binding.organization_id,binding.project_id,binding.application_id,binding.environment_id,
          binding.repository_id,lower(binding.repository))
    WHERE p.binding_id = binding.id AND binding.delivery_method = 'paige-github-app.v1'
      AND i.recorded_at <= binding.recorded_at AND p.revoked_at IS NULL AND p.valid_until > clock_timestamp()
    FOR SHARE OF p,i;
    IF FOUND THEN
      policy_evidence := jsonb_build_object('id', policy.revision, 'bindingId', binding.id, 'scope', target,
        'validUntil', to_char(policy.valid_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
    END IF;
  END IF;

  RETURN jsonb_build_object('state', 'scoped', 'actor', actor, 'scope', target,
    'mayStart', may_start, 'binding', binding_evidence, 'policy', policy_evidence);
END;
$readiness$;

REVOKE ALL ON FUNCTION cloud_accounts.read_github_production_hosting_readiness_v1(uuid,uuid,text,text)
  FROM PUBLIC, paige_cloud_account_runtime;
DO $acl$
BEGIN
  IF current_user <> 'paige_cloud_accounts_owner' OR pg_is_in_recovery() OR NOT EXISTS (
    SELECT FROM pg_proc f JOIN pg_roles r ON r.oid = f.proowner
    WHERE f.oid = 'cloud_accounts.read_github_production_hosting_readiness_v1(uuid,uuid,text,text)'::regprocedure
      AND r.rolname = current_user AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND f.proacl = ARRAY[makeaclitem(f.proowner,f.proowner,'EXECUTE',false)]
  ) THEN RAISE EXCEPTION 'Hosting readiness requires original Accounts custody'; END IF;
END;
$acl$;
COMMIT;
