-- One provider effect per original, explicitly approved GitHub build operation.
-- Only the confined Accounts owner owns this record. The protected runtime
-- mounts the specific entry points separately and supplies its actual issuance.
BEGIN;

DO $preimage$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR NOT EXISTS (
    SELECT FROM pg_namespace WHERE nspname='cloud_accounts' AND nspowner=current_user::regrole)
    OR to_regprocedure('cloud_accounts.lock_exact_github_work_anchor_v1(uuid,uuid,uuid,jsonb)') IS NULL
  THEN RAISE EXCEPTION 'Original confined Accounts and one-commit Trust required'; END IF;
END
$preimage$;

CREATE TABLE cloud_accounts.github_build_effects (
  tenant_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  work_id uuid NOT NULL,
  claim jsonb NOT NULL,
  attempt integer NOT NULL CHECK (attempt>0),
  premark_version bigint NOT NULL CHECK (premark_version>0),
  publication_id uuid NOT NULL UNIQUE,
  source_archive jsonb,
  marked_version bigint CHECK (marked_version=premark_version+1),
  launch jsonb,
  lease_until timestamptz NOT NULL CHECK (isfinite(lease_until)),
  send_id uuid UNIQUE,
  issuer jsonb,
  sent_not_before bigint,
  sent_not_after bigint,
  provider_completion_not_after bigint,
  idempotency_token text UNIQUE,
  disposition text CHECK (disposition IN ('not_sent','acknowledged')),
  build_id text UNIQUE,
  PRIMARY KEY (tenant_id,operation_id),
  UNIQUE (tenant_id,work_id),
  CHECK (num_nonnulls(marked_version,launch) IN (0,2) AND (launch IS NULL OR source_archive IS NOT NULL)),
  CHECK (num_nonnulls(send_id,issuer,sent_not_before,sent_not_after,provider_completion_not_after,idempotency_token)
           IN (0,6) AND (send_id IS NULL OR marked_version IS NOT NULL)),
  CHECK (disposition IS NULL OR send_id IS NOT NULL),
  CHECK ((build_id IS NOT NULL) = coalesce(disposition='acknowledged',false))
);
REVOKE ALL ON TABLE cloud_accounts.github_build_effects FROM PUBLIC,paige_cloud_account_runtime;

CREATE FUNCTION cloud_accounts.lock_ask_preview_build_authority_v1(
  _tenant uuid,_actor uuid,_operation uuid,_work uuid,_version bigint,_attempt integer,
  _claim jsonb,_marked_launch jsonb
) RETURNS timestamptz LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $gate$
DECLARE
  native_until timestamptz;
  trust_until timestamptz;
BEGIN
  IF _tenant IS DISTINCT FROM 'e5e8967a-215f-4716-8daa-3b6346e08c0d'::uuid
    OR (_claim @> '{"project":"ask-paige","application":"ask-paige","environment":"preview",
        "repositoryId":"1491701857","ref":"refs/heads/ask-preview-reviewed",
        "commit":"306728536cb8c53a321f43b7172e8042846c7453"}'::jsonb) IS DISTINCT FROM true
    OR NOT EXISTS (SELECT FROM pg_namespace WHERE nspname='private' AND has_schema_privilege(oid,'USAGE'))
    OR has_function_privilege(to_regprocedure(
      'private.lock_github_build_effect_lease_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb)')::oid,'EXECUTE')
      IS DISTINCT FROM true THEN RETURN NULL; END IF;
  native_until:=private.lock_github_build_effect_lease_v1(_tenant,_actor,_operation,_work,_version,_attempt,_claim,_marked_launch);
  IF native_until IS NULL THEN RETURN NULL; END IF;
  trust_until:=cloud_accounts.lock_exact_github_work_anchor_v1(_tenant,_actor,_operation,_claim);
  IF trust_until IS NULL OR least(native_until,trust_until)<=clock_timestamp() THEN RETURN NULL; END IF;
  RETURN least(native_until,trust_until);
END
$gate$;

