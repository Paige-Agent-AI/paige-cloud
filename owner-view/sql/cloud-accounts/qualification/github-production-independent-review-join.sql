-- Keep the original Trust decision writer and Work authority entry in place.
-- Independent-review mode binds both to the same current, exact-head pair.
CREATE FUNCTION paige_trust.read_github_production_independent_review_v1(
  _tenant uuid,_source jsonb,_approval jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $match$
DECLARE
  evidence jsonb := _approval->'evidence';
  pair jsonb;
  target jsonb;
BEGIN
  IF current_user<>'paige_cloud_trust_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation')<>'read committed' THEN RETURN NULL; END IF;
  IF evidence->>'reviewMode' IS DISTINCT FROM 'agent' THEN RETURN '{}'::jsonb; END IF;
  pair := paige_trust.lock_github_production_independent_head_reviews_v1(_tenant,(_approval->>'reviewId')::uuid);
  IF pair IS NULL THEN RETURN NULL; END IF;
  target := pair->'target';
  IF (
    pair->>'sha256'=_approval->>'reviewEvidenceSha256'
    AND pair->>'sha256'=evidence->>'agentReviewSha256'
    AND (target->>'organization',target->>'project',target->>'application',target->>'environment',
      target->>'bindingId',target->>'repositoryId',target->>'ref',target->>'pullNumber',target->>'head',target->>'tree')
      =(_source->>'organization',_source->>'project',_source->>'application',_source->>'environment',
      _source->>'bindingId',_source->>'repositoryId',_source->>'ref',evidence->>'pullNumber',
      evidence->>'reviewedHead',evidence->>'reviewedTree')
  ) IS DISTINCT FROM true THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('sha256',pair->>'sha256','head',target->>'head','tree',target->>'tree',
    'finalReviewedAt',pair#>>'{ria,approvedAt}');
END
$match$;

REVOKE ALL ON FUNCTION paige_trust.read_github_production_independent_review_v1(uuid,jsonb,jsonb) FROM PUBLIC;

DO $join$
DECLARE
  lock_entry oid := to_regprocedure('paige_trust.lock_github_production_review_v1(uuid,uuid,uuid,jsonb)');
  publish_entry oid := to_regprocedure('paige_trust.publish_github_production_review_v1(uuid,uuid,uuid,jsonb,jsonb,timestamptz)');
  read_body text;
  publish_body text;
  lock_anchor constant text := $read$  RETURN jsonb_build_object('authority',d.authority,'validUntil',d.valid_until);$read$;
  write_anchor constant text := $write$  tenant := (_source->>'organization')::uuid;$write$;
BEGIN
  IF current_user<>'paige_cloud_trust_owner' OR pg_is_in_recovery()
    OR (SELECT count(*) FROM pg_proc p WHERE p.oid IN (lock_entry,publish_entry)
      AND p.proowner=current_user::regrole AND p.provolatile='v'
      AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
      AND p.prosecdef=(p.oid=lock_entry))<>2
    OR to_regprocedure('paige_trust.lock_github_production_independent_head_reviews_v1(uuid,uuid)') IS NULL
    OR NOT EXISTS (SELECT FROM pg_proc p
      WHERE p.oid='paige_trust.read_github_production_independent_review_v1(uuid,jsonb,jsonb)'::regprocedure
        AND p.proowner=current_user::regrole AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])
  THEN RAISE EXCEPTION 'Exact original production review entry points required'; END IF;

  IF (SELECT encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') FROM pg_proc p WHERE p.oid=lock_entry)
      <> 'ecdaa37241a45736164d0144e28bcdfc12667223ae6db1f1a974745dfa9a0567'
    OR (SELECT encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') FROM pg_proc p WHERE p.oid=publish_entry)
      <> 'b31be5a8ad960d65bb714c4d8994f3683573308fe8014c1f148339917579f32b'
  THEN RAISE EXCEPTION 'Exact original production review bodies required'; END IF;
  read_body := pg_get_functiondef(lock_entry);
  publish_body := pg_get_functiondef(publish_entry);

  read_body := replace(read_body,'  d paige_trust.cloud_source_dispatch_decisions%ROWTYPE;',
    $declaration$  d paige_trust.cloud_source_dispatch_decisions%ROWTYPE;
  independent_review jsonb;$declaration$);
  EXECUTE replace(read_body,lock_anchor,$read$  independent_review := paige_trust.read_github_production_independent_review_v1(
    d.tenant_id,d.projection,d.authority);
  IF independent_review IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('authority',d.authority,'validUntil',d.valid_until)
    || CASE WHEN independent_review='{}'::jsonb THEN '{}'::jsonb
      ELSE jsonb_build_object('independentReview',independent_review) END;$read$);
  publish_body := replace(publish_body,
    $keys$ARRAY['reviewMode','reviewedHead','agentReviewSha256']$keys$,
    $keys$ARRAY['reviewMode','reviewedHead','reviewedTree','agentReviewSha256']$keys$);
  EXECUTE replace(publish_body,write_anchor,write_anchor||$write$
  IF paige_trust.read_github_production_independent_review_v1(tenant,_source,_approval) IS NULL
  THEN RETURN false; END IF;$write$);
END
$join$;
