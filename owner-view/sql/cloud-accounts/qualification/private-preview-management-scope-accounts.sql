-- Project and recipient portion of the protected Preview transition. The
-- transaction also needs the original session, action grant, and unit lock.
BEGIN;

CREATE FUNCTION cloud_accounts.lock_private_preview_management_scope_v1(
  actor uuid, organization uuid, project text, application text, action text, recipient uuid
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $scope$
BEGIN
  IF current_user <> 'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation') <> 'read committed'
    OR (action IN ('share','revoke','close') AND (recipient IS NULL) = (action = 'close')) IS DISTINCT FROM true
  THEN RETURN false; END IF;

  PERFORM 1
  FROM cloud_accounts.registry_private_previews p
  JOIN cloud_accounts.registry_targets t USING (organization_id,project_id,application_id,environment_id)
  JOIN cloud_accounts.registry_grants g USING (organization_id,project_id)
  JOIN cloud_accounts.memberships m ON (m.organization_id,m.account_id) = (g.organization_id,g.account_id)
  WHERE (p.organization_id,p.project_id,p.application_id,p.environment_id,g.account_id) =
    (organization,project,application,'preview',actor) AND g.role = 'owner' AND m.revoked_at IS NULL
  FOR SHARE OF p,t,g,m;
  IF NOT FOUND THEN RETURN false; END IF;

  IF action = 'share' THEN
    PERFORM 1 FROM cloud_accounts.registry_grants g
    JOIN cloud_accounts.memberships m ON (m.organization_id,m.account_id) = (g.organization_id,g.account_id)
    WHERE (g.organization_id,g.project_id,g.account_id) = (organization,project,recipient) AND m.revoked_at IS NULL
    FOR SHARE OF g,m;
    IF NOT FOUND THEN RETURN false; END IF;
  END IF;
  RETURN true;
END;
$scope$;

REVOKE ALL ON FUNCTION cloud_accounts.lock_private_preview_management_scope_v1(uuid,uuid,text,text,text,uuid)
  FROM PUBLIC, paige_cloud_account_runtime;
DO $acl$
BEGIN
  IF current_user <> 'paige_cloud_accounts_owner' OR pg_is_in_recovery() OR NOT EXISTS (
    SELECT FROM pg_proc f JOIN pg_roles r ON r.oid = f.proowner
    WHERE f.oid = 'cloud_accounts.lock_private_preview_management_scope_v1(uuid,uuid,text,text,text,uuid)'::regprocedure
      AND r.rolname = current_user AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND f.proacl = ARRAY[makeaclitem(f.proowner,f.proowner,'EXECUTE',false)]
  ) THEN RAISE EXCEPTION 'Preview management scope requires original Accounts custody'; END IF;
END;
$acl$;
COMMIT;
