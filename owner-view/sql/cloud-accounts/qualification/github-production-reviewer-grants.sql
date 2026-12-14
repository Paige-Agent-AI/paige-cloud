-- Protected Accounts resolves the enrolled application and exact PR target.
-- The original Trust owner records the corresponding managed reviewer assignment.
CREATE TABLE paige_trust.github_production_reviewer_grants (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  project_id text NOT NULL CHECK (project_id ~ '^[a-z0-9][a-z0-9-]{0,47}$'),
  application_id text NOT NULL CHECK (application_id ~ '^[a-z0-9][a-z0-9-]{0,47}$'),
  reviewer_class text NOT NULL CHECK (reviewer_class IN ('coder','ria')),
  reviewer_actor uuid NOT NULL,
  reviewer_role_id text NOT NULL CHECK (reviewer_role_id ~ '^AROA[A-Z0-9]{17}$'),
  valid_until timestamptz NOT NULL CHECK (isfinite(valid_until)),
  withdrawn_at timestamptz CHECK (isfinite(withdrawn_at))
);

CREATE UNIQUE INDEX github_production_current_reviewer_class
  ON paige_trust.github_production_reviewer_grants(tenant_id,project_id,application_id,reviewer_class)
  WHERE withdrawn_at IS NULL;
CREATE UNIQUE INDEX github_production_current_reviewer_actor
  ON paige_trust.github_production_reviewer_grants(tenant_id,project_id,application_id,reviewer_actor)
  WHERE withdrawn_at IS NULL;
CREATE UNIQUE INDEX github_production_current_reviewer_role
  ON paige_trust.github_production_reviewer_grants(tenant_id,project_id,application_id,reviewer_role_id)
  WHERE withdrawn_at IS NULL;

ALTER TABLE paige_trust.github_production_independent_head_reviews
  ADD COLUMN reviewer_grant_id uuid REFERENCES paige_trust.github_production_reviewer_grants(id);

CREATE FUNCTION paige_trust.lock_github_production_reviewer_grant_v1(
  _tenant uuid,_project text,_app text,_review uuid,_class text,_actor uuid,_role text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $grant$
DECLARE
  grant_row paige_trust.github_production_reviewer_grants%ROWTYPE;
BEGIN
  IF current_user<>'paige_cloud_trust_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_tenant,_project,_app,_review,_class,_actor,_role)<>7 THEN RETURN NULL; END IF;
  SELECT * INTO grant_row FROM paige_trust.github_production_reviewer_grants g
  WHERE (g.tenant_id,g.project_id,g.application_id,g.reviewer_class,g.reviewer_actor,g.reviewer_role_id)
    =(_tenant,_project,_app,_class,_actor,_role) AND g.withdrawn_at IS NULL FOR SHARE;
  IF NOT FOUND OR grant_row.valid_until<=clock_timestamp() THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('status','current','id',grant_row.id,'reviewId',_review,'reviewerClass',_class,
    'reviewerActor',_actor,'reviewerRoleId',_role,'validUntil',grant_row.valid_until,
    'scope',jsonb_build_object('organization',_tenant,'project',_project,'application',_app,'environment','production'));
END
$grant$;

-- The authenticated reviewer receiver supplies the exact head and IAM
-- subject. Its initial scope check alone cannot authorize an in-flight write.
CREATE FUNCTION paige_trust.record_github_production_scoped_head_review_v1(
  _grant uuid,_tenant uuid,_review uuid,_head jsonb,_class text,_actor uuid,_role text,_decision text,_observed_at timestamptz
) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $review$
DECLARE
  verified jsonb;
  previous_grant uuid;
  existing_vote boolean;
  outcome text;
BEGIN
  IF num_nonnulls(_grant,_tenant,_review,_head,_class,_actor,_role,_decision,_observed_at)<>9
    OR jsonb_typeof(_head) IS DISTINCT FROM 'object' OR pg_column_size(_head)>4096
    OR _head->>'environment' IS DISTINCT FROM 'production' OR _head->>'organization' IS DISTINCT FROM _tenant::text
  THEN RETURN 'denied'; END IF;
  verified := paige_trust.lock_github_production_reviewer_grant_v1(
    _tenant,_head->>'project',_head->>'application',_review,_class,_actor,_role);
  IF verified->>'id' IS DISTINCT FROM _grant::text THEN RETURN 'denied'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('paige.cloud.github.head-review:'||_tenant::text||':'||_review::text,0));
  SELECT v.reviewer_grant_id INTO previous_grant FROM paige_trust.github_production_independent_head_reviews v
  WHERE (v.tenant_id,v.review_id,v.reviewer_class)=(_tenant,_review,_class) FOR UPDATE;
  existing_vote := FOUND;
  IF existing_vote AND previous_grant IS DISTINCT FROM _grant THEN RETURN 'denied'; END IF;
  outcome := paige_trust.record_github_production_independent_head_review_v1(
    _tenant,_review,_head,_class,_actor,_role,_decision,_observed_at);
  IF outcome='recorded' AND NOT existing_vote THEN
    UPDATE paige_trust.github_production_independent_head_reviews v SET reviewer_grant_id=_grant
    WHERE (v.tenant_id,v.review_id,v.reviewer_class)=(_tenant,_review,_class);
  END IF;
  IF outcome='recorded' AND (verified->>'validUntil')::timestamptz<=clock_timestamp()
  THEN RAISE EXCEPTION 'Production reviewer grant expired before receipt' USING ERRCODE='42501'; END IF;
  RETURN outcome;
END
$review$;

REVOKE ALL ON paige_trust.github_production_reviewer_grants FROM PUBLIC;
REVOKE ALL ON FUNCTION paige_trust.lock_github_production_reviewer_grant_v1(uuid,text,text,uuid,text,uuid,text),
  paige_trust.record_github_production_scoped_head_review_v1(uuid,uuid,uuid,jsonb,text,uuid,text,text,timestamptz)
  FROM PUBLIC;

DO $acl$
BEGIN
  IF current_user<>'paige_cloud_trust_owner' OR pg_is_in_recovery() OR NOT EXISTS (
    SELECT FROM pg_class c JOIN pg_roles r ON r.oid=c.relowner
    WHERE c.oid='paige_trust.github_production_reviewer_grants'::regclass AND r.rolname=current_user::text
      AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND coalesce(c.relacl,acldefault('r',c.relowner))=acldefault('r',c.relowner)
  ) OR (SELECT count(*) FROM pg_proc f WHERE f.proowner=current_user::regrole AND f.prosecdef AND f.provolatile='v'
    AND f.oid IN ('paige_trust.lock_github_production_reviewer_grant_v1(uuid,text,text,uuid,text,uuid,text)'::regprocedure,
      'paige_trust.record_github_production_scoped_head_review_v1(uuid,uuid,uuid,jsonb,text,uuid,text,text,timestamptz)'::regprocedure)
    AND f.proacl=ARRAY[makeaclitem(f.proowner,f.proowner,'EXECUTE',false)])<>2
  THEN RAISE EXCEPTION 'Reviewer grants require the original Trust owner-only ACL'; END IF;
END
$acl$;
