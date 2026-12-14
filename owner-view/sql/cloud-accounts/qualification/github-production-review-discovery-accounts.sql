-- Caller authentication remains in the protected numeric worker. Return only the
-- current actor's reviewed revisions for the registered target and source.
CREATE FUNCTION cloud_accounts.read_github_production_deployable_reviews_v1(
  _actor uuid,_tenant uuid,_project text,_app text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $reviews$
DECLARE
  binding uuid;
  repository text;
  candidate jsonb;
  verified jsonb;
  reviewed jsonb := '[]'::jsonb;
BEGIN
  IF pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_actor,_tenant,_project,_app)<>4 THEN RETURN NULL; END IF;
  PERFORM 1 FROM cloud_accounts.memberships m JOIN cloud_accounts.registry_grants g
    ON (m.organization_id,m.account_id)=(g.organization_id,g.account_id)
    JOIN cloud_accounts.registry_targets t ON (t.organization_id,t.project_id)=(g.organization_id,g.project_id)
    WHERE (m.organization_id,m.account_id,g.project_id,t.application_id,t.environment_id)
      =(_tenant,_actor,_project,_app,'production') AND m.revoked_at IS NULL AND g.role='owner'
    FOR SHARE OF m,g;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT b.id INTO binding
  FROM cloud_accounts.repository_bindings b
  JOIN cloud_accounts.github_repository_installation_receipts i ON i.id=b.github_installation_receipt_id
  WHERE (b.organization_id,b.project_id,b.application_id,b.environment_id)=(_tenant,_project,_app,'production')
    AND b.revoked_at IS NULL AND b.delivery_method='paige-github-app.v1' AND i.requester=_actor;
  IF NOT FOUND THEN RETURN jsonb_build_object('actor',_actor,'organization',_tenant,
    'project',_project,'application',_app,'reviews',reviewed); END IF;

  IF has_function_privilege(to_regprocedure('paige_trust.find_github_production_reviews_v1(uuid,uuid,text,text,uuid)')::oid,
      'EXECUTE') IS DISTINCT FROM true THEN RETURN NULL; END IF;
  FOR candidate IN SELECT value FROM jsonb_array_elements(
    paige_trust.find_github_production_reviews_v1(_actor,_tenant,_project,_app,binding))
  LOOP
    verified := cloud_accounts.lock_github_production_work_authority_v1((candidate->>'operationId')::uuid,candidate->'claim');
    IF verified->>'actor'=_actor::text AND verified#>>'{authority,reviewId}'=candidate->>'reviewId'
        AND (verified->>'validUntil')::timestamptz>clock_timestamp() THEN
      SELECT b.repository INTO STRICT repository FROM cloud_accounts.repository_bindings b WHERE b.id=binding;
      reviewed := reviewed||jsonb_build_array(jsonb_build_object('reviewId',candidate->>'reviewId',
        'repository',repository,'ref',candidate#>>'{claim,ref}','commit',candidate#>>'{claim,commit}'));
    END IF;
  END LOOP;
  RETURN jsonb_build_object('actor',_actor,'organization',_tenant,'project',_project,'application',_app,'reviews',reviewed);
END
$reviews$;

REVOKE ALL ON FUNCTION cloud_accounts.read_github_production_deployable_reviews_v1(uuid,uuid,text,text) FROM PUBLIC;
DO $owner$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR NOT EXISTS (
    SELECT FROM pg_proc f
    WHERE f.oid='cloud_accounts.read_github_production_deployable_reviews_v1(uuid,uuid,text,text)'::regprocedure
      AND f.proowner=current_user::regrole
      AND f.proacl=ARRAY[makeaclitem(f.proowner,f.proowner,'EXECUTE',false)]
  ) THEN RAISE EXCEPTION 'Production review discovery requires original Accounts owner-only ACL'; END IF;
END
$owner$;
