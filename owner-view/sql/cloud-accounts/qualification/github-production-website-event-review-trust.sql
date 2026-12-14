-- Resolve an independently authenticated original review for the exact head
-- GitHub associated with the protected branch merge. This cannot issue votes.
CREATE FUNCTION paige_trust.read_github_production_website_event_review_v1(
  _tenant uuid,_project text,_app text,_binding uuid,_repository text,_ref text,_pull text,_head text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $review$
DECLARE
  review_id uuid;
  coder_actor uuid;
  coder_role text;
  coder_original_grant uuid;
  ria_actor uuid;
  ria_role text;
  ria_original_grant uuid;
  coder_grant jsonb;
  ria_grant jsonb;
  target jsonb;
  pair jsonb;
  evidence jsonb;
  cutoff timestamptz;
BEGIN
  IF current_user<>'paige_cloud_trust_owner' OR session_user<>'paige_cloud_website_admit_runtime'
    OR pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_tenant,_project,_app,_binding,_repository,_ref,_pull,_head)<>8
    OR _project !~ '^[a-z0-9][a-z0-9-]{0,47}$' OR _app !~ '^[a-z0-9][a-z0-9-]{0,47}$'
    OR _repository !~ '^[1-9][0-9]{0,15}$' OR _pull !~ '^[1-9][0-9]{0,15}$'
    OR _ref !~ '^refs/heads/[A-Za-z0-9][A-Za-z0-9_/-]{0,119}$' OR _ref ~ '//|/$|/-'
    OR _head !~ '^[a-f0-9]{40}$' OR _head=repeat('0',40)
  THEN RETURN NULL; END IF;

  BEGIN
    SELECT c.review_id,c.reviewer_actor,c.reviewer_role_id,c.reviewer_grant_id,
      r.reviewer_actor,r.reviewer_role_id,r.reviewer_grant_id
    INTO STRICT review_id,coder_actor,coder_role,coder_original_grant,ria_actor,ria_role,ria_original_grant
    FROM paige_trust.github_production_independent_head_reviews c
    JOIN paige_trust.github_production_independent_head_reviews r ON (r.tenant_id,r.review_id)=(c.tenant_id,c.review_id)
    WHERE c.tenant_id=_tenant AND c.reviewer_class='coder' AND r.reviewer_class='ria'
      AND c.approved_at IS NOT NULL AND r.approved_at IS NOT NULL
      AND c.withdrawn_at IS NULL AND r.withdrawn_at IS NULL AND c.reviewed_head=r.reviewed_head
      AND c.reviewer_grant_id IS NOT NULL AND r.reviewer_grant_id IS NOT NULL
      AND (c.reviewed_head->>'organization',c.reviewed_head->>'project',c.reviewed_head->>'application',
        c.reviewed_head->>'environment',c.reviewed_head->>'bindingId',c.reviewed_head->>'repositoryId',
        c.reviewed_head->>'ref',c.reviewed_head->>'pullNumber',c.reviewed_head->>'head')
        =(_tenant::text,_project,_app,'production',_binding::text,_repository,_ref,_pull,_head);
  EXCEPTION WHEN no_data_found OR too_many_rows THEN RETURN NULL;
  END;

  -- Lock reviewer assignments before the original vote rows, matching the
  -- writer's ordering. Recheck both subjects on the locked review projection.
  coder_grant := paige_trust.lock_github_production_reviewer_grant_v1(
    _tenant,_project,_app,review_id,'coder',coder_actor,coder_role);
  ria_grant := paige_trust.lock_github_production_reviewer_grant_v1(
    _tenant,_project,_app,review_id,'ria',ria_actor,ria_role);
  IF coder_grant->>'id' IS DISTINCT FROM coder_original_grant::text OR ria_grant->>'id' IS DISTINCT FROM ria_original_grant::text
  THEN RETURN NULL; END IF;
  pair := paige_trust.lock_github_production_independent_head_reviews_v1(_tenant,review_id);
  target := pair->'target';
  IF pair IS NULL OR (pair#>>'{coder,actor}',pair#>>'{coder,roleId}',pair#>>'{ria,actor}',pair#>>'{ria,roleId}')
      IS DISTINCT FROM (coder_actor::text,coder_role,ria_actor::text,ria_role)
    OR (target->>'organization',target->>'project',target->>'application',target->>'environment',
        target->>'bindingId',target->>'repositoryId',target->>'ref',target->>'pullNumber',target->>'head')
      IS DISTINCT FROM (_tenant::text,_project,_app,'production',_binding::text,_repository,_ref,_pull,_head)
  THEN RETURN NULL; END IF;
  cutoff := least((coder_grant->>'validUntil')::timestamptz,(ria_grant->>'validUntil')::timestamptz);
  IF cutoff<=clock_timestamp() THEN RETURN NULL; END IF;

  evidence := jsonb_build_object('head',_head,'tree',target->>'tree','sha256',pair->>'sha256',
    'finalReviewedAt',pair#>>'{ria,approvedAt}');
  RETURN jsonb_build_object('reviewId',review_id,'validUntil',cutoff,'independentReview',evidence);
END
$review$;

REVOKE ALL ON FUNCTION paige_trust.read_github_production_website_event_review_v1(uuid,text,text,uuid,text,text,text,text) FROM PUBLIC;

DO $acl$
BEGIN
  IF current_user<>'paige_cloud_trust_owner' OR pg_is_in_recovery() OR NOT EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid='paige_trust.read_github_production_website_event_review_v1(uuid,text,text,uuid,text,text,text,text)'::regprocedure
      AND p.proowner=n.nspowner AND p.proowner=current_user::regrole
      AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND p.prosecdef AND p.provolatile='v'
      AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])
  THEN RAISE EXCEPTION 'Original Trust event review reader owner and ACL required'; END IF;
END
$acl$;
