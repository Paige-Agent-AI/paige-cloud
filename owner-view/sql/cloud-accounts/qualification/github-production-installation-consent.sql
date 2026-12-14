-- Qualify the incumbent scoped consent receipt for production. The callback
-- host and original repository binding/Trust writers retain their own gates.
DO $production_consent$
DECLARE
  selector regprocedure := to_regprocedure(
    'cloud_accounts.read_github_repository_installation_scope_v1(uuid,uuid,text,text,text)');
  old_guard constant text := 'environment IS DISTINCT FROM ''preview''';
  new_guard constant text := '(environment IS DISTINCT FROM ''preview'' AND environment IS DISTINCT FROM ''production'')';
  original text;
  definition text;
BEGIN
  IF current_user <> 'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR NOT EXISTS (
      SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      JOIN pg_roles r ON r.oid=p.proowner
      WHERE p.oid=selector AND n.nspname='cloud_accounts'
        AND p.proowner=current_user::regrole AND p.proowner=n.nspowner
        AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls OR p.prosecdef OR p.proretset)
        AND p.prokind='f' AND p.provolatile='v' AND p.prorettype='jsonb'::regtype
        AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
        AND coalesce(p.proacl,acldefault('f',p.proowner))=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)]
        AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=
          '42b067fc83e71181aea9e8cd5793c3c87b42ee883e058a299c5c5b26db870a16'
    )
  THEN RAISE EXCEPTION 'Expected original confined GitHub installation selector'; END IF;

  SELECT p.prosrc,pg_get_functiondef(p.oid) INTO STRICT original,definition
  FROM pg_proc p WHERE p.oid=selector;
  IF length(definition)-length(replace(definition,old_guard,''))<>length(old_guard)
  THEN RAISE EXCEPTION 'Expected one original GitHub environment guard'; END IF;
  EXECUTE replace(definition,old_guard,new_guard);
  IF NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid=selector
      AND p.prosrc=replace(original,old_guard,new_guard)
      AND p.proowner=current_user::regrole AND NOT p.prosecdef
      AND coalesce(p.proacl,acldefault('f',p.proowner))=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])
  THEN RAISE EXCEPTION 'Production consent changed the incumbent callable boundary'; END IF;
END
$production_consent$;
