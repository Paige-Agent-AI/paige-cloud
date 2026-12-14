-- The original Trust owner retains independently authenticated pre-merge input.
-- The existing production review decision still joins the successful merge CI,
-- original Accounts authority and funding before it can admit Work.
CREATE TABLE paige_trust.github_production_independent_head_reviews (
  tenant_id uuid NOT NULL,
  review_id uuid NOT NULL,
  reviewer_class text NOT NULL CHECK (reviewer_class IN ('coder','ria')),
  reviewer_actor uuid NOT NULL,
  reviewer_role_id text NOT NULL CHECK (reviewer_role_id ~ '^AROA[A-Z0-9]{17}$'),
  reviewed_head jsonb NOT NULL,
  approved_at timestamptz CHECK (isfinite(approved_at)),
  withdrawn_at timestamptz CHECK (isfinite(withdrawn_at)),
  PRIMARY KEY (tenant_id,review_id,reviewer_class),
  UNIQUE (tenant_id,review_id,reviewer_actor),
  UNIQUE (tenant_id,review_id,reviewer_role_id),
  CHECK (approved_at IS NOT NULL OR withdrawn_at IS NOT NULL),
  CHECK (withdrawn_at IS NULL OR approved_at IS NULL OR withdrawn_at>=approved_at)
);

CREATE FUNCTION paige_trust.record_github_production_independent_head_review_v1(
  _tenant uuid,_review uuid,_head jsonb,_class text,_actor uuid,_role text,_decision text,_observed_at timestamptz
) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $record$
DECLARE
  prior paige_trust.github_production_independent_head_reviews%ROWTYPE;
  keys constant text[] := ARRAY['organization','project','application','environment','bindingId','repositoryId',
    'ref','pullNumber','head','tree','authorActor'];
  id constant text := '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$';
BEGIN
  IF current_user<>'paige_cloud_trust_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_tenant,_review,_head,_class,_actor,_role,_decision,_observed_at)<>8
    OR NOT isfinite(_observed_at) OR _observed_at>clock_timestamp()
    OR _class NOT IN ('coder','ria') OR _decision NOT IN ('approve','withdraw') OR _role !~ '^AROA[A-Z0-9]{17}$'
    OR jsonb_typeof(_head) IS DISTINCT FROM 'object' OR pg_column_size(_head)>4096
    OR NOT (_head ?& keys) OR _head-keys<>'{}'::jsonb
    OR EXISTS (SELECT FROM jsonb_each(_head) WHERE jsonb_typeof(value)<>'string')
    OR _head->>'organization'<>_tenant::text OR _head->>'environment'<>'production'
    OR _head->>'authorActor' !~ id OR _head->>'bindingId' !~ id OR _head->>'authorActor'=_actor::text
    OR _head->>'project' !~ '^[a-z0-9][a-z0-9-]{0,47}$' OR _head->>'application' !~ '^[a-z0-9][a-z0-9-]{0,47}$'
    OR _head->>'ref' !~ '^refs/heads/[^[:space:][:cntrl:]]+$'
    OR _head->>'repositoryId' !~ '^[1-9][0-9]{0,15}$' OR _head->>'pullNumber' !~ '^[1-9][0-9]{0,15}$'
    OR _head->>'head' !~ '^[a-f0-9]{40}$' OR _head->>'head'=repeat('0',40)
    OR _head->>'tree' !~ '^[a-f0-9]{40}$' OR _head->>'tree'=repeat('0',40)
  THEN RETURN 'denied'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('paige.cloud.github.head-review:'||_tenant::text||':'||_review::text,0));
  IF EXISTS (SELECT FROM paige_trust.github_production_independent_head_reviews r
    WHERE (r.tenant_id,r.review_id)=(_tenant,_review) AND (r.reviewed_head<>_head
      OR (r.reviewer_class<>_class AND (r.reviewer_actor=_actor OR r.reviewer_role_id=_role))))
  THEN RETURN 'denied'; END IF;

  -- The shared review latch establishes causal order even if the two
  -- authenticated requests arrive with the same timestamp.
  IF _class='ria' AND _decision='approve' AND NOT EXISTS (
    SELECT FROM paige_trust.github_production_independent_head_reviews r
    WHERE (r.tenant_id,r.review_id,r.reviewer_class)=(_tenant,_review,'coder')
      AND r.approved_at<=_observed_at AND r.withdrawn_at IS NULL
  ) THEN RETURN 'denied'; END IF;

  SELECT * INTO prior FROM paige_trust.github_production_independent_head_reviews r
    WHERE (r.tenant_id,r.review_id,r.reviewer_class)=(_tenant,_review,_class) FOR UPDATE;
  IF FOUND THEN
    IF (prior.reviewer_actor,prior.reviewer_role_id) IS DISTINCT FROM (_actor,_role) THEN RETURN 'denied'; END IF;
    IF prior.withdrawn_at IS NOT NULL THEN RETURN CASE _decision WHEN 'withdraw' THEN 'same' ELSE 'denied' END; END IF;
    IF _decision='approve' THEN RETURN 'same'; END IF;
    IF _observed_at<prior.approved_at THEN RETURN 'denied'; END IF;
    UPDATE paige_trust.github_production_independent_head_reviews r SET withdrawn_at=_observed_at
      WHERE (r.tenant_id,r.review_id,r.reviewer_class)=(_tenant,_review,_class);
    RETURN 'recorded';
  END IF;

  INSERT INTO paige_trust.github_production_independent_head_reviews
    (tenant_id,review_id,reviewer_class,reviewer_actor,reviewer_role_id,reviewed_head,approved_at,withdrawn_at)
  VALUES (_tenant,_review,_class,_actor,_role,_head,CASE WHEN _decision='approve' THEN _observed_at END,
    CASE WHEN _decision='withdraw' THEN _observed_at END);
  RETURN 'recorded';
