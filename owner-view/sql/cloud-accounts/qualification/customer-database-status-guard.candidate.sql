-- Qualification entry for the existing Accounts decision. The protected
-- deployment must assign its confined NOLOGIN owner and qualify its callers.
-- This candidate grants nothing and does not implement session authority.
BEGIN;

CREATE FUNCTION cloud_accounts.read_guarded_registered_database_status_v1(
  session_ref uuid, actor uuid, org uuid, project text, app text, env text, database_id text
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $guard$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles r
    WHERE r.rolname = current_user AND NOT (
      r.rolcanlogin OR r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication
    )
  ) THEN
    RETURN '{"state":"authority-unavailable"}';
  END IF;

  RETURN cloud_accounts.read_registered_database_status_decision_v1(
    session_ref, actor, org, project, app, env, database_id
  );
END;
$guard$;

REVOKE ALL ON FUNCTION cloud_accounts.read_guarded_registered_database_status_v1(uuid,uuid,uuid,text,text,text,text)
  FROM PUBLIC, paige_cloud_account_runtime;

DO $acl$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc p
    CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    WHERE p.oid = 'cloud_accounts.read_guarded_registered_database_status_v1(uuid,uuid,uuid,text,text,text,text)'::regprocedure
      AND a.grantee <> p.proowner
  ) THEN
    RAISE EXCEPTION 'Accounts database status guard requires owner-only installation';
  END IF;
END;
$acl$;

COMMIT;
