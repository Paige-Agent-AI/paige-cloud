-- Disposable integration of the original Accounts, Trust and Work packages.
BEGIN;
CREATE FUNCTION pg_temp.production(ok boolean,label text) RETURNS void LANGUAGE plpgsql AS $check$
BEGIN
  IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'Production authority proof: %',label; END IF;
  RAISE NOTICE 'PRODUCTION AUTHORITY PASS: %',label;
END
$check$;

INSERT INTO cloud_accounts.accounts(id,identity_issuer,identity_subject,email)
  VALUES ('10000000-0000-4000-8000-000000000031','test','test','one@example.test');
INSERT INTO cloud_accounts.organizations(id,created_by,name)
  VALUES ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000031','Example');
INSERT INTO cloud_accounts.memberships(organization_id,account_id,role)
  SELECT id,created_by,'owner' FROM cloud_accounts.organizations;
INSERT INTO cloud_accounts.registry_projects(organization_id,id,name)
  SELECT id,'example','Example' FROM cloud_accounts.organizations;
INSERT INTO cloud_accounts.registry_grants(organization_id,project_id,account_id,role)
  SELECT organization_id,'example',account_id,'owner' FROM cloud_accounts.memberships;
INSERT INTO cloud_accounts.registry_applications(organization_id,project_id,id,name,kind,source_repository)
  SELECT organization_id,id,'app','App','application','Example/Repo' FROM cloud_accounts.registry_projects;
INSERT INTO cloud_accounts.registry_environments(organization_id,project_id,id)
  SELECT organization_id,id,'production' FROM cloud_accounts.registry_projects;
INSERT INTO cloud_accounts.registry_targets(organization_id,project_id,application_id,environment_id)
  SELECT organization_id,project_id,id,'production' FROM cloud_accounts.registry_applications;
INSERT INTO cloud_accounts.github_repository_installation_receipts
  (id,organization_id,project_id,application_id,environment_id,requester,installation_id,repository_id,repository,
    github_user_id,registration_witness,expires_at)
  SELECT '10000000-0000-4000-8000-000000000041',t.organization_id,t.project_id,t.application_id,t.environment_id,
    o.created_by,'123','456','example/repo','25',repeat('e',64),clock_timestamp()+interval '2 minutes'
  FROM cloud_accounts.registry_targets t JOIN cloud_accounts.organizations o ON t.organization_id=o.id;
INSERT INTO cloud_accounts.repository_bindings
  (id,organization_id,project_id,application_id,environment_id,repository_id,repository,ref,delivery_method,github_installation_receipt_id)
  SELECT '10000000-0000-4000-8000-000000000011',organization_id,project_id,application_id,environment_id,repository_id,
    'Example/Repo','refs/heads/main','paige-github-app.v1',id FROM cloud_accounts.github_repository_installation_receipts;

SET LOCAL ROLE paige_native_work_owner;
INSERT INTO auth.users(id) VALUES ('10000000-0000-4000-8000-000000000031');
INSERT INTO public.tenants(id,slug,name,status) VALUES ('10000000-0000-4000-8000-000000000001',
  'cloud-work-10000000-0000-4000-8000-000000000001','Example','active');
INSERT INTO public.tenant_members(tenant_id,user_id,role,status,is_owner)
  VALUES ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000031','member','active',false);
RESET ROLE;

-- Fixture-only grants for the named functions. Production adds no grant here.
GRANT USAGE ON SCHEMA paige_trust TO paige_cloud_accounts_owner;
GRANT EXECUTE ON FUNCTION paige_trust.lock_github_production_review_v1(uuid,uuid,uuid,jsonb),
  paige_trust.lock_github_production_review_read_v1(uuid,uuid,uuid,jsonb) TO paige_cloud_accounts_owner;
GRANT USAGE ON SCHEMA cloud_accounts TO paige_native_work_owner;
GRANT EXECUTE ON FUNCTION cloud_accounts.read_github_standing_work_principal_v1(uuid,jsonb),
  cloud_accounts.lock_github_standing_work_registration_v1(uuid,jsonb),
  cloud_accounts.lock_github_production_review_admission_v1(uuid,uuid,uuid,uuid,jsonb,text,text),
  cloud_accounts.lock_github_production_work_read_v1(uuid,uuid,uuid,uuid,uuid,uuid,jsonb) TO paige_native_work_owner;