END
$record$;

CREATE FUNCTION paige_trust.lock_github_production_independent_head_reviews_v1(_tenant uuid,_review uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $read$
DECLARE
  coder paige_trust.github_production_independent_head_reviews%ROWTYPE;
  ria paige_trust.github_production_independent_head_reviews%ROWTYPE;
  approved jsonb;
BEGIN
  IF current_user<>'paige_cloud_trust_owner' OR pg_is_in_recovery() OR _tenant IS NULL OR _review IS NULL
    OR current_setting('transaction_isolation')<>'read committed' THEN RETURN NULL; END IF;
  SELECT * INTO coder FROM paige_trust.github_production_independent_head_reviews r
    WHERE (r.tenant_id,r.review_id,r.reviewer_class)=(_tenant,_review,'coder') FOR SHARE;
  SELECT * INTO ria FROM paige_trust.github_production_independent_head_reviews r
    WHERE (r.tenant_id,r.review_id,r.reviewer_class)=(_tenant,_review,'ria') FOR SHARE;
  IF coder.approved_at IS NULL OR ria.approved_at IS NULL OR coder.withdrawn_at IS NOT NULL OR ria.withdrawn_at IS NOT NULL
    OR coder.approved_at>ria.approved_at OR coder.reviewed_head IS DISTINCT FROM ria.reviewed_head
    OR coder.reviewer_actor=ria.reviewer_actor OR coder.reviewer_role_id=ria.reviewer_role_id THEN RETURN NULL; END IF;
  approved := jsonb_build_object('reviewId',_review,'target',coder.reviewed_head,
    'coder',jsonb_build_object('actor',coder.reviewer_actor,'roleId',coder.reviewer_role_id,'approvedAt',
      to_char(coder.approved_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')),
    'ria',jsonb_build_object('actor',ria.reviewer_actor,'roleId',ria.reviewer_role_id,'approvedAt',
      to_char(ria.approved_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')));
  RETURN approved||jsonb_build_object('sha256',encode(sha256(convert_to(approved::text,'UTF8')),'hex'));
END
$read$;

REVOKE ALL ON TABLE paige_trust.github_production_independent_head_reviews FROM PUBLIC;
REVOKE ALL ON FUNCTION paige_trust.record_github_production_independent_head_review_v1(uuid,uuid,jsonb,text,uuid,text,text,timestamptz),
  paige_trust.lock_github_production_independent_head_reviews_v1(uuid,uuid) FROM PUBLIC;
DO $acl$
BEGIN
  IF current_user<>'paige_cloud_trust_owner' OR pg_is_in_recovery() OR NOT EXISTS (
    SELECT FROM pg_class c JOIN pg_roles r ON r.oid=c.relowner
    WHERE c.oid='paige_trust.github_production_independent_head_reviews'::regclass AND r.rolname=current_user
      AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND coalesce(c.relacl,acldefault('r',c.relowner))=acldefault('r',c.relowner)
  ) OR (SELECT count(*) FROM pg_proc f WHERE f.proowner=current_user::regrole AND NOT f.prosecdef
    AND f.oid IN ('paige_trust.record_github_production_independent_head_review_v1(uuid,uuid,jsonb,text,uuid,text,text,timestamptz)'::regprocedure,
      'paige_trust.lock_github_production_independent_head_reviews_v1(uuid,uuid)'::regprocedure)
    AND f.proacl=ARRAY[makeaclitem(f.proowner,f.proowner,'EXECUTE',false)])<>2
  THEN RAISE EXCEPTION 'Independent review evidence requires original Trust owner-only ACLs'; END IF;
END
$acl$;
