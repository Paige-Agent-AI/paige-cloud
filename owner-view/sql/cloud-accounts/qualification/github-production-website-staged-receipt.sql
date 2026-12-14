-- The original Work entry validates the native identity, attempt and target
-- before it may call this owner-only component. A staged receipt is not a send
-- claim or a serving observation.
CREATE TABLE cloud_accounts.github_production_website_staged_receipts (
  organization_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  work_id uuid NOT NULL,
  work_version bigint NOT NULL CHECK (work_version>0),
  attempt integer NOT NULL CHECK (attempt>0),
  origin text NOT NULL,
  revision text NOT NULL CHECK (revision ~ '^[0-9a-f]{64}$'),
  versions jsonb NOT NULL CHECK (jsonb_typeof(versions)='array'),
  PRIMARY KEY (organization_id,operation_id,attempt),
  FOREIGN KEY (organization_id,operation_id)
    REFERENCES cloud_accounts.github_production_website_run_evidence(organization_id,operation_id)
);

CREATE FUNCTION cloud_accounts.access_github_production_website_staged_receipt_v1(
  _mode text,_tenant uuid,_actor uuid,_operation uuid,_work uuid,_version bigint,_attempt integer,
  _context jsonb,_target jsonb,_versions jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $staged$
DECLARE
  build jsonb := _context->'githubBuild';
  scope jsonb;
  admission jsonb;
  inventory jsonb;
  saved cloud_accounts.github_production_website_staged_receipts%ROWTYPE;
  origin text := _target->>'origin';
  cutoff timestamptz;
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_mode,_tenant,_actor,_operation,_work,_version,_attempt,_context,_target)<>9
    OR _mode NOT IN ('read','record') OR _version<1 OR _attempt<1
    OR jsonb_typeof(_target) IS DISTINCT FROM 'object' OR pg_column_size(_target)>4096
    OR (origin ~ '^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]\.s3\.us-east-2\.amazonaws\.com$') IS DISTINCT FROM true
    OR (_mode='read' AND _versions IS NOT NULL)
    OR (_mode='record' AND (jsonb_typeof(_versions) IS DISTINCT FROM 'array' OR pg_column_size(_versions)>524288))
  THEN RETURN NULL; END IF;
  scope := jsonb_build_object('organization',_tenant,'project',build->>'project',
    'application',build->>'application','environment','production');
  IF _target->'scope' IS DISTINCT FROM scope THEN RETURN NULL; END IF;
  admission := cloud_accounts.lock_github_production_website_publish_stage_v1(_tenant,_actor,_operation,_context,'current');
  IF admission IS NULL THEN RETURN NULL; END IF;
  cutoff := (admission->>'cutoff')::timestamptz;
  SELECT e.website->'inventory' INTO STRICT inventory FROM cloud_accounts.github_production_website_run_evidence e
  WHERE (e.organization_id,e.operation_id)=(_tenant,_operation);

  IF _mode='record' THEN
    IF jsonb_array_length(_versions)<>jsonb_array_length(inventory) OR EXISTS (
      SELECT FROM jsonb_array_elements(_versions) WITH ORDINALITY AS p(entry,ord)
      WHERE (jsonb_typeof(entry)='object' AND entry-ARRAY['path','versionId']='{}'::jsonb
        AND entry->'path'=(inventory->(ord::integer-1))->'path'
        AND jsonb_typeof(entry->'versionId')='string'
        AND char_length(entry->>'versionId') BETWEEN 1 AND 1024 AND entry->>'versionId'<>'null'
        AND entry->>'versionId' !~ '[[:cntrl:]]') IS DISTINCT FROM true)
    THEN RETURN NULL; END IF;

    INSERT INTO cloud_accounts.github_production_website_staged_receipts VALUES
      (_tenant,_operation,_work,_version,_attempt,origin,admission->>'toRevision',_versions)
    ON CONFLICT (organization_id,operation_id,attempt) DO NOTHING;
    IF FOUND THEN
      IF cutoff<=clock_timestamp() THEN RAISE EXCEPTION 'Production staged receipt expired' USING ERRCODE='42501'; END IF;
      RETURN '{"status":"recorded"}'::jsonb;
    END IF;
  END IF;

  SELECT * INTO saved FROM cloud_accounts.github_production_website_staged_receipts r
  WHERE (r.organization_id,r.operation_id,r.attempt)=(_tenant,_operation,_attempt) FOR SHARE;
  IF cutoff<=clock_timestamp() THEN RETURN NULL; END IF;
  IF NOT FOUND THEN RETURN CASE WHEN _mode='read' THEN '{"status":"absent"}'::jsonb END; END IF;
  IF (saved.work_id,saved.work_version,saved.origin,saved.revision) IS DISTINCT FROM
    (_work,_version,origin,admission->>'toRevision') THEN RETURN NULL; END IF;
  IF _mode='record' THEN RETURN CASE WHEN saved.versions=_versions THEN '{"status":"same"}'::jsonb END; END IF;
  RETURN jsonb_build_object('status','staged','workId',_work,'operationId',_operation,'attempt',_attempt,
    'scope',scope,'toRevision',saved.revision,'artifact',admission->'artifact','inventory',inventory,'versions',saved.versions);
END
$staged$;

-- Only the original Work owner may be granted this named callback after
-- qualification of the native stage reader and writer on the primary.
CREATE FUNCTION cloud_accounts.access_github_production_website_staged_receipt_for_work_v1(
  _mode text,_tenant uuid,_actor uuid,_operation uuid,_work uuid,_version bigint,_attempt integer,
  _context jsonb,_target jsonb,_versions jsonb
) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $work$
  SELECT cloud_accounts.access_github_production_website_staged_receipt_v1(
    _mode,_tenant,_actor,_operation,_work,_version,_attempt,_context,_target,_versions)
$work$;

REVOKE ALL ON TABLE cloud_accounts.github_production_website_staged_receipts FROM PUBLIC;
REVOKE ALL ON FUNCTION cloud_accounts.access_github_production_website_staged_receipt_v1(
  text,uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb,jsonb),
  cloud_accounts.access_github_production_website_staged_receipt_for_work_v1(
    text,uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb,jsonb) FROM PUBLIC;

DO $acl$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR NOT EXISTS (SELECT FROM pg_class c JOIN pg_roles r ON r.oid=c.relowner
      WHERE c.oid='cloud_accounts.github_production_website_staged_receipts'::regclass AND c.relowner=current_user::regrole
        AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
        AND coalesce(c.relacl,acldefault('r',c.relowner))=acldefault('r',c.relowner))
    OR NOT EXISTS (SELECT FROM pg_proc p
      WHERE p.oid='cloud_accounts.access_github_production_website_staged_receipt_v1(text,uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb,jsonb)'::regprocedure
        AND p.proowner=current_user::regrole AND NOT p.prosecdef AND p.provolatile='v'
        AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])
    OR NOT EXISTS (SELECT FROM pg_proc p
      WHERE p.oid='cloud_accounts.access_github_production_website_staged_receipt_for_work_v1(text,uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb,jsonb)'::regprocedure
        AND p.proowner=current_user::regrole AND p.prosecdef AND p.provolatile='v'
        AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])
  THEN RAISE EXCEPTION 'Original Accounts staged receipt owner and ACL required'; END IF;
END
$acl$;
