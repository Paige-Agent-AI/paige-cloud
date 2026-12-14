BEGIN;
DO $owner$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR NOT EXISTS (SELECT FROM pg_namespace n JOIN pg_roles r ON r.oid=n.nspowner
      WHERE n.nspname='cloud_accounts' AND r.oid=current_user::regrole
        AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls))
  THEN RAISE EXCEPTION 'Original confined Accounts owner required'; END IF;
END
$owner$;

-- Resolve the eligible repository from the server-owned registry and the
-- current protected OAuth receipt. Return only what the customer needs to act.
CREATE FUNCTION cloud_accounts.read_github_production_connection_setup_v1(
  actor uuid, org uuid, project text, app text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $setup$
DECLARE
  registration jsonb;
  connection jsonb;
  eligible_repository text;
  repository_count bigint;
  installation_count bigint;
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation')<>'read committed' THEN RETURN NULL; END IF;
  registration := cloud_accounts.read_github_repository_installation_scope_v1(actor,org,project,app,'production');
  IF registration IS NULL THEN RETURN NULL; END IF;
  connection := cloud_accounts.read_github_current_binding_receipt_v1(actor,org,project,app,'production');
  IF connection IS NOT NULL THEN
    RETURN jsonb_build_object('phase','connected','repository',
      jsonb_build_object('name',registration->>'repository','id',connection->>'repositoryId'),'connection',connection);
  END IF;
  SELECT min(i.repository_id),count(DISTINCT i.repository_id),count(DISTINCT i.installation_id)
  INTO eligible_repository, repository_count, installation_count
  FROM cloud_accounts.github_repository_installation_receipts i
  WHERE (i.requester,i.organization_id,i.project_id,i.application_id,i.environment_id)=(actor,org,project,app,'production')
    AND i.repository=registration->>'repository' AND i.registration_witness=registration->>'witness'
    AND i.expires_at>clock_timestamp()
    AND (registration->>'repositoryId' IS NULL OR i.repository_id=registration->>'repositoryId');
  IF repository_count>1 OR installation_count>1 THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('phase',CASE WHEN eligible_repository IS NULL THEN 'authorization_required' ELSE 'review_required' END,
    'repository',jsonb_build_object('name',registration->>'repository','id',eligible_repository));
END
$setup$;
REVOKE ALL ON FUNCTION cloud_accounts.read_github_production_connection_setup_v1(uuid,uuid,text,text)
  FROM PUBLIC,paige_cloud_account_runtime;
COMMIT;
