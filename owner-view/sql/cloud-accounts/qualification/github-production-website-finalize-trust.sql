-- The original Trust owner retains the exact review. Only the original
-- Accounts owner may be granted this bridge for the website event runtime.
CREATE FUNCTION paige_trust.publish_github_production_website_review_for_accounts_v1(
  _grant uuid,_operation uuid,_actor uuid,_source jsonb,_approval jsonb,_cutoff timestamptz
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $publish$
DECLARE
  tenant uuid;
  approval jsonb;
  review_entry oid;
BEGIN
  IF current_user<>'paige_cloud_trust_owner' OR session_user<>'paige_cloud_website_admit_runtime'
    OR pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_grant,_operation,_actor,_source,_approval,_cutoff)<>6
    OR jsonb_typeof(_source) IS DISTINCT FROM 'object' OR jsonb_typeof(_approval->'evidence') IS DISTINCT FROM 'object'
    OR _source->>'environment' IS DISTINCT FROM 'production'
    OR (_source->>'organization' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') IS DISTINCT FROM true
  THEN RETURN false; END IF;
  tenant := (_source->>'organization')::uuid;
  IF _approval#>>'{evidence,reviewMode}'='agent' THEN
    review_entry := to_regprocedure('paige_trust.read_github_production_website_event_review_v1(uuid,text,text,uuid,text,text,text,text)');
    IF (_source->>'bindingId' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') IS DISTINCT FROM true
      OR NOT EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE p.oid=review_entry AND p.proowner=current_user::regrole AND p.proowner=n.nspowner AND p.prosecdef
          AND p.provolatile='v' AND p.prorettype='jsonb'::regtype AND p.prokind='f' AND NOT p.proretset
          AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
            WHERE (a.grantee<>p.proowner AND a.grantee IS DISTINCT FROM to_regrole('paige_cloud_accounts_owner')::oid)
              OR a.is_grantable))
    THEN RETURN false; END IF;
    approval := paige_trust.read_github_production_website_event_review_v1(tenant,_source->>'project',_source->>'application',
      (_source->>'bindingId')::uuid,_source->>'repositoryId',_source->>'ref',_approval#>>'{evidence,pullNumber}',
      _approval#>>'{evidence,reviewedHead}');
    IF approval IS NULL OR approval->>'reviewId' IS DISTINCT FROM _approval->>'reviewId'
      OR approval#>>'{independentReview,sha256}' IS DISTINCT FROM _approval->>'reviewEvidenceSha256'
      OR (approval->>'validUntil')::timestamptz<=clock_timestamp() OR _cutoff>(approval->>'validUntil')::timestamptz
    THEN RETURN false; END IF;
  END IF;
  RETURN paige_trust.publish_github_production_review_v1(_grant,_operation,_actor,_source,_approval,_cutoff);
END
$publish$;

REVOKE ALL ON FUNCTION paige_trust.publish_github_production_website_review_for_accounts_v1(
  uuid,uuid,uuid,jsonb,jsonb,timestamptz) FROM PUBLIC;

DO $acl$
BEGIN
  IF current_user<>'paige_cloud_trust_owner' OR pg_is_in_recovery() OR NOT EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid='paige_trust.publish_github_production_website_review_for_accounts_v1(uuid,uuid,uuid,jsonb,jsonb,timestamptz)'::regprocedure
      AND p.proowner=n.nspowner AND p.proowner=current_user::regrole
      AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND p.prosecdef AND p.provolatile='v'
      AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])
  THEN RAISE EXCEPTION 'Original Trust website finalization owner and ACL required'; END IF;
END
$acl$;
