-- Load after the original disposable native Work fixture and journal.
CREATE ROLE paige_cloud_accounts_owner NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS;
GRANT CREATE ON DATABASE postgres TO paige_cloud_accounts_owner;
ALTER SCHEMA cloud_accounts OWNER TO paige_cloud_accounts_owner;
GRANT SELECT,UPDATE ON cloud_accounts.fixture_review TO paige_cloud_accounts_owner;
SET ROLE paige_cloud_accounts_owner;
CREATE FUNCTION cloud_accounts.lock_github_production_website_rollback_v1(uuid,uuid,text,text,uuid,uuid,uuid)
RETURNS timestamptz LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $lock$
  SELECT approved_until FROM cloud_accounts.fixture_review
    WHERE (native_actor,org,claim->>'project',claim->>'application')=($1,$2,$3,$4) AND admitted FOR SHARE
$lock$;
REVOKE ALL ON FUNCTION cloud_accounts.lock_github_production_website_rollback_v1(uuid,uuid,text,text,uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cloud_accounts.lock_github_production_website_rollback_v1(uuid,uuid,text,text,uuid,uuid,uuid)
  TO paige_native_work_owner;
RESET ROLE;

DO $test$
DECLARE
  reviewed cloud_accounts.fixture_review;
  work public.paige_durable_work%ROWTYPE;
  scope jsonb;
  selected jsonb;
  change_set text;
  policy uuid := '55555555-5555-5555-5555-555555555555';
  previous_release uuid := '66666666-6666-6666-6666-666666666666';
  rollback_operation uuid := '77777777-7777-7777-7777-777777777777';
  registered jsonb;
  lifecycle jsonb;
  promotion jsonb;
  inventory jsonb := jsonb_build_array(jsonb_build_object('path','index.html','bytes',100,'sha256',repeat('e',64)));
  previous_inventory jsonb := jsonb_build_array(jsonb_build_object('path','index.html','bytes',87,'sha256',repeat('f',64)));
  receipt jsonb;
BEGIN
  SELECT * INTO STRICT reviewed FROM cloud_accounts.fixture_review WHERE admitted;
  SET LOCAL ROLE paige_native_work_owner;
  SELECT * INTO STRICT work FROM public.paige_durable_work WHERE tenant_id=reviewed.org AND intent_id=reviewed.operation;
  scope := jsonb_build_object('organization',reviewed.org,'project','storefront','application','ordinary','environment','production');
  selected := jsonb_build_object('scope',scope,'actor',reviewed.native_actor,'operationId',reviewed.operation,
    'workId',work.id,'attempt',1,'action','publish','fromRevision',repeat('a',64),'toRevision',repeat('b',64),
    'target',jsonb_build_object('scope',scope,'hostname','store.example.com','distributionId','EXAMPLEEDGE',
      'stackId','arn:aws:cloudformation:us-east-2:111122223333:stack/store/11111111-1111-1111-1111-111111111111'),
    'source',jsonb_build_object('commit',repeat('a',40),'ref','refs/heads/main','repositoryId','47','runId','500','runAttempt','1'),
    'artifact',jsonb_build_object('id','900','sha256',repeat('c',64)));
  promotion := jsonb_build_object('policyRevision',policy);
  INSERT INTO private.github_production_website_targets
    (organization_id,project_id,application_id,provider_target,production_ref,policy_revision,automatic,incumbent)
  VALUES (reviewed.org,'storefront','ordinary',selected->'target','refs/heads/main',policy,true,
    jsonb_build_object('releaseId',previous_release,'commit',repeat('d',40),'revision',repeat('a',64),'workId',NULL,
      'inventory',previous_inventory));
  change_set := 'arn:aws:cloudformation:us-east-2:111122223333:changeSet/paige-release-'||reviewed.operation||
    '/44444444-4444-4444-4444-444444444444';
  PERFORM pg_temp.proof(private.read_github_production_website_job_v1(reviewed.org,'storefront','ordinary',reviewed.operation,
    work.id)=jsonb_build_object('action','publish','scope',scope,'operationId',reviewed.operation,'workId',work.id,
      'attempt',1,'target',selected->'target','state','ready')
    AND private.read_github_production_website_job_v1(reviewed.org,'storefront','other',reviewed.operation,work.id) IS NULL
    AND private.read_github_production_website_job_v1(reviewed.org,'storefront','ordinary',gen_random_uuid(),work.id) IS NULL,
    'a queued pointer selects its original scoped publish Work and does not supply the action or target');
  PERFORM pg_temp.proof(private.claim_github_production_website_effect_v1(work.id,1,reviewed.operation,reviewed.org,
    reviewed.native_actor,work.version,work.authority_context,selected,inventory,change_set,clock_timestamp()-interval '1 second',promotion)
    ='unavailable','website journal denies expired authority');
  PERFORM pg_temp.proof(private.claim_github_production_website_effect_v1(work.id,1,reviewed.operation,reviewed.org,
    reviewed.native_actor,work.version,work.authority_context,selected,inventory,replace(change_set,'111122223333','111122223334'),
    reviewed.approved_until,promotion)='unavailable','website journal denies a different provider account');
  PERFORM pg_temp.proof(private.claim_github_production_website_effect_v1(work.id,1,reviewed.operation,reviewed.org,
    reviewed.native_actor,work.version,work.authority_context,selected,inventory,change_set,reviewed.approved_until,promotion)
    ='fresh','website journal claims the exact original production Work');
  PERFORM pg_temp.proof((SELECT dispatch_started_attempt=1 AND request_payload->'websiteRelease'=selected AND version=2
    FROM public.paige_durable_work w WHERE w.id=work.id)
    AND (SELECT count(*)=1 FROM private.github_production_website_effects),
    'one claim and original Work mark are atomic');
  PERFORM pg_temp.proof(private.read_github_production_website_job_v1(reviewed.org,'storefront','ordinary',reviewed.operation,work.id)
    ->>'state'='observing','a claimed send always reopens as observation-only');
  lifecycle := private.read_github_production_website_lifecycle_v1(reviewed.org,'storefront','ordinary');
  PERFORM pg_temp.proof(lifecycle->'candidate'=jsonb_build_object('workId',work.id,'commit',repeat('a',40),
      'state','unconfirmed','checks','[]'::jsonb) AND lifecycle#>>'{live,commit}'=repeat('d',40)
    AND lifecycle->'rollback'='null'::jsonb
    AND private.read_github_production_website_lifecycle_v1(reviewed.org,'storefront','other') IS NULL,
    'an unresolved publish identifies the exact scoped candidate while serving stays on the incumbent');
  PERFORM pg_temp.proof(private.claim_github_production_website_effect_v1(work.id,1,reviewed.operation,reviewed.org,
    reviewed.native_actor,work.version,work.authority_context,selected,inventory,change_set,reviewed.approved_until,promotion)
    ='prior','lost provider acknowledgment reopens the original claim');
  PERFORM pg_temp.proof(private.claim_github_production_website_effect_v1(work.id,1,reviewed.operation,reviewed.org,
    reviewed.native_actor,work.version,work.authority_context,selected||jsonb_build_object('toRevision',repeat('d',64)),
    inventory,change_set,reviewed.approved_until,promotion)='unavailable','substituted replay never obtains a second claim');
  receipt := jsonb_build_object('workId',work.id,'attempt',1,'operationId',reviewed.operation,'releaseId',reviewed.operation,
    'commit',repeat('a',40),'githubRunId','500','githubRunAttempt','1','artifactId','900','artifactSha256',repeat('c',64),
    'servingRevision',repeat('b',64),'rollbackRevision',repeat('a',64),'hostname','store.example.com');
  PERFORM pg_temp.proof(NOT private.record_github_production_website_serving_v1(work.id,1,receipt||'{"hostname":"foreign.example.com"}')
    AND NOT private.record_github_production_website_serving_v1(work.id,2,receipt)
    AND (SELECT serving IS NULL FROM private.github_production_website_effects WHERE work_id=work.id),
    'a mismatched observation leaves the claim unresolved');
  IF private.record_github_production_website_serving_v1(work.id,1,receipt) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Exact serving receipt refused'; END IF;
  PERFORM pg_temp.proof(private.record_github_production_website_serving_v1(work.id,1,receipt)
    AND (SELECT status='succeeded' AND version=3 FROM public.paige_durable_work WHERE id=work.id),
    'exact serving receipt settles the original Work once');
  PERFORM pg_temp.proof(private.read_github_production_website_effect_v1(work.id,1,reviewed.org,'storefront','ordinary')->'serving'=receipt
    AND private.read_github_production_website_effect_v1(work.id,1,gen_random_uuid(),'storefront','ordinary') IS NULL
    AND private.read_github_production_website_effect_v1(work.id,1,reviewed.org,'storefront','other') IS NULL,
    'only the original scoped target reopens the exact effect');
  PERFORM pg_temp.proof(private.read_github_production_website_lifecycle_v1(reviewed.org,'storefront','ordinary')#>>'{live,commit}'=repeat('a',40)
    AND private.read_github_production_website_lifecycle_v1(reviewed.org,'storefront','ordinary')#>>'{rollback,targetReleaseId}'=previous_release::text
    AND private.read_github_production_website_lifecycle_v1(reviewed.org,'storefront','ordinary')->'candidate'='null'::jsonb,
    'the observed commit and eligible prior release are visible together');
  PERFORM pg_temp.proof(private.read_github_production_website_retained_release_v1(reviewed.org,'storefront','ordinary',
      reviewed.operation)->'inventory'=inventory
    AND private.read_github_production_website_retained_release_v1(reviewed.org,'storefront','ordinary',previous_release)
      ->'inventory'=previous_inventory
    AND private.read_github_production_website_retained_release_v1(reviewed.org,'storefront','other',previous_release) IS NULL,
    'only the registered application can recover the incumbent and verified publication inventories');
  registered := private.register_github_production_website_rollback_v1(reviewed.native_actor,reviewed.org,'storefront','ordinary',
    rollback_operation,reviewed.operation,previous_release);
  PERFORM pg_temp.proof(registered->>'status'='accepted' AND registered->>'workId' IS NOT NULL
    AND private.register_github_production_website_rollback_v1(reviewed.native_actor,reviewed.org,'storefront','ordinary',
      rollback_operation,reviewed.operation,previous_release)=registered||'{"status":"duplicate"}'::jsonb
    AND private.register_github_production_website_rollback_v1(reviewed.native_actor,reviewed.org,'storefront','ordinary',
      gen_random_uuid(),reviewed.operation,previous_release)='{"status":"changed"}'::jsonb,
    'same rollback request reopens one Work and denies a second operation');
  PERFORM pg_temp.proof(private.read_github_production_website_lifecycle_v1(reviewed.org,'storefront','ordinary')#>>'{lastRollback,state}'='unconfirmed'
    AND private.read_github_production_website_lifecycle_v1(reviewed.org,'storefront','ordinary')#>>'{lastRollback,workId}'=registered->>'workId',
    'the accepted rollback is visible before any provider effect');
  SELECT * INTO STRICT work FROM public.paige_durable_work WHERE tenant_id=reviewed.org AND intent_id=rollback_operation;
  PERFORM pg_temp.proof(private.read_github_production_website_job_v1(reviewed.org,'storefront','ordinary',rollback_operation,work.id)
    ->>'action'='rollback' AND private.read_github_production_website_job_v1(reviewed.org,'storefront','ordinary', reviewed.operation,
      (receipt->>'workId')::uuid)->>'state'='settled','a new rollback and its previously settled publish stay independently attributable');
  selected := selected||jsonb_build_object('action','rollback','workId',work.id,'operationId',rollback_operation,
    'releaseId',previous_release,'fromRevision',repeat('b',64),'toRevision',repeat('a',64),
    'source',selected->'source'||jsonb_build_object('commit',repeat('d',40)));
  change_set := replace(change_set,reviewed.operation::text,rollback_operation::text);
  promotion := promotion||'{"pauseAutomatic":true}'::jsonb;
  PERFORM pg_temp.proof(private.claim_github_production_website_effect_v1(work.id,1,rollback_operation,reviewed.org,
    reviewed.native_actor,work.version,work.authority_context,selected,inventory,change_set,reviewed.approved_until,promotion)
    ='unavailable','a rollback cannot claim a different inventory for the retained destination');
  IF private.claim_github_production_website_effect_v1(work.id,1,rollback_operation,reviewed.org,
    reviewed.native_actor,work.version,work.authority_context,selected,previous_inventory,change_set,reviewed.approved_until,promotion)
    IS DISTINCT FROM 'fresh' THEN RAISE EXCEPTION 'Exact rollback claim refused'; END IF;
  PERFORM pg_temp.proof(private.read_github_production_website_lifecycle_v1(reviewed.org,'storefront','ordinary')->'paused'='true'::jsonb
    AND private.read_github_production_website_lifecycle_v1(reviewed.org,'storefront','ordinary')->'candidate'='null'::jsonb,
    'rollback claims the retained release and pauses automatic promotion atomically');
  receipt := receipt||jsonb_build_object('workId',work.id,'operationId',rollback_operation,'releaseId',previous_release,
    'commit',repeat('d',40),'servingRevision',repeat('a',64),'rollbackRevision',repeat('b',64));
  IF private.record_github_production_website_serving_v1(work.id,1,receipt) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Exact rollback receipt refused'; END IF;
  PERFORM pg_temp.proof(private.read_github_production_website_lifecycle_v1(reviewed.org,'storefront','ordinary')#>>'{lastRollback,operationId}'=rollback_operation::text
    AND private.read_github_production_website_lifecycle_v1(reviewed.org,'storefront','ordinary')#>>'{live,commit}'=repeat('d',40),
    'rollback receipt identifies the exact original operation and restored commit');
  PERFORM pg_temp.proof(NOT has_table_privilege('paige_cloud_account_runtime',
    'private.github_production_website_effects','SELECT') AND NOT has_function_privilege('paige_cloud_account_runtime',
    'private.record_github_production_website_serving_v1(uuid,integer,jsonb)','EXECUTE')
    AND NOT has_function_privilege('paige_cloud_account_runtime',
    'private.read_github_production_website_retained_release_v1(uuid,text,text,uuid)','EXECUTE'),
    'ordinary Accounts runtime cannot read or manufacture a website receipt');
  RESET ROLE;
END
$test$;
