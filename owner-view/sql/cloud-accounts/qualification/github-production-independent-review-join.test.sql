CREATE FUNCTION pg_temp.check_head_join(ok boolean,label text) RETURNS void LANGUAGE plpgsql AS $check$
BEGIN
  IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'Independent review join: %',label; END IF;
  RAISE NOTICE 'PRODUCTION AUTHORITY PASS: %',label;
END
$check$;

DO $proof$
DECLARE
  tenant constant uuid := '10000000-0000-4000-8000-000000000001';
  binding constant uuid := '10000000-0000-4000-8000-000000000002';
  review constant uuid := '10000000-0000-4000-8000-000000000003';
  grant_id constant uuid := '10000000-0000-4000-8000-000000000004';
  operation constant uuid := '10000000-0000-4000-8000-000000000005';
  actor constant uuid := '10000000-0000-4000-8000-000000000006';
  coder constant uuid := '10000000-0000-4000-8000-000000000007';
  ria constant uuid := '10000000-0000-4000-8000-000000000008';
  coder_role constant text := 'AROA'||repeat('A',17);
  ria_role constant text := 'AROA'||repeat('B',17);
  observed_at constant timestamptz := clock_timestamp()-interval '3 seconds';
  review_head constant text := repeat('a',40);
  review_tree constant text := repeat('b',40);
  ttl constant timestamptz := clock_timestamp()+interval '1 minute';
  target jsonb;
  source jsonb;
  workflow jsonb;
  approval jsonb;
  pair text;
BEGIN
  target := jsonb_build_object('organization',tenant,'project','shop','application','web','environment','production',
    'bindingId',binding,'repositoryId','456','ref','refs/heads/main','pullNumber','7','head',review_head,
    'tree',review_tree,'authorActor',actor);
  source := target-ARRAY['pullNumber','head','tree','authorActor']||jsonb_build_object('commit',repeat('c',40),'installationId','123');
  workflow := jsonb_build_object('reviewMode','agent','reviewedHead',review_head,'reviewedTree',review_tree,
    'agentReviewSha256',repeat('a',64),'pullNumber','7','workflowPath','.github/workflows/main.yml',
    'workflowSha256',repeat('a',64),'workflowId','9','runId','24','runAttempt','1','evidenceInstallationId','123',
    'connectionMode','unified');
  approval := jsonb_build_object('reviewId',review,'generation','1','reviewEvidenceSha256',repeat('a',64),
    'ciEvidenceSha256',repeat('b',64),'fundingReservationId',gen_random_uuid(),'accountsMembershipRevision',gen_random_uuid(),
    'accountsProjectGrantRevision',gen_random_uuid(),'evidence',workflow);

  PERFORM pg_temp.check_head_join(NOT paige_trust.publish_github_production_review_v1(grant_id,operation,actor,source,approval,ttl),
    'agent-mode publication needs real original head-review evidence');
  PERFORM pg_temp.check_head_join(paige_trust.record_github_production_independent_head_review_v1(tenant,review,target,
    'ria',ria,ria_role,'approve',observed_at)='denied', 'final assurance cannot precede the coder at the same timestamp');
  PERFORM pg_temp.check_head_join(paige_trust.record_github_production_independent_head_review_v1(tenant,review,target,
    'coder',coder,coder_role,'approve',observed_at)='recorded'
    AND NOT paige_trust.publish_github_production_review_v1(grant_id,operation,actor,source,approval,ttl),
    'a single reviewer does not authorize the original writer');
  PERFORM pg_temp.check_head_join(paige_trust.record_github_production_independent_head_review_v1(tenant,review,target,
    'ria',ria,ria_role,'approve',observed_at)='recorded', 'original final assurance is independently retained after the coder');
  PERFORM pg_temp.check_head_join(NOT paige_trust.publish_github_production_review_v1(grant_id,operation,actor,source,approval,ttl),
    'copied or fabricated review digests cannot authorize a release');
  pair := paige_trust.lock_github_production_independent_head_reviews_v1(tenant,review)->>'sha256';
  workflow := workflow||jsonb_build_object('agentReviewSha256',pair);
  approval := approval||jsonb_build_object('reviewEvidenceSha256',pair,'evidence',workflow);

  PERFORM pg_temp.check_head_join(NOT paige_trust.publish_github_production_review_v1(grant_id,operation,actor,
    source||jsonb_build_object('bindingId',gen_random_uuid()),approval,ttl)
    AND NOT paige_trust.publish_github_production_review_v1(grant_id,operation,actor,
    source||'{"application":"another"}'::jsonb,approval,ttl), 'other bindings and apps cannot reuse the pair');
  PERFORM pg_temp.check_head_join(NOT paige_trust.publish_github_production_review_v1(grant_id,operation,actor,source,
    approval||jsonb_build_object('evidence',workflow||jsonb_build_object('reviewedTree',review_head)),ttl)
    AND NOT paige_trust.publish_github_production_review_v1(grant_id,operation,actor,source,
    approval||jsonb_build_object('evidence',workflow||'{"pullNumber":"8"}'),ttl), 'other reviewed trees and PRs cannot reuse the pair');

  PERFORM pg_temp.check_head_join(paige_trust.publish_github_production_review_v1(grant_id,operation,actor,source,approval,ttl)
    AND paige_trust.publish_github_production_review_v1(grant_id,operation,actor,source,approval,ttl),
    'the qualified pair publishes one original Trust decision');
  PERFORM pg_temp.check_head_join(paige_trust.lock_github_production_review_v1(grant_id,operation,actor,source)->'authority'=approval
    AND paige_trust.lock_github_production_review_v1(grant_id,operation,actor,source)#>>'{independentReview,tree}'=review_tree,
    'the existing effect lock returns the original, current decision');

  PERFORM pg_temp.check_head_join(paige_trust.record_github_production_independent_head_review_v1(tenant,review,target,
    'coder',coder,coder_role,'withdraw',clock_timestamp())='recorded'
    AND paige_trust.lock_github_production_review_v1(grant_id,operation,actor,source) IS NULL
    AND NOT paige_trust.publish_github_production_review_v1(grant_id,operation,actor,source,approval,ttl),
    'reviewer withdrawal closes effect and publication for the already saved decision');
  PERFORM pg_temp.check_head_join(paige_trust.lock_github_production_review_read_v1(review,operation,actor,source)>clock_timestamp()
    AND NOT has_function_privilege('paige_cloud_account_runtime',
      'paige_trust.read_github_production_independent_review_v1(uuid,jsonb,jsonb)','EXECUTE'),
    'saved Work remains recoverable while the reviewer join stays owner-only');
END
$proof$;