DO $discovery_fixture$
BEGIN
  IF to_regprocedure('paige_trust.find_github_production_reviews_v1(uuid,uuid,text,text,uuid)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION paige_trust.find_github_production_reviews_v1(uuid,uuid,text,text,uuid) TO paige_cloud_accounts_owner;
  END IF;
  IF to_regprocedure('paige_trust.find_github_production_evidence_selection_v1(uuid,uuid,text,text,uuid)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION paige_trust.find_github_production_evidence_selection_v1(uuid,uuid,text,text,uuid)
      TO paige_cloud_accounts_owner;
  END IF;
  IF to_regprocedure('paige_trust.find_github_production_saved_review_v1(uuid,uuid,uuid,jsonb)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION paige_trust.find_github_production_saved_review_v1(uuid,uuid,uuid,jsonb) TO paige_cloud_accounts_owner;
  END IF;
  IF to_regprocedure('private.list_github_production_saved_deliveries_v1(uuid,uuid,text,text)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION cloud_accounts.find_github_production_saved_review_v1(uuid,uuid,uuid,jsonb),
      cloud_accounts.read_github_production_terminal_status_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb) TO paige_native_work_owner;
  END IF;
END
$discovery_fixture$;

DO $proof$
DECLARE
  tenant constant uuid := '10000000-0000-4000-8000-000000000001';
  actor constant uuid := '10000000-0000-4000-8000-000000000031';
  binding constant uuid := '10000000-0000-4000-8000-000000000011';
  grant_id constant uuid := '10000000-0000-4000-8000-000000000021';
  review constant uuid := '10000000-0000-4000-8000-000000000051';
  funds constant uuid := '10000000-0000-4000-8000-000000000061';
  expiry timestamptz := clock_timestamp()+interval '1 minute';
  operation uuid;
  source jsonb;
  claim jsonb;
  approval jsonb;
  result jsonb;
  work_id uuid;
  publication constant uuid := '10000000-0000-4000-8000-000000000071';
  archive jsonb;
  target jsonb;
  launch jsonb;
  issuer jsonb;
  send jsonb;
  discovery boolean := to_regprocedure('cloud_accounts.read_github_production_deployable_reviews_v1(uuid,uuid,text,text)') IS NOT NULL;
  evidence_policy boolean := to_regprocedure('cloud_accounts.read_github_production_evidence_policy_v1(uuid,uuid,text,text,uuid)') IS NOT NULL;
  event_lookup boolean := to_regprocedure('paige_trust.find_github_production_workflow_review_v1(text,text,text,text,text,text,text)') IS NOT NULL;
  saved_delivery boolean := to_regprocedure('private.list_github_production_saved_deliveries_v1(uuid,uuid,text,text)') IS NOT NULL;
  evidence jsonb;
  other_tenant constant uuid := '10000000-0000-4000-8000-000000000002';
  other_actor constant uuid := '10000000-0000-4000-8000-000000000032';
  other_operation constant uuid := '10000000-0000-4000-8000-000000000062';
  other_review constant uuid := '10000000-0000-4000-8000-000000000052';
  agent_proof jsonb;
BEGIN
  operation := cloud_accounts.github_build_operation_id_v1(tenant,binding,'refs/heads/main',repeat('a',40));
  source := jsonb_build_object('organization',tenant,'project','example','application','app','environment','production',
    'bindingId',binding,'repositoryId','456','installationId','123','ref','refs/heads/main','commit',repeat('a',40));
  claim := source||jsonb_build_object('grantId',grant_id,'grantGeneration','1');
  SELECT jsonb_build_object('reviewId',review,'generation','1','reviewEvidenceSha256',repeat('e',64),
    'ciEvidenceSha256',repeat('f',64),'fundingReservationId',funds,'accountsMembershipRevision',m.work_authority_revision,
    'accountsProjectGrantRevision',g.work_authority_revision) INTO STRICT approval
    FROM cloud_accounts.memberships m JOIN cloud_accounts.registry_grants g USING(organization_id,account_id)
    WHERE m.organization_id=tenant AND m.account_id=actor;

  SET LOCAL ROLE paige_cloud_trust_owner;
  IF evidence_policy THEN
    evidence := jsonb_build_object('evidenceInstallationId','321','pullNumber','20','reviewerId','41',
      'requesterGitHubId','42','approvalId','23','workflowPath','.github/workflows/ci.yml',
      'workflowSha256',repeat('a',64),'workflowId','13','runId','15','runAttempt','2');
    PERFORM pg_temp.production(NOT paige_trust.publish_github_production_review_v1(grant_id,operation,actor,source,
        approval||jsonb_build_object('evidence',evidence||'{"evidenceInstallationId":"123"}'),expiry)
      AND NOT paige_trust.publish_github_production_review_v1(grant_id,operation,actor,source,
        approval||jsonb_build_object('evidence',evidence||'{"workflowPath":"ci.yml"}'),expiry)
      AND NOT paige_trust.publish_github_production_review_v1(grant_id,operation,actor,source,
        approval||jsonb_build_object('evidence',evidence||'{"runAttempt":2}'),expiry),
      'evidence selectors are closed, typed and confined to a separate installation');
    approval := approval||jsonb_build_object('evidence',evidence);
  END IF;
  PERFORM pg_temp.production(paige_trust.publish_github_production_review_v1(grant_id,operation,actor,source,approval,expiry),
    'exact production evidence is retained in the original Trust ledger');
  IF evidence_policy THEN
    PERFORM pg_temp.production(NOT paige_trust.publish_github_production_review_v1(grant_id,operation,actor,source,
        approval||jsonb_build_object('evidence',evidence||'{"evidenceInstallationId":"654"}'),expiry),
      'the original evidence installation cannot be replaced on replay');
  END IF;
  IF event_lookup AND evidence_policy THEN
    result := paige_trust.find_github_production_workflow_review_v1('321','456','refs/heads/main',repeat('a',40),'13','15','2');
    PERFORM pg_temp.production(result->>'actor'=actor::text AND result->>'reviewId'=review::text
      AND result->>'operationId'=operation::text AND result#>>'{scope,organization}'=tenant::text
      AND result#>>'{scope,application}'='app' AND result#>>'{run,evidenceInstallationId}'='321',
      'GitHub event resolves the enrolled application and actor from the original Trust review');
    PERFORM pg_temp.production(
      paige_trust.find_github_production_workflow_review_v1('123','456','refs/heads/main',repeat('a',40),'13','15','2')->>'status'='ineligible'
      AND paige_trust.find_github_production_workflow_review_v1('321','457','refs/heads/main',repeat('a',40),'13','15','2')->>'status'='ineligible'
      AND paige_trust.find_github_production_workflow_review_v1('321','456','refs/heads/foreign',repeat('a',40),'13','15','2')->>'status'='ineligible'
      AND paige_trust.find_github_production_workflow_review_v1('321','456','refs/heads/main',repeat('a',40),'13','15','3')->>'status'='ineligible'
      AND NOT has_function_privilege('paige_cloud_account_runtime',
        'paige_trust.find_github_production_workflow_review_v1(text,text,text,text,text,text,text)','EXECUTE'),
      'source issuer, foreign repository and ref, another attempt and ordinary runtime all deny');
    agent_proof := evidence-ARRAY['reviewerId','requesterGitHubId','approvalId']||jsonb_build_object(
      'reviewMode','agent','reviewedHead',repeat('b',40),'agentReviewSha256',repeat('e',64),'runId','55',
      'evidenceInstallationId','123','connectionMode','unified');
    PERFORM pg_temp.production(paige_trust.publish_github_production_review_v1(gen_random_uuid(),other_operation,other_actor,
      source||jsonb_build_object('organization',other_tenant,'bindingId',gen_random_uuid(),'repositoryId','458'),
      approval||jsonb_build_object('reviewId',other_review,'evidence',agent_proof),expiry),
      'an independent tenant can authorize review and release under its single GitHub App');
    result := paige_trust.find_github_production_workflow_review_v1('123','458','refs/heads/main',repeat('a',40),'13','55','2');
    PERFORM pg_temp.production(result->>'actor'=other_actor::text AND result->>'reviewId'=other_review::text
      AND result->>'operationId'=other_operation::text AND result#>>'{scope,organization}'=other_tenant::text
      AND paige_trust.find_github_production_workflow_review_v1('321','458','refs/heads/main',repeat('a',40),'13','55','2')->>'status'='ineligible'
      AND paige_trust.find_github_production_workflow_review_v1('123','458','refs/heads/main',repeat('a',40),'13','15','2')->>'status'='ineligible',
      'the second tenant resolves its own workflow when application names are identical');
  END IF;
  RESET ROLE;

  SET LOCAL ROLE paige_native_work_owner;
  PERFORM pg_temp.production(private.read_github_production_work_status_v1(actor,review,tenant,actor,operation,source)
    ='{"status":"absent"}'::jsonb,'a verified customer may distinguish the untouched operation');
  PERFORM pg_temp.production(private.register_github_production_reviewed_work_v1(actor,review,operation,claim,
    repeat('e',64),repeat('f',64),expiry) IS NULL,'verified CI and review alone cannot admit an unfunded build');
  RESET ROLE;

  SET LOCAL ROLE paige_cloud_accounts_owner;
  IF evidence_policy THEN
    PERFORM pg_temp.production(cloud_accounts.read_github_production_evidence_policy_v1(actor,tenant,'example','app',review) IS NULL,
      'the evidence reader stays closed until the original operation has current funding');
  END IF;
  IF discovery THEN
    PERFORM pg_temp.production(cloud_accounts.read_github_production_deployable_reviews_v1(actor,tenant,'example','app')->'reviews'='[]',
      'discovery does not show an unfunded review as deployable');
  END IF;
  PERFORM pg_temp.production(cloud_accounts.record_github_production_work_funding_v1(tenant,operation,funds,repeat('b',64),1000,expiry)
    AND NOT cloud_accounts.record_github_production_work_funding_v1(tenant,operation,gen_random_uuid(),repeat('b',64),1000,expiry),
    'only the same authoritative funding receipt can be retained for the operation');
  IF evidence_policy THEN
    PERFORM pg_temp.production(
      cloud_accounts.read_github_production_evidence_policy_v1(actor,tenant,'example','app',review)
      = evidence||jsonb_build_object('status','current','actor',actor,'reviewId',review,
        'scope',jsonb_build_object('organization',tenant,'project','example','application','app','environment','production'),
        'operationId',operation,'bindingId',binding,'installationId','123','repositoryId','456','repository','Example/Repo',
        'ref','refs/heads/main','commit',repeat('a',40),'validUntil',expiry),
      'the protected reader receives only the exact source and evidence installation policy');
    PERFORM pg_temp.production(cloud_accounts.read_github_production_evidence_policy_v1(gen_random_uuid(),tenant,'example','app',review) IS NULL
      AND cloud_accounts.read_github_production_evidence_policy_v1(actor,gen_random_uuid(),'example','app',review) IS NULL
      AND cloud_accounts.read_github_production_evidence_policy_v1(actor,tenant,'example','other',review) IS NULL
      AND cloud_accounts.read_github_production_evidence_policy_v1(actor,tenant,'example','app',gen_random_uuid()) IS NULL,
      'evidence policy denies foreign actor, tenant, application and review');
  END IF;
  IF discovery THEN
    PERFORM pg_temp.production(cloud_accounts.read_github_production_deployable_reviews_v1(actor,tenant,'example','app')
      =jsonb_build_object('actor',actor,'organization',tenant,'project','example','application','app','reviews',
        jsonb_build_array(jsonb_build_object('reviewId',review,'repository','Example/Repo',
          'ref','refs/heads/main','commit',repeat('a',40)))),
      'discovery projects only the exact funded reviewed revision');
    PERFORM pg_temp.production(cloud_accounts.read_github_production_deployable_reviews_v1(gen_random_uuid(),tenant,'example','app') IS NULL
      AND cloud_accounts.read_github_production_deployable_reviews_v1(actor,gen_random_uuid(),'example','app') IS NULL
      AND cloud_accounts.read_github_production_deployable_reviews_v1(actor,tenant,'example','another-app') IS NULL,
      'discovery denies a substituted actor, organization or app');
    PERFORM pg_temp.production(NOT has_function_privilege('paige_cloud_account_runtime',
      'cloud_accounts.read_github_production_deployable_reviews_v1(uuid,uuid,text,text)','EXECUTE')
      AND NOT has_function_privilege('paige_cloud_account_runtime',
      'paige_trust.find_github_production_reviews_v1(uuid,uuid,text,text,uuid)','EXECUTE'),
      'ordinary runtime has no direct native discovery access');
  END IF;
  SET LOCAL ROLE paige_native_work_owner;
  PERFORM pg_temp.production(private.register_github_production_reviewed_work_v1(actor,review,operation,claim,
    repeat('e',64),repeat('0',64),expiry) IS NULL,'funding cannot substitute unverified CI');
  result := private.register_github_production_reviewed_work_v1(actor,review,operation,claim,repeat('e',64),repeat('f',64),expiry);
  PERFORM pg_temp.production(result->>'status'='accepted' AND result#>>'{receipt,workVersion}'='1'
    AND (SELECT count(*)=1 FROM public.paige_durable_work),'real Accounts/Trust callbacks permit one original Work');
  PERFORM pg_temp.production(private.register_github_production_reviewed_work_v1(actor,review,operation,claim,
    repeat('e',64),repeat('f',64),expiry)->>'status'='duplicate','same production request reuses the same Work');
  RESET ROLE;

  IF to_regprocedure('cloud_accounts.record_github_production_build_source_v1(uuid,uuid,uuid,uuid,bigint,integer,jsonb,uuid,jsonb,jsonb)')
      IS NOT NULL THEN
    work_id := (result#>>'{receipt,workId}')::uuid;
    archive := jsonb_build_object('bucket','fixture-artifacts','key',concat('managed-builds/',tenant,
      '/example/app/production/source/',repeat('a',40),'.zip'),'versionId','exact-source-v1','sha256',repeat('c',64),'bytes',4096);
    target := jsonb_build_object('projectArn','arn:aws:codebuild:us-east-2:123456789012:project/qualified-production-build',
      'serviceRoleArn','arn:aws:iam::123456789012:role/qualified-production-build',
      'senderRole','qualified-production-sender','recipe',jsonb_build_object('kind','codebuild-inline-buildspec.v1','sha256',repeat('d',64)));
    launch := jsonb_build_object('artifactOperationId',publication,'sourceArchive',archive,'recipe',target->'recipe');
    issuer := jsonb_build_object('arn','arn:aws:sts::123456789012:assumed-role/qualified-production-sender/paige-work-'||operation,
      'principalId','AROAFIXTURE:paige-work-'||operation,'accessKeyIdSha256',repeat('a',64));
    SET LOCAL ROLE paige_cloud_accounts_owner;
    PERFORM pg_temp.production(NOT cloud_accounts.record_github_production_build_source_v1(tenant,actor,operation,work_id,1,1,
        claim,publication,archive||'{"key":"foreign/production.zip"}',target)
      AND cloud_accounts.record_github_production_build_source_v1(tenant,actor,operation,work_id,1,1,claim,publication,archive,target)
      AND NOT cloud_accounts.record_github_production_build_source_v1(tenant,actor,operation,work_id,1,1,claim,
        publication,archive||'{"versionId":"substituted"}',target),'one exact production source is recorded on original Work');
    RESET ROLE;
    SET LOCAL ROLE paige_native_work_owner;
    PERFORM pg_temp.production(private.mark_and_record_github_standing_work_start_v1(tenant,actor,operation,work_id,1,1,claim,
      launch||jsonb_build_object('recipe',(launch->'recipe')||jsonb_build_object('sha256',repeat('0',64)))) IS NULL,
      'substituted recipe cannot advance the original marker');
    PERFORM pg_temp.production(private.mark_and_record_github_standing_work_start_v1(tenant,actor,operation,work_id,1,1,claim,launch)
      ->>'workVersion'='2' AND private.mark_and_record_github_standing_work_start_v1(tenant,actor,operation,work_id,1,1,claim,launch) IS NULL,
      'the original production marker advances to v2/a1 once');
    RESET ROLE;
    SET LOCAL ROLE paige_cloud_accounts_owner;
    PERFORM pg_temp.production(cloud_accounts.claim_github_production_build_send_v1(tenant,actor,operation,work_id,2,1,
      claim,launch,issuer||'{"arn":"arn:aws:sts::123456789012:assumed-role/other/session"}') IS NULL,
      'wrong sender cannot consume the production attempt');
    send := cloud_accounts.claim_github_production_build_send_v1(tenant,actor,operation,work_id,2,1,claim,launch,issuer);
    PERFORM pg_temp.production(send->>'sendId' IS NOT NULL
      AND cloud_accounts.can_send_github_production_build_v1(tenant,actor,operation,work_id,2,1,
        claim,launch,(send->>'sendId')::uuid,issuer)
      AND cloud_accounts.claim_github_production_build_send_v1(tenant,actor,operation,work_id,2,1,claim,launch,issuer) IS NULL,
      'one production sender receives a bounded transport grant');
    PERFORM pg_temp.production(cloud_accounts.read_github_production_build_send_v1(tenant,actor,operation,work_id,2,1)->'disposition'='null'::jsonb
      AND cloud_accounts.read_github_production_build_send_v1(tenant,operation,actor,work_id,2,1) IS NULL,
      'uncertain transport is readable without a new sender grant');
    IF saved_delivery THEN
      PERFORM pg_temp.production(cloud_accounts.read_github_production_terminal_status_v1(
        tenant,actor,operation,work_id,2,1,source) IS NULL,'unknown provider response leaves terminal state unconfirmed');
    END IF;
    RESET ROLE;
  END IF;

  SET LOCAL ROLE paige_cloud_accounts_owner;
  PERFORM pg_temp.production(cloud_accounts.close_github_production_work_funding_v1(tenant,operation,funds,repeat('b',64))
    AND cloud_accounts.close_github_production_work_funding_v1(tenant,operation,funds,repeat('b',64))
    AND NOT cloud_accounts.record_github_production_work_funding_v1(tenant,operation,funds,repeat('b',64),1000,expiry),
    'funding close is replayable and the closed reservation cannot be reopened');
  IF discovery THEN
    PERFORM pg_temp.production(cloud_accounts.read_github_production_deployable_reviews_v1(actor,tenant,'example','app')->'reviews'='[]',
      'discovery stops offering a revision once its funding closes');
  END IF;
  IF send IS NOT NULL THEN
    PERFORM pg_temp.production(NOT cloud_accounts.can_send_github_production_build_v1(tenant,actor,operation,work_id,2,1,
      claim,launch,(send->>'sendId')::uuid,issuer),'a previously issued sender is fenced after funding closes');
    PERFORM pg_temp.production(NOT cloud_accounts.settle_github_production_build_send_v1(tenant,actor,operation,work_id,2,1,
      (send->>'sendId')::uuid,'other-project:10000000-0000-4000-8000-000000000099')
      AND cloud_accounts.settle_github_production_build_send_v1(tenant,actor,operation,work_id,2,1,
        (send->>'sendId')::uuid,'qualified-production-build:10000000-0000-4000-8000-000000000099')
      AND NOT cloud_accounts.settle_github_production_build_send_v1(tenant,actor,operation,work_id,2,1,(send->>'sendId')::uuid,NULL),
      'late attributable provider identity records once without new transport authority');
    IF saved_delivery THEN
      PERFORM pg_temp.production(cloud_accounts.read_github_production_terminal_status_v1(
        tenant,actor,operation,work_id,2,1,source) IS NULL,'acknowledged send alone cannot show a completed build');
      PERFORM pg_temp.production(cloud_accounts.release_github_production_build_capacity_v1(tenant,actor,operation,work_id,2,1,
        (send->>'sendId')::uuid,'qualified-production-build:10000000-0000-4000-8000-000000000099',
        jsonb_build_object('status','SUCCEEDED','evidenceSha256',repeat('a',64))), 'original observer records terminal status');
      PERFORM pg_temp.production(cloud_accounts.read_github_production_terminal_status_v1(
        tenant,actor,operation,work_id,3,1,source)='built'
        AND cloud_accounts.read_github_production_terminal_status_v1(tenant,actor,operation,work_id,1,1,source) IS NULL
        AND cloud_accounts.read_github_production_terminal_status_v1(tenant,actor,operation,work_id,3,2,source) IS NULL
        AND cloud_accounts.read_github_production_terminal_status_v1(tenant,actor,operation,work_id,3,1,source||'{"commit":"other"}') IS NULL,
        'same exact immutable source and attempt retain normalized success after funding closes');
    END IF;
  END IF;
  SET LOCAL ROLE paige_native_work_owner;
  PERFORM pg_temp.production(private.register_github_production_reviewed_work_v1(actor,review,operation,claim,
    repeat('e',64),repeat('f',64),expiry) IS NULL,'withdrawing funding closes the production effect');
  PERFORM pg_temp.production(private.read_github_production_work_status_v1(actor,review,tenant,actor,operation,source)->>'workId'
      =result#>>'{receipt,workId}'
    AND private.read_github_production_work_status_v1(gen_random_uuid(),review,tenant,actor,operation,source) IS NULL,
    'saved Work remains visible to its customer and foreign callers cannot read it');
  IF saved_delivery THEN
    PERFORM pg_temp.production(private.list_github_production_saved_deliveries_v1(actor,tenant,'example','app')
        #>>'{0,workId}'=work_id::text
      AND private.read_github_production_delivery_status_v1(actor,review,tenant,actor,operation,source)->>'buildState'='built'
      AND private.list_github_production_saved_deliveries_v1(gen_random_uuid(),tenant,'example','app')='[]'::jsonb,
      'fresh history finds the same original completed build with no funding and denies foreign viewers');
  END IF;
  RESET ROLE;

  SET LOCAL ROLE paige_cloud_trust_owner;
  PERFORM pg_temp.production(NOT paige_trust.withdraw_github_production_review_v1(grant_id,operation,tenant,actor,gen_random_uuid())
    AND paige_trust.withdraw_github_production_review_v1(grant_id,operation,tenant,actor,review)
    AND paige_trust.withdraw_github_production_review_v1(grant_id,operation,tenant,actor,review),
    'production withdrawal accepts only the exact review and an immutable replay');
  PERFORM pg_temp.production(paige_trust.lock_github_production_review_v1(grant_id,operation,actor,source) IS NULL
    AND NOT paige_trust.publish_github_production_review_v1(grant_id,operation,actor,source,approval,expiry),
    'withdrawal closes the production Trust effect even on exact republish');
  RESET ROLE;

  UPDATE cloud_accounts.memberships SET revoked_at=clock_timestamp() WHERE organization_id=tenant AND account_id=actor;
  IF evidence_policy THEN
    SET LOCAL ROLE paige_cloud_accounts_owner;
    PERFORM pg_temp.production(cloud_accounts.read_github_production_evidence_policy_v1(actor,tenant,'example','app',review) IS NULL,
      'the closed decision and revoked membership cannot reopen evidence access');
    RESET ROLE;
  END IF;
  IF discovery THEN
    SET LOCAL ROLE paige_cloud_accounts_owner;
    PERFORM pg_temp.production(cloud_accounts.read_github_production_deployable_reviews_v1(actor,tenant,'example','app') IS NULL,
      'discovery denies a revoked customer');
    RESET ROLE;
  END IF;
  SET LOCAL ROLE paige_native_work_owner;
  PERFORM pg_temp.production(private.read_github_production_work_status_v1(actor,review,tenant,actor,operation,source) IS NULL,
    'withdrawn membership closes the saved read');
  IF saved_delivery THEN
    PERFORM pg_temp.production(private.list_github_production_saved_deliveries_v1(actor,tenant,'example','app')='[]'::jsonb,
      'fresh history cannot disclose Work after membership revocation');
  END IF;
  RESET ROLE;
END
$proof$;

ROLLBACK;
