DO $grants$
DECLARE
  tenant constant uuid := '10000000-0000-4000-8000-000000000001';
  review constant uuid := '10000000-0000-4000-8000-000000000012';
  coder constant uuid := '10000000-0000-4000-8000-000000000013';
  ria constant uuid := '10000000-0000-4000-8000-000000000014';
  coder_grant constant uuid := '10000000-0000-4000-8000-000000000015';
  ria_grant constant uuid := '10000000-0000-4000-8000-000000000016';
  coder_role constant text := 'AROA'||repeat('A',17);
  ria_role constant text := 'AROA'||repeat('B',17);
  head jsonb;
BEGIN
  head := jsonb_build_object('organization',tenant,'project','shop','application','web','environment','production',
    'bindingId',gen_random_uuid(),'repositoryId','456','ref','refs/heads/main','pullNumber','72','head',repeat('a',40),
    'tree',repeat('b',40),'authorActor',gen_random_uuid());

  PERFORM pg_temp.check_head_join(paige_trust.record_github_production_scoped_head_review_v1(coder_grant,tenant,
    review,head,'coder',coder,coder_role,'approve',clock_timestamp())='denied', 'a valid IAM subject needs an existing application grant');
  INSERT INTO paige_trust.github_production_reviewer_grants
    VALUES (coder_grant,tenant,'shop','web','coder',coder,coder_role,clock_timestamp()+interval '1 minute',NULL),
      (ria_grant,tenant,'shop','web','ria',ria,ria_role,clock_timestamp()+interval '1 minute',NULL);

  PERFORM pg_temp.check_head_join(paige_trust.lock_github_production_reviewer_grant_v1(tenant,'shop','web',review,'coder',
    coder,coder_role)#>>'{scope,application}'='web', 'only the current grant for the original reviewer and app is projected');
  PERFORM pg_temp.check_head_join(paige_trust.record_github_production_scoped_head_review_v1(ria_grant,tenant,
    review,head,'coder',coder,coder_role,'approve',clock_timestamp())='denied', 'the credential cannot switch its reviewer grant');
  PERFORM pg_temp.check_head_join(paige_trust.record_github_production_scoped_head_review_v1(coder_grant,tenant,
    review,head||'{"application":"foreign"}'::jsonb,'coder',coder,coder_role,'approve',clock_timestamp())='denied',
    'a standing reviewer cannot record an approval for a different app');
  PERFORM pg_temp.check_head_join(paige_trust.record_github_production_scoped_head_review_v1(ria_grant,tenant,
    review,head,'ria',ria,ria_role,'approve',clock_timestamp())='denied', 'the scoped final reviewer must follow the coder');
  PERFORM pg_temp.check_head_join(paige_trust.record_github_production_scoped_head_review_v1(coder_grant,tenant,
    review,head,'coder',coder,coder_role,'approve',clock_timestamp())='recorded', 'the qualified coder can record on the original Trust head');
  PERFORM pg_temp.check_head_join(paige_trust.record_github_production_scoped_head_review_v1(ria_grant,tenant,
    review,head,'ria',ria,ria_role,'approve',clock_timestamp())='recorded', 'the separately granted RIA can record the same head');
  UPDATE paige_trust.github_production_reviewer_grants SET withdrawn_at=clock_timestamp() WHERE id=coder_grant;
  PERFORM pg_temp.check_head_join(paige_trust.record_github_production_scoped_head_review_v1(coder_grant,tenant,
    gen_random_uuid(),head,'coder',coder,coder_role,'approve',clock_timestamp())='denied', 'withdrawing the standing grant denies later review writes');
  PERFORM pg_temp.check_head_join(NOT has_function_privilege('paige_cloud_account_runtime',
    'paige_trust.record_github_production_scoped_head_review_v1(uuid,uuid,uuid,jsonb,text,uuid,text,text,timestamptz)','EXECUTE')
    AND NOT has_table_privilege('paige_cloud_account_runtime','paige_trust.github_production_reviewer_grants','SELECT,INSERT,UPDATE'),
    'ordinary Accounts runtime cannot write scoped reviewer records or access raw grant rows');
END
$grants$;
