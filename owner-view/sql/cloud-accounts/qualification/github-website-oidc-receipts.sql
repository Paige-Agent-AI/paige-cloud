-- Retains verified upload evidence only. Publication still requires the
-- original current Trust, Work, GitHub evidence reader and scope allowance.
DO $owner$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR NOT EXISTS (SELECT FROM pg_namespace n JOIN pg_roles r ON r.oid=n.nspowner
      WHERE n.nspname='cloud_accounts' AND r.oid=current_user::regrole AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls))
  THEN RAISE EXCEPTION 'Original confined Accounts owner required'; END IF;
END
$owner$;

CREATE TABLE cloud_accounts.github_website_oidc_receipts (
  binding_id uuid NOT NULL REFERENCES cloud_accounts.repository_bindings(id),
  run_id text NOT NULL CHECK (run_id ~ '^[1-9][0-9]{0,15}$'),
  run_attempt text NOT NULL CHECK (run_attempt ~ '^[1-9][0-9]{0,15}$'),
  receipt jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(binding_id,run_id,run_attempt)
);

-- Caller is the confined verifier above the provider transport. Neither a
-- live identity token nor a public request body belongs in this table.
CREATE FUNCTION cloud_accounts.record_github_website_oidc_receipt_v1(_receipt jsonb)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $record$
DECLARE
  binding uuid;
  scope jsonb := _receipt->'scope';
  verified timestamptz;
  prior jsonb;
  keys constant text[] := ARRAY['status','scope','bindingId','repositoryId','ref','commit','workflowId','runId','runAttempt',
    'artifactId','artifactSha256','tokenDigest','verifiedAt'];
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed'
    OR jsonb_typeof(_receipt) IS DISTINCT FROM 'object' OR pg_column_size(_receipt)>4096
    OR NOT (_receipt ?& keys) OR _receipt-keys<>'{}'::jsonb OR _receipt->>'status' IS DISTINCT FROM 'verified'
    OR EXISTS (SELECT FROM jsonb_each(_receipt-'scope') WHERE jsonb_typeof(value)<>'string')
    OR jsonb_typeof(scope) IS DISTINCT FROM 'object' OR scope->>'environment' IS DISTINCT FROM 'production'
    OR (_receipt->>'bindingId' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') IS DISTINCT FROM true
    OR (_receipt->>'commit' ~ '^[a-f0-9]{40}$') IS DISTINCT FROM true OR _receipt->>'commit'=repeat('0',40)
    OR (_receipt->>'tokenDigest' ~ '^[a-f0-9]{64}$') IS DISTINCT FROM true
    OR (_receipt->>'artifactSha256' ~ '^[a-f0-9]{64}$') IS DISTINCT FROM true
    OR EXISTS (SELECT FROM unnest(ARRAY['repositoryId','workflowId','runId','runAttempt','artifactId']) AS field(key)
      WHERE ((_receipt->>field.key) ~ '^[1-9][0-9]{0,15}$') IS DISTINCT FROM true)
    OR (_receipt->>'verifiedAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$') IS DISTINCT FROM true
  THEN RETURN false; END IF;
  BEGIN verified := (_receipt->>'verifiedAt')::timestamptz;
  EXCEPTION WHEN data_exception THEN RETURN false;
  END;
  IF verified>clock_timestamp() OR verified<clock_timestamp()-interval '10 minutes' THEN RETURN false; END IF;
  binding := (_receipt->>'bindingId')::uuid;
  PERFORM 1 FROM cloud_accounts.repository_bindings b
    JOIN cloud_accounts.registry_applications a ON (a.organization_id,a.project_id,a.id)=(b.organization_id,b.project_id,b.application_id)
    JOIN cloud_accounts.registry_targets t ON (t.organization_id,t.project_id,t.application_id,t.environment_id)=
      (b.organization_id,b.project_id,b.application_id,b.environment_id)
    WHERE b.id=binding AND b.revoked_at IS NULL AND b.environment_id='production' AND b.delivery_method='paige-github-app.v1'
      AND b.repository_id=_receipt->>'repositoryId' AND b.ref=_receipt->>'ref'
      AND lower(coalesce(t.production_repository,a.source_repository))=lower(b.repository)
      AND scope=jsonb_build_object('organization',b.organization_id,'project',b.project_id,'application',b.application_id,'environment','production')
    FOR SHARE OF a,b,t;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO cloud_accounts.github_website_oidc_receipts(binding_id,run_id,run_attempt,receipt)
    VALUES (binding,_receipt->>'runId',_receipt->>'runAttempt',_receipt) ON CONFLICT DO NOTHING;
  SELECT r.receipt INTO prior FROM cloud_accounts.github_website_oidc_receipts r
    WHERE (r.binding_id,r.run_id,r.run_attempt)=(binding,_receipt->>'runId',_receipt->>'runAttempt') FOR SHARE;
  RETURN (prior-ARRAY['verifiedAt','tokenDigest']) IS NOT DISTINCT FROM (_receipt-ARRAY['verifiedAt','tokenDigest']);
END
$record$;

CREATE FUNCTION cloud_accounts.read_github_website_oidc_receipt_v1(
  _binding uuid,_scope jsonb,_repository text,_ref text,_commit text,_workflow text,_run text,_attempt text,_artifact text,_sha256 text
) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $read$
  SELECT r.receipt-ARRAY['tokenDigest','verifiedAt'] FROM cloud_accounts.github_website_oidc_receipts r
  JOIN cloud_accounts.repository_bindings b ON b.id=r.binding_id
  JOIN cloud_accounts.registry_applications a ON (a.organization_id,a.project_id,a.id)=(b.organization_id,b.project_id,b.application_id)
  JOIN cloud_accounts.registry_targets t ON (t.organization_id,t.project_id,t.application_id,t.environment_id)=
    (b.organization_id,b.project_id,b.application_id,b.environment_id)
  WHERE (r.binding_id,r.run_id,r.run_attempt)=(_binding,_run,_attempt)
    AND (b.repository_id,b.ref)=(_repository,_ref) AND b.revoked_at IS NULL AND b.environment_id='production'
    AND lower(b.repository)=lower(coalesce(t.production_repository,a.source_repository)) AND b.delivery_method='paige-github-app.v1'
    AND r.receipt->'scope'=_scope AND r.receipt->>'commit'=_commit AND r.receipt->>'workflowId'=_workflow
    AND r.receipt->>'artifactId'=_artifact AND r.receipt->>'artifactSha256'=_sha256
    AND current_user='paige_cloud_accounts_owner' AND NOT pg_is_in_recovery() AND current_setting('transaction_isolation')='read committed'
  FOR SHARE OF a,b,t
$read$;

REVOKE ALL ON cloud_accounts.github_website_oidc_receipts FROM PUBLIC,anon,authenticated,service_role,paige_cloud_account_runtime;
REVOKE ALL ON FUNCTION cloud_accounts.record_github_website_oidc_receipt_v1(jsonb),
  cloud_accounts.read_github_website_oidc_receipt_v1(uuid,jsonb,text,text,text,text,text,text,text,text)
  FROM PUBLIC,anon,authenticated,service_role,paige_cloud_account_runtime;
