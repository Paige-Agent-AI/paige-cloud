-- Keep the existing runtime entry, and require the native paid-retry checks for
-- any operation other than the one derived from the original scope.
BEGIN;

DO $retry_route$
DECLARE
  original text:=pg_get_functiondef('private.open_ask_preview_github_work_v1(uuid,uuid,jsonb)'::regprocedure);
  anchor text:=$prior$  anchor:=private.project_direct_cloud_work_scope_v1(tenant,_actor,_actor,$prior$;
BEGIN
  IF current_user<>'paige_native_work_owner' OR pg_is_in_recovery()
    OR has_function_privilege('cloud_accounts.github_build_operation_id_v1(uuid,uuid,text,text)','EXECUTE') IS DISTINCT FROM true
    OR to_regprocedure('private.open_github_work_paid_retry_v1(uuid,uuid,uuid,uuid,uuid,uuid,jsonb)') IS NULL
    OR (length(original)-length(replace(original,anchor,'')))<>length(anchor)
  THEN RAISE EXCEPTION 'Original native Ask Work entry differs'; END IF;

  EXECUTE replace(original,anchor,$route$  IF (_claim->>'bindingId'~'^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') IS DISTINCT FROM true
  THEN RETURN NULL; END IF;
  IF _operation IS DISTINCT FROM cloud_accounts.github_build_operation_id_v1(
    tenant,(_claim->>'bindingId')::uuid,_claim->>'ref',_claim->>'commit') THEN
    RETURN private.open_github_work_paid_retry_v1(tenant,_actor,
      '507af46b-e364-5469-a723-c15877fa323e'::uuid,'536e2b8b-073a-4228-8c2c-d18b2ec6379c'::uuid,
      '13c2b820-5400-5e18-83ed-54d88313dfee'::uuid,_operation,_claim);
  END IF;
  anchor:=private.project_direct_cloud_work_scope_v1(tenant,_actor,_actor,$route$);
END
$retry_route$;

COMMIT;
