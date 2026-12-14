-- The completed-run finalizer retains the automatic pin with the package
-- evidence. Native Work injects that pin into the publisher callback context so
-- automatic promotion stays bound to the merge frontier that admitted the run.
-- The bridge returns only the retained pin and never a package or a send right.
CREATE FUNCTION cloud_accounts.read_github_production_website_publish_pin_for_work_v1(
  _tenant uuid,_operation uuid,_actor uuid,_project text,_application text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $pin$
DECLARE
  receipt cloud_accounts.github_production_website_run_evidence%ROWTYPE;
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_tenant,_operation,_actor,_project,_application)<>5
  THEN RETURN NULL; END IF;

  SELECT * INTO receipt FROM cloud_accounts.github_production_website_run_evidence r
  WHERE (r.organization_id,r.operation_id)=(_tenant,_operation) FOR SHARE;
  IF NOT FOUND
    OR (receipt.initiating_actor,receipt.project_id,receipt.application_id) IS DISTINCT FROM (_actor,_project,_application)
    OR receipt.valid_until<=clock_timestamp()
  THEN RETURN NULL; END IF;
  RETURN receipt.proof->'automaticPin';
END
$pin$;

REVOKE ALL ON FUNCTION cloud_accounts.read_github_production_website_publish_pin_for_work_v1(
  uuid,uuid,uuid,text,text) FROM PUBLIC;

DO $acl$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery() OR NOT EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid='cloud_accounts.read_github_production_website_publish_pin_for_work_v1(uuid,uuid,uuid,text,text)'::regprocedure
      AND p.proowner=n.nspowner AND p.proowner=current_user::regrole
      AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND p.prosecdef AND p.provolatile='v' AND p.prorettype='jsonb'::regtype AND p.prokind='f' AND NOT p.proretset
      AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])
  THEN RAISE EXCEPTION 'Original Accounts publish pin bridge owner and ACL required'; END IF;
END
$acl$;
