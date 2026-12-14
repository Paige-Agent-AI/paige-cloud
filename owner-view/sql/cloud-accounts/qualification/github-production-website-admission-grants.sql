-- The original Work owner reaches these Accounts admission callbacks from its
-- own confined admission transaction. The grants mirror the existing
-- production review-admission port; no other role receives EXECUTE.
GRANT EXECUTE ON FUNCTION
  cloud_accounts.lock_github_production_website_review_admission_v1(uuid,uuid,uuid,jsonb),
  cloud_accounts.read_github_production_website_automatic_admission_v1(uuid,uuid,text,text,uuid,uuid)
  TO paige_native_work_owner;

DO $acl$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery() OR NOT EXISTS (
    SELECT FROM pg_proc p
    WHERE p.oid='cloud_accounts.lock_github_production_website_review_admission_v1(uuid,uuid,uuid,jsonb)'::regprocedure
      AND p.proowner=current_user::regrole AND p.prosecdef
      AND has_function_privilege('paige_native_work_owner',p.oid,'EXECUTE')
      AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE a.is_grantable OR a.grantee NOT IN (p.proowner,to_regrole('paige_native_work_owner')::oid))
  ) OR NOT EXISTS (
    SELECT FROM pg_proc p
    WHERE p.oid='cloud_accounts.read_github_production_website_automatic_admission_v1(uuid,uuid,text,text,uuid,uuid)'::regprocedure
      AND p.proowner=current_user::regrole AND p.prosecdef
      AND has_function_privilege('paige_native_work_owner',p.oid,'EXECUTE')
      AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE a.is_grantable OR a.grantee NOT IN (p.proowner,to_regrole('paige_native_work_owner')::oid))
  ) OR NOT EXISTS (
    SELECT FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid='private.register_github_production_website_automatic_work_v1(uuid,uuid,uuid,jsonb,text,text,timestamptz)'::regprocedure
      AND r.rolname='paige_native_work_owner' AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND NOT p.prosecdef AND p.provolatile='v'
      AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)]
  ) THEN RAISE EXCEPTION 'Website admission grants require the original owner-bound callbacks'; END IF;
END
$acl$;