CREATE FUNCTION cloud_accounts.claim_ask_preview_build_source_v1(
  _tenant uuid,_actor uuid,_operation uuid,_work uuid,_version bigint,_attempt integer,_claim jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $claim$
DECLARE
  cutoff timestamptz;
  r cloud_accounts.github_build_effects%ROWTYPE;
BEGIN
  cutoff:=cloud_accounts.lock_ask_preview_build_authority_v1(_tenant,_actor,_operation,_work,_version,_attempt,_claim,NULL);
  IF cutoff IS NULL THEN RETURN NULL; END IF;
  INSERT INTO cloud_accounts.github_build_effects
    (tenant_id,operation_id,actor_id,work_id,claim,attempt,premark_version,publication_id,lease_until)
  VALUES (_tenant,_operation,_actor,_work,_claim,_attempt,_version,gen_random_uuid(),cutoff)
  ON CONFLICT DO NOTHING;
  SELECT * INTO r FROM cloud_accounts.github_build_effects e
  WHERE (e.tenant_id,e.operation_id,e.actor_id,e.work_id,e.premark_version,e.attempt,e.claim)
    =(_tenant,_operation,_actor,_work,_version,_attempt,_claim) AND e.marked_version IS NULL
  FOR UPDATE;
  IF NOT FOUND OR least(r.lease_until,cutoff)<=clock_timestamp() THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('artifactOperationId',r.publication_id,'publishNotAfter',least(r.lease_until,cutoff),
    'sourceArchive',r.source_archive);
END
$claim$;

CREATE FUNCTION cloud_accounts.record_ask_preview_build_source_v1(
  _tenant uuid,_actor uuid,_operation uuid,_work uuid,_version bigint,_attempt integer,
  _claim jsonb,_publication uuid,_archive jsonb
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $record$
DECLARE
  cutoff timestamptz;
BEGIN
  IF jsonb_typeof(_archive) IS DISTINCT FROM 'object' OR pg_column_size(_archive)>4096
    OR _archive-ARRAY['bucket','key','versionId','sha256','bytes']<>'{}'::jsonb
    OR _archive->'bucket' IS DISTINCT FROM '"paige-cloud-customer-zero-artifacts-artifacts-ncciq1oiqdup"'::jsonb
    OR _archive->'key' IS DISTINCT FROM
      '"managed-builds/ask-paige/preview/source/306728536cb8c53a321f43b7172e8042846c7453.zip"'::jsonb
    OR jsonb_typeof(_archive->'versionId') IS DISTINCT FROM 'string'
    OR _archive->>'versionId'='null' OR length(_archive->>'versionId')>1024
    OR (_archive->>'versionId'~'^[A-Za-z0-9][A-Za-z0-9_./+=:@-]*$') IS DISTINCT FROM true
    OR jsonb_typeof(_archive->'sha256') IS DISTINCT FROM 'string'
    OR (_archive->>'sha256'~'^[a-f0-9]{64}$') IS DISTINCT FROM true
    OR jsonb_typeof(_archive->'bytes') IS DISTINCT FROM 'number'
    OR (_archive->>'bytes'~'^[1-9][0-9]{0,7}$') IS DISTINCT FROM true THEN RETURN false; END IF;
  cutoff:=cloud_accounts.lock_ask_preview_build_authority_v1(_tenant,_actor,_operation,_work,_version,_attempt,_claim,NULL);
  IF cutoff IS NULL THEN RETURN false; END IF;
  UPDATE cloud_accounts.github_build_effects e SET source_archive=_archive
  WHERE (e.tenant_id,e.operation_id,e.actor_id,e.work_id,e.premark_version,e.attempt,e.claim,e.publication_id)
    =(_tenant,_operation,_actor,_work,_version,_attempt,_claim,_publication) AND e.marked_version IS NULL
    AND (e.source_archive IS NULL OR e.source_archive=_archive) AND least(e.lease_until,cutoff)>clock_timestamp();
  RETURN FOUND;
END
$record$;

CREATE FUNCTION cloud_accounts.lock_github_standing_work_dispatch_v1(
  _tenant uuid,_actor uuid,_operation uuid,_work uuid,_version bigint,_attempt integer,_claim jsonb,_launch jsonb
) RETURNS timestamptz LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $mark$
DECLARE
  cutoff timestamptz;
  content_until timestamptz;
BEGIN
  cutoff:=cloud_accounts.lock_ask_preview_build_authority_v1(_tenant,_actor,_operation,_work,_version,_attempt,_claim,NULL);
  IF cutoff IS NULL THEN RETURN NULL; END IF;
  SELECT e.lease_until INTO content_until FROM cloud_accounts.github_build_effects e
  WHERE (e.tenant_id,e.operation_id,e.actor_id,e.work_id,e.premark_version,e.attempt,e.claim)
    =(_tenant,_operation,_actor,_work,_version,_attempt,_claim) AND e.marked_version IS NULL
    AND e.source_archive IS NOT NULL AND _launch=jsonb_build_object(
      'artifactOperationId',e.publication_id,'sourceArchive',e.source_archive,'recipe',
      '{"kind":"codebuild-inline-buildspec.v1","sha256":"3408c5f253dbb15616e26d485167adac8697ed3989d7698b2086b4a39e20c581"}'::jsonb)
  FOR UPDATE;
  IF NOT FOUND OR least(content_until,cutoff)<=clock_timestamp() THEN RETURN NULL; END IF;
  RETURN least(content_until,cutoff);
END
$mark$;

CREATE FUNCTION cloud_accounts.record_github_standing_work_start_v1(
  _tenant uuid,_actor uuid,_operation uuid,_work uuid,_marked_version bigint,_attempt integer,
  _claim jsonb,_launch jsonb,_lease_until timestamptz
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $start$
DECLARE
  cutoff timestamptz;
BEGIN
  cutoff:=cloud_accounts.lock_ask_preview_build_authority_v1(_tenant,_actor,_operation,_work,_marked_version,_attempt,_claim,_launch);
  IF cutoff IS NULL OR _lease_until IS NULL OR _lease_until>cutoff OR _lease_until<=clock_timestamp()
  THEN RETURN false; END IF;
  UPDATE cloud_accounts.github_build_effects e
    SET marked_version=_marked_version,launch=_launch,lease_until=least(_lease_until,e.lease_until)
  WHERE (e.tenant_id,e.operation_id,e.actor_id,e.work_id,e.premark_version+1,e.attempt,e.claim)
    =(_tenant,_operation,_actor,_work,_marked_version,_attempt,_claim) AND e.marked_version IS NULL
    AND e.source_archive IS NOT NULL AND _launch=jsonb_build_object(
      'artifactOperationId',e.publication_id,'sourceArchive',e.source_archive,'recipe',
      '{"kind":"codebuild-inline-buildspec.v1","sha256":"3408c5f253dbb15616e26d485167adac8697ed3989d7698b2086b4a39e20c581"}'::jsonb)
    AND e.lease_until>clock_timestamp();
  RETURN FOUND;
END
$start$;

CREATE FUNCTION cloud_accounts.claim_ask_preview_build_send_v1(
  _tenant uuid,_actor uuid,_operation uuid,_work uuid,_version bigint,_attempt integer,
  _claim jsonb,_launch jsonb,_issuer jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $send$
DECLARE
  cutoff timestamptz;
  checked_at bigint;
  deadline bigint;
  r cloud_accounts.github_build_effects%ROWTYPE;
BEGIN
  IF jsonb_typeof(_issuer) IS DISTINCT FROM 'object' OR pg_column_size(_issuer)>2048
    OR _issuer-ARRAY['arn','principalId','accessKeyIdSha256']<>'{}'::jsonb
    OR EXISTS (SELECT FROM jsonb_each(_issuer) WHERE jsonb_typeof(value)<>'string')
    OR _issuer->>'arn' IS DISTINCT FROM
      'arn:aws:sts::915087794461:assumed-role/paige-cloud-ask-preview-build-sender/paige-work-'||_operation
    OR (_issuer->>'principalId'~('^AROA[A-Z0-9]+:paige-work-'||_operation||'$')) IS DISTINCT FROM true
    OR (_issuer->>'accessKeyIdSha256'~'^[a-f0-9]{64}$') IS DISTINCT FROM true THEN RETURN NULL; END IF;
  cutoff:=cloud_accounts.lock_ask_preview_build_authority_v1(_tenant,_actor,_operation,_work,_version,_attempt,_claim,_launch);
  IF cutoff IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO r FROM cloud_accounts.github_build_effects e
  WHERE (e.tenant_id,e.operation_id,e.actor_id,e.work_id,e.marked_version,e.attempt,e.claim,e.launch)
    =(_tenant,_operation,_actor,_work,_version,_attempt,_claim,_launch) AND e.send_id IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  checked_at:=floor(extract(epoch FROM clock_timestamp())*1000);
  deadline:=least(checked_at+15000,floor(extract(epoch FROM least(r.lease_until,cutoff))*1000));
  IF deadline<=checked_at THEN RETURN NULL; END IF;
  UPDATE cloud_accounts.github_build_effects e SET send_id=gen_random_uuid(),issuer=_issuer,
    sent_not_before=checked_at,sent_not_after=deadline,provider_completion_not_after=deadline+60000,
    idempotency_token=replace(_operation::text,'-','')
  WHERE (e.tenant_id,e.operation_id)=(_tenant,_operation) AND e.send_id IS NULL
  RETURNING e.* INTO r;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('sendId',r.send_id,'idempotencyToken',r.idempotency_token,'caller',r.issuer,
    'sentNotBefore',r.sent_not_before,'sentNotAfter',r.sent_not_after,
    'providerCompletionNotAfter',r.provider_completion_not_after,'leaseUntil',r.lease_until);
END
$send$;

CREATE FUNCTION cloud_accounts.can_send_ask_preview_build_v1(
  _tenant uuid,_actor uuid,_operation uuid,_work uuid,_version bigint,_attempt integer,
  _claim jsonb,_launch jsonb,_send uuid,_issuer jsonb
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $can_send$
BEGIN
  IF cloud_accounts.lock_ask_preview_build_authority_v1(_tenant,_actor,_operation,_work,_version,_attempt,_claim,_launch) IS NULL
  THEN RETURN false; END IF;
  PERFORM 1 FROM cloud_accounts.github_build_effects e
  WHERE (e.tenant_id,e.operation_id,e.actor_id,e.work_id,e.marked_version,e.attempt,e.claim,e.launch,e.send_id,e.issuer)
    =(_tenant,_operation,_actor,_work,_version,_attempt,_claim,_launch,_send,_issuer) AND e.disposition IS NULL
    AND e.sent_not_after>floor(extract(epoch FROM clock_timestamp())*1000)
  FOR SHARE;
  RETURN FOUND;
END
$can_send$;

CREATE FUNCTION cloud_accounts.settle_ask_preview_build_send_v1(
  _tenant uuid,_actor uuid,_operation uuid,_work uuid,_version bigint,_attempt integer,_send uuid,_build text
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $settle$
DECLARE
  state text;
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' OR pg_is_in_recovery()
    OR num_nonnulls(_tenant,_actor,_operation,_work,_version,_attempt,_send)<>7
    OR (_build IS NOT NULL AND _build !~
          '^paige-cloud-ask-preview-build-runner:[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$')
  THEN RETURN false; END IF;
  state:=CASE WHEN _build IS NULL THEN 'not_sent' ELSE 'acknowledged' END;
  UPDATE cloud_accounts.github_build_effects e SET disposition=state,build_id=_build
  WHERE (e.tenant_id,e.operation_id,e.actor_id,e.work_id,e.marked_version,e.attempt,e.send_id)
    =(_tenant,_operation,_actor,_work,_version,_attempt,_send)
    AND (e.disposition IS NULL OR (e.disposition=state AND e.build_id IS NOT DISTINCT FROM _build));
  RETURN FOUND;
END
$settle$;

CREATE FUNCTION cloud_accounts.read_ask_preview_build_send_v1(
  _tenant uuid,_actor uuid,_operation uuid,_work uuid,_version bigint,_attempt integer
) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $read$
  SELECT jsonb_build_object('sendId',e.send_id,'caller',e.issuer,
    'sentNotBefore',e.sent_not_before,'sentNotAfter',e.sent_not_after,
    'providerCompletionNotAfter',e.provider_completion_not_after,
    'request',jsonb_build_object('projectName','paige-cloud-ask-preview-build-runner',
      'idempotencyToken',e.idempotency_token),'sourceArchive',e.source_archive,
    'recipe',e.launch->'recipe','disposition',e.disposition,'buildId',e.build_id)
  FROM cloud_accounts.github_build_effects e
  WHERE NOT pg_is_in_recovery() AND (e.tenant_id,e.operation_id,e.actor_id,e.work_id,e.marked_version,e.attempt)
    =(_tenant,_operation,_actor,_work,_version,_attempt) AND e.send_id IS NOT NULL
$read$;

REVOKE ALL ON FUNCTION cloud_accounts.lock_ask_preview_build_authority_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb),
  cloud_accounts.claim_ask_preview_build_source_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb),
  cloud_accounts.record_ask_preview_build_source_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb,uuid,jsonb),
  cloud_accounts.lock_github_standing_work_dispatch_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb),
  cloud_accounts.record_github_standing_work_start_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb,timestamptz),
  cloud_accounts.claim_ask_preview_build_send_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb,jsonb),
  cloud_accounts.can_send_ask_preview_build_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb,uuid,jsonb),
  cloud_accounts.settle_ask_preview_build_send_v1(uuid,uuid,uuid,uuid,bigint,integer,uuid,text),
  cloud_accounts.read_ask_preview_build_send_v1(uuid,uuid,uuid,uuid,bigint,integer)
FROM PUBLIC,paige_cloud_account_runtime;
COMMIT;
