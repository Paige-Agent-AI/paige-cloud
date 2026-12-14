-- Join the enrolled website, original independent review, approved funding
-- and native automatic target before an event can finalize its first run.
CREATE FUNCTION cloud_accounts.read_github_production_website_event_agent_run_v1(
  _installation text,_repository text,_ref text,_workflow text,_commit text,_run text,_attempt text,
  _revision uuid,_pull text,_head text,_merged_at text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $admission$
DECLARE
  project jsonb;
  scope jsonb;
  tenant uuid;
  binder uuid;
  actor uuid;
  operation uuid;
  decision_id uuid;
  pair jsonb;
  approval jsonb;
  frontier jsonb;
  member_revision uuid;
  grant_revision uuid;
  reservation uuid;
  funded_until timestamptz;
  cutoff timestamptz;
  review_entry oid;
  frontier_entry oid;
  merge_second timestamptz;
  merged_epoch numeric;
BEGIN
  IF num_nonnulls(_commit,_run,_attempt,_revision,_pull,_head,_merged_at)<>7
    OR _commit !~ '^[a-f0-9]{40}$' OR _commit=repeat('0',40) OR _head !~ '^[a-f0-9]{40}$' OR _head=repeat('0',40)
    OR _run !~ '^[1-9][0-9]{0,15}$' OR _attempt !~ '^[1-9][0-9]{0,15}$' OR _pull !~ '^[1-9][0-9]{0,15}$'
    OR _merged_at !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-5][0-9]\.[0-9]{9}Z$'
    OR NOT pg_input_is_valid(left(_merged_at,19)||'Z','timestamptz') THEN RETURN NULL; END IF;
  merge_second := (left(_merged_at,19)||'Z')::timestamptz;
  IF to_char(merge_second AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS')<>left(_merged_at,19) THEN RETURN NULL; END IF;
  merged_epoch := extract(epoch FROM merge_second)+substring(_merged_at FROM 20 FOR 10)::numeric;
  IF merged_epoch>extract(epoch FROM clock_timestamp()) THEN RETURN NULL; END IF;

  project := cloud_accounts.read_github_production_website_event_project_v1(_installation,_repository,_ref,_workflow);
  IF project->>'projectPolicyRevision' IS DISTINCT FROM _revision::text OR project->>'reviewMode' IS DISTINCT FROM 'agent'
  THEN RETURN NULL; END IF;
  scope := project->'scope';
  tenant := (scope->>'organization')::uuid;
  binder := (project->>'bindingId')::uuid;
  actor := (project->>'actor')::uuid;
  operation := cloud_accounts.github_build_operation_id_v1(tenant,binder,_ref,_commit);
  SELECT m.work_authority_revision,g.work_authority_revision INTO member_revision,grant_revision
  FROM cloud_accounts.memberships m JOIN cloud_accounts.registry_grants g USING(organization_id,account_id)
  WHERE (m.organization_id,m.account_id,g.project_id)=(tenant,actor,scope->>'project')
    AND m.revoked_at IS NULL AND g.role='owner' FOR SHARE OF m,g;
  IF NOT FOUND OR member_revision IS NULL OR grant_revision IS NULL THEN RETURN NULL; END IF;

  review_entry := to_regprocedure('paige_trust.read_github_production_website_event_review_v1(uuid,text,text,uuid,text,text,text,text)');
  frontier_entry := to_regprocedure('private.read_github_production_website_event_frontier_v1(uuid,text,text,text,timestamptz)');
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner
      JOIN (VALUES (review_entry,'paige_cloud_trust_owner'),(frontier_entry,'paige_native_work_owner')) wanted(oid,owner)
        ON wanted.oid=p.oid AND wanted.owner=r.rolname
    WHERE p.proowner=n.nspowner AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND p.prokind='f' AND p.prosecdef AND p.provolatile='v' AND NOT p.proretset AND p.prorettype='jsonb'::regtype
      AND has_schema_privilege(n.oid,'USAGE') AND has_function_privilege(p.oid,'EXECUTE')
      AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE a.grantee NOT IN (p.proowner,current_user::regrole) OR a.is_grantable))<>2
  THEN RETURN NULL; END IF;

  pair := paige_trust.read_github_production_website_event_review_v1(
    tenant,scope->>'project',scope->>'application',binder,_repository,_ref,_pull,_head);
  approval := pair->'independentReview';
  IF pair IS NULL OR extract(epoch FROM (approval->>'finalReviewedAt')::timestamptz)>=merged_epoch THEN RETURN NULL; END IF;

  SELECT f.reservation_id,f.funded_until INTO reservation,funded_until
  FROM cloud_accounts.github_production_work_funding f
  WHERE (f.organization_id,f.operation_id)=(tenant,operation) AND f.closed_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  cutoff := least((project->>'validUntil')::timestamptz,(pair->>'validUntil')::timestamptz,funded_until);
  IF cutoff<=clock_timestamp() THEN RETURN NULL; END IF;

  -- The original Work bridge acquires the target lock last. No upstream
  -- locks or writes follow it. Provider checks take place after this read.
  frontier := private.read_github_production_website_event_frontier_v1(tenant,scope->>'project',scope->>'application',_ref,cutoff);
  IF frontier IS NULL OR extract(epoch FROM (frontier->>'resumedAt')::timestamptz)>=merged_epoch OR cutoff<=clock_timestamp() THEN RETURN NULL; END IF;
  decision_id := encode(substring(sha256(convert_to('paige.cloud.website.review-grant.v1:'||operation::text||':'||
    (pair->>'reviewId'),'UTF8')) FOR 16),'hex')::uuid;
  RETURN project||jsonb_build_object('commit',_commit,'runId',_run,'runAttempt',_attempt,'pullNumber',_pull,
    'reviewId',pair->>'reviewId','operationId',operation,'reviewedHead',_head,'reviewedTree',approval->>'tree',
    'agentReviewSha256',approval->>'sha256','independentReview',approval,'automaticFrontier',frontier,'validUntil',cutoff,
    'decisionPin',jsonb_build_object('grantId',decision_id,'generation','1','fundingReservationId',reservation,
      'accountsMembershipRevision',member_revision,'accountsProjectGrantRevision',grant_revision,'reviewUntil',cutoff));
END
$admission$;

REVOKE ALL ON FUNCTION cloud_accounts.read_github_production_website_event_agent_run_v1(text,text,text,text,text,text,text,uuid,text,text,text)
  FROM PUBLIC;

DO $acl$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery() OR NOT EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid='cloud_accounts.read_github_production_website_event_agent_run_v1(text,text,text,text,text,text,text,uuid,text,text,text)'::regprocedure
      AND p.proowner=n.nspowner AND p.proowner=current_user::regrole
      AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND p.prosecdef AND p.provolatile='v'
      AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])
  THEN RAISE EXCEPTION 'Original Accounts event run reader owner and ACL required'; END IF;
END
$acl$;
