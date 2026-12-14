-- Pre-stage qualification for the original Work publisher. Final promotion
-- and rollback stay closed until their protected evidence ports are joined.
CREATE FUNCTION cloud_accounts.lock_github_production_website_publisher_inputs_v1(
  _tenant uuid,_actor uuid,_operation uuid,_work uuid,_version bigint,_attempt integer,_context jsonb,_phase text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $publisher$
BEGIN
  IF pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_tenant,_actor,_operation,_work,_version,_attempt,_context,_phase)<>8
    OR _version<1 OR _attempt<1 OR _phase NOT IN ('read','current','reserve_stage') THEN RETURN NULL; END IF;
  RETURN cloud_accounts.lock_github_production_website_publish_stage_v1(_tenant,_actor,_operation,_context,_phase);
END
$publisher$;

REVOKE ALL ON FUNCTION cloud_accounts.lock_github_production_website_publisher_inputs_v1(
  uuid,uuid,uuid,uuid,bigint,integer,jsonb,text) FROM PUBLIC;
DO $acl$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery() OR NOT EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid='cloud_accounts.lock_github_production_website_publisher_inputs_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb,text)'::regprocedure
      AND p.proowner=n.nspowner AND p.proowner=current_user::regrole
      AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND p.prosecdef AND p.provolatile='v'
      AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])
  THEN RAISE EXCEPTION 'Original Accounts website publisher callback owner and ACL required'; END IF;
END
$acl$;
