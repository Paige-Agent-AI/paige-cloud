-- Install under the existing confined Accounts owner with the original Work
-- migration. The qualified operator records an independently verified failure
-- before the native Work owner can settle this one retained operation.
BEGIN;

DO $owner$
BEGIN
  IF current_user <> 'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR NOT EXISTS (
      SELECT FROM pg_class WHERE oid='cloud_accounts.github_build_effects'::regclass
        AND relowner=current_user::regrole AND relkind='r'
    )
  THEN RAISE EXCEPTION 'Original confined build receipt owner required'; END IF;
END
$owner$;

ALTER TABLE cloud_accounts.github_build_effects ADD COLUMN terminal_failure jsonb
  CHECK (terminal_failure IS NULL OR
    (jsonb_typeof(terminal_failure)='object' AND pg_column_size(terminal_failure)<=4096));

CREATE FUNCTION cloud_accounts.lock_github_build_failure_receipt_v1(
  _tenant uuid,_actor uuid,_operation uuid,_work uuid,_marked_version bigint,_attempt integer,
  _claim jsonb,_launch jsonb,_receipt uuid
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $failure$
DECLARE
  receipt jsonb;
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' OR pg_is_in_recovery()
    OR num_nonnulls(_tenant,_actor,_operation,_work,_marked_version,_attempt,_claim,_launch,_receipt)<>9
    OR (_tenant,_operation,_work,_marked_version,_attempt) IS DISTINCT FROM
       ('e5e8967a-215f-4716-8daa-3b6346e08c0d'::uuid,'507af46b-e364-5469-a723-c15877fa323e'::uuid,
        '536e2b8b-073a-4228-8c2c-d18b2ec6379c'::uuid,5::bigint,2)
  THEN RETURN NULL; END IF;

  SELECT e.terminal_failure INTO receipt
  FROM cloud_accounts.github_build_effects e
  WHERE (e.tenant_id,e.actor_id,e.operation_id,e.work_id,e.marked_version,e.attempt,e.claim,e.launch)=
        (_tenant,_actor,_operation,_work,_marked_version,_attempt,_claim,_launch)
    AND e.send_id='e732aeea-4e09-42ca-9f60-3bfa9b79562a'::uuid
    AND e.source_archive=e.launch->'sourceArchive' AND e.issuer IS NOT NULL
    AND e.disposition IS DISTINCT FROM 'not_sent'
    AND (e.build_id IS NULL OR e.build_id='paige-cloud-ask-preview-build-runner:213f630e-877f-4586-95a3-d99fb5f47874')
    AND e.terminal_failure=jsonb_build_object(
      'receiptId',_receipt,'launchVersion',_marked_version::text,'attempt',_attempt,
      'providerBuildId','paige-cloud-ask-preview-build-runner:213f630e-877f-4586-95a3-d99fb5f47874',
      'providerStatus','FAILED','phase','DOWNLOAD_SOURCE','artifactPublished',false,
      'receiptSha256','13c2b82054000e18c3ed54d88313dfee7ef3e633483f8ca94e8b2e152d52d0d7')
  FOR UPDATE;
  RETURN receipt;
END
$failure$;

REVOKE ALL ON FUNCTION cloud_accounts.lock_github_build_failure_receipt_v1(
  uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb,uuid)
FROM PUBLIC,paige_cloud_account_runtime,paige_cloud_github_connect_approval_runtime;
COMMIT;
