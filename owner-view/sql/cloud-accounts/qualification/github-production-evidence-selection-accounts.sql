-- This policy is consumed within the existing protected worker. The ordinary
-- account-facing projection does not expose provider identities or selectors.
CREATE FUNCTION cloud_accounts.read_github_production_evidence_policy_v1(
  _actor uuid,_tenant uuid,_project text,_app text,_review uuid
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $policy$
DECLARE
  selection jsonb;
  claim jsonb;
  verified jsonb;
  evidence jsonb;
  repository text;
  expires timestamptz;
BEGIN
  IF pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_actor,_tenant,_project,_app,_review)<>5
    OR has_function_privilege(to_regprocedure('paige_trust.find_github_production_evidence_selection_v1(uuid,uuid,text,text,uuid)')::oid,
      'EXECUTE') IS DISTINCT FROM true THEN RETURN NULL; END IF;
  selection := paige_trust.find_github_production_evidence_selection_v1(_actor,_tenant,_project,_app,_review);
  IF selection IS NULL THEN RETURN NULL; END IF;
  claim := selection->'claim';
  verified := cloud_accounts.lock_github_production_work_authority_v1((selection->>'operationId')::uuid,claim);
  evidence := verified#>'{authority,evidence}';
  expires := (verified->>'validUntil')::timestamptz;
  IF verified->>'actor' IS DISTINCT FROM _actor::text OR verified#>>'{authority,reviewId}' IS DISTINCT FROM _review::text
    OR jsonb_typeof(evidence) IS DISTINCT FROM 'object' OR (expires>clock_timestamp()) IS DISTINCT FROM true THEN RETURN NULL; END IF;
  SELECT b.repository INTO STRICT repository FROM cloud_accounts.repository_bindings b WHERE b.id=(claim->>'bindingId')::uuid;
  RETURN evidence||jsonb_build_object('status','current','actor',_actor,'reviewId',_review,
    'scope',jsonb_build_object('organization',_tenant,'project',_project,'application',_app,'environment','production'),
    'operationId',selection->>'operationId','bindingId',claim->>'bindingId','installationId',claim->>'installationId',
    'repositoryId',claim->>'repositoryId','repository',repository,'ref',claim->>'ref','commit',claim->>'commit',
    'validUntil',expires)
    || CASE WHEN jsonb_typeof(verified->'independentReview')='object'
      THEN jsonb_build_object('independentReview',verified->'independentReview') ELSE '{}'::jsonb END;
END
$policy$;

REVOKE ALL ON FUNCTION cloud_accounts.read_github_production_evidence_policy_v1(uuid,uuid,text,text,uuid) FROM PUBLIC;
DO $acl$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR NOT EXISTS (
    SELECT FROM pg_proc f WHERE f.oid='cloud_accounts.read_github_production_evidence_policy_v1(uuid,uuid,text,text,uuid)'::regprocedure
      AND f.proowner=current_user::regrole AND f.proacl=ARRAY[makeaclitem(f.proowner,f.proowner,'EXECUTE',false)]
  ) THEN RAISE EXCEPTION 'Production evidence policy requires original Accounts owner-only ACL'; END IF;
END
$acl$;
