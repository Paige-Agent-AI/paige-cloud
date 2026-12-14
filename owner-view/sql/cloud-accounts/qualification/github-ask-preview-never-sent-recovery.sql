-- Same-operation recovery of the first approved Ask build after the original
-- leased Work reached the durable mark but never obtained a provider sender.
BEGIN;

DO $owner$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR NOT EXISTS(SELECT FROM pg_class WHERE oid='cloud_accounts.github_build_effects'::regclass
      AND relowner=current_user::regrole AND relkind='r')
  THEN RAISE EXCEPTION 'Original confined build receipt owner required'; END IF;
END
$owner$;

ALTER TABLE cloud_accounts.github_build_effects
  ADD COLUMN pretransport_reconciliation jsonb
  CHECK (pretransport_reconciliation IS NULL OR
    (jsonb_typeof(pretransport_reconciliation)='object' AND pg_column_size(pretransport_reconciliation)<=4096));

CREATE FUNCTION cloud_accounts.record_ask_preview_build_never_sent_reclaim_v1(
  _tenant uuid,_actor uuid,_operation uuid,_work uuid,_old_marked_version bigint,_old_attempt integer,
  _claim jsonb,_launch jsonb,_reconciliation uuid,_new_premark_version bigint,_new_attempt integer,_new_lease timestamptz
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $reclaim$
DECLARE
  cutoff timestamptz;
  checked_at timestamptz;
  prior cloud_accounts.github_build_effects%ROWTYPE;
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' OR pg_is_in_recovery()
    OR num_nonnulls(_tenant,_actor,_operation,_work,_old_marked_version,_old_attempt,_claim,_launch,
       _reconciliation,_new_premark_version,_new_attempt,_new_lease)<>12
    OR (_tenant,_operation,_work,_old_marked_version,_old_attempt,_new_premark_version,_new_attempt) IS DISTINCT FROM
      ('e5e8967a-215f-4716-8daa-3b6346e08c0d'::uuid,'507af46b-e364-5469-a723-c15877fa323e'::uuid,
       '536e2b8b-073a-4228-8c2c-d18b2ec6379c'::uuid,2::bigint,1,4::bigint,2)
  THEN RETURN false; END IF;

  cutoff:=cloud_accounts.lock_exact_github_work_anchor_v1(_tenant,_actor,_operation,_claim);
  IF cutoff IS NULL THEN RETURN false; END IF;
  SELECT * INTO prior FROM cloud_accounts.github_build_effects e
  WHERE (e.tenant_id,e.actor_id,e.operation_id,e.work_id,e.marked_version,e.attempt,e.claim,e.launch)=
        (_tenant,_actor,_operation,_work,_old_marked_version,_old_attempt,_claim,_launch)
    AND e.premark_version=1 AND e.source_archive=e.launch->'sourceArchive'
    AND e.publication_id::text=e.launch->>'artifactOperationId'
    AND num_nonnulls(e.send_id,e.issuer,e.sent_not_before,e.sent_not_after,e.provider_completion_not_after,
        e.idempotency_token,e.disposition,e.build_id)=0
    AND e.pretransport_reconciliation->>'id'=_reconciliation::text
    AND e.pretransport_reconciliation->>'state'='verified_never_sent'
    AND (e.pretransport_reconciliation->>'providerEvidenceSha256'~'^[a-f0-9]{64}$') IS TRUE
    AND e.pretransport_reconciliation->'prior'=jsonb_build_object('attempt',e.attempt,
      'premarkVersion',e.premark_version::text,'markedVersion',e.marked_version::text,'leaseUntil',e.lease_until)
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  checked_at:=clock_timestamp();
  IF prior.lease_until>checked_at OR least(_new_lease,cutoff)<=checked_at
    OR _new_lease>checked_at+interval '5 minutes' THEN RETURN false; END IF;

  UPDATE cloud_accounts.github_build_effects e SET
    attempt=_new_attempt,premark_version=_new_premark_version,marked_version=NULL,launch=NULL,lease_until=least(_new_lease,cutoff),
    pretransport_reconciliation=prior.pretransport_reconciliation||jsonb_build_object(
      'state','reclaimed','reclaimedAt',checked_at,'newAttempt',_new_attempt,'newPremarkVersion',_new_premark_version::text)
  WHERE (e.tenant_id,e.operation_id)=(_tenant,_operation);
  RETURN FOUND;
END
$reclaim$;

REVOKE ALL ON FUNCTION cloud_accounts.record_ask_preview_build_never_sent_reclaim_v1(
  uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb,uuid,bigint,integer,timestamptz)
FROM PUBLIC,paige_cloud_account_runtime,paige_cloud_github_connect_approval_runtime;
COMMIT;
