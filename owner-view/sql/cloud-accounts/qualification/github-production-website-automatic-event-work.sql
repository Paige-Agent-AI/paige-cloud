-- The completed-run receiver starts the original automatic Work operation.
-- The customer-selected review path remains on its separate existing entry.
DO $preimage$
BEGIN
  IF current_user<>'paige_native_work_owner' OR pg_is_in_recovery() OR NOT EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid=to_regprocedure('private.register_github_production_website_event_work_v1(uuid,uuid,uuid,jsonb,text,text,timestamptz)')
      AND p.proowner=n.nspowner AND p.proowner=current_user::regrole
      AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND p.prosecdef AND p.provolatile='v' AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
      AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)]
      AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='f3ed044c2a011ff3f14e07c2a7297cd56d342089a1a684b73b3c0a8182b72c06'
  ) OR NOT EXISTS (
    SELECT FROM pg_proc p
    WHERE p.oid=to_regprocedure('private.register_github_production_website_automatic_work_v1(uuid,uuid,uuid,jsonb,text,text,timestamptz)')
      AND p.proowner=current_user::regrole AND NOT p.prosecdef AND p.provolatile='v'
      AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)]
  ) THEN RAISE EXCEPTION 'Original website event and automatic Work preimages required'; END IF;
END
$preimage$;

CREATE OR REPLACE FUNCTION private.register_github_production_website_event_work_v1(
  _viewer uuid,_review uuid,_operation uuid,_claim jsonb,_review_sha256 text,_ci_sha256 text,_provider_until timestamptz
) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $admit$
  SELECT CASE WHEN private.is_github_production_website_event_v1()
    THEN private.register_github_production_website_automatic_work_v1(
      _viewer,_review,_operation,_claim,_review_sha256,_ci_sha256,_provider_until) END
$admit$;
