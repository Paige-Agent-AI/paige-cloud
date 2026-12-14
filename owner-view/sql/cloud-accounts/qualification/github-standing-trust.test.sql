-- Uses the current Accounts registry/installation fixture from the companion runner.
-- Roles and the two narrow grants exist only in the disposable joined database.
CREATE EXTENSION pgrowlocks;
CREATE FUNCTION pg_temp.github_scope(i int) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $scope$
  SELECT pg_temp.github_claim(i)-ARRAY['grantId','grantGeneration','commit']
$scope$;
CREATE FUNCTION pg_temp.github_actor(i int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $actor$
  SELECT ('10000000-0000-4000-8000-00000000003'||i)::uuid
$actor$;
CREATE FUNCTION pg_temp.github_grant(i int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $grant$
  SELECT (pg_temp.github_claim(i)->>'grantId')::uuid
$grant$;
CREATE FUNCTION pg_temp.github_deadline() RETURNS timestamptz LANGUAGE sql STABLE AS $deadline$
  SELECT current_setting('cloud.github_test_deadline')::timestamptz
$deadline$;
SELECT set_config('cloud.github_test_deadline',(clock_timestamp()+interval '5 minutes')::text,false);

SELECT pg_temp.assert_github_authority(
  NOT has_function_privilege('paige_cloud_account_runtime',
    'paige_trust.publish_cloud_github_deployment_decision_v1(uuid,uuid,bigint,jsonb,jsonb,text,timestamptz)','EXECUTE')
  AND NOT has_function_privilege('paige_cloud_account_runtime',
    'paige_trust.withdraw_cloud_github_deployment_decision_v1(uuid,uuid,uuid,uuid)','EXECUTE'),
  'ordinary Accounts cannot publish or withdraw standing Trust');
SET ROLE github_test_trust_owner;
DO $publication$
DECLARE
  first jsonb := cloud_accounts.lock_github_deployment_decision_snapshot_v1(pg_temp.github_scope(1),pg_temp.github_actor(1));
  second jsonb := cloud_accounts.lock_github_deployment_decision_snapshot_v1(pg_temp.github_scope(2),pg_temp.github_actor(2));
  pending uuid := '10000000-0000-4000-8000-000000000041';
  legacy uuid := '10000000-0000-4000-8000-000000000051';
BEGIN
  PERFORM pg_temp.assert_github_authority(NOT paige_trust.publish_cloud_github_deployment_decision_v1(
    pg_temp.github_grant(1),pg_temp.github_actor(1),1,pg_temp.github_scope(1),
    first||'{"accountsMembershipRevision":"10000000-0000-4000-8000-000000000099"}',repeat('a',64),pg_temp.github_deadline()),
    'stale approval snapshot cannot publish');
  PERFORM pg_temp.assert_github_authority(NOT paige_trust.publish_cloud_github_deployment_decision_v1(
    pg_temp.github_grant(1),pg_temp.github_actor(2),1,pg_temp.github_scope(2),
    first,repeat('a',64),pg_temp.github_deadline()),'foreign approval snapshot cannot publish');
  PERFORM pg_temp.assert_github_authority(NOT paige_trust.publish_cloud_github_deployment_decision_v1(
    pg_temp.github_grant(1),pg_temp.github_actor(1),1,pg_temp.github_scope(1),first,repeat('a',64),clock_timestamp()-interval '1 second'),
    'expired decision cannot publish');
  PERFORM pg_temp.assert_github_authority(paige_trust.publish_cloud_github_deployment_decision_v1(
    pg_temp.github_grant(1),pg_temp.github_actor(1),1,pg_temp.github_scope(1),first,repeat('a',64),pg_temp.github_deadline()),
    'standing decision publishes only against the current locked Accounts snapshot');
  PERFORM pg_temp.assert_github_authority(paige_trust.publish_cloud_github_deployment_decision_v1(
    pg_temp.github_grant(1),pg_temp.github_actor(1),1,pg_temp.github_scope(1),first,repeat('a',64),pg_temp.github_deadline()),
    'identical standing publication replays');
  PERFORM pg_temp.assert_github_authority(NOT paige_trust.publish_cloud_github_deployment_decision_v1(
    pg_temp.github_grant(1),pg_temp.github_actor(1),1,pg_temp.github_scope(1),first,repeat('b',64),pg_temp.github_deadline()),
    'changed evidence cannot reuse a grant identity');
  PERFORM pg_temp.assert_github_authority(NOT paige_trust.publish_cloud_github_deployment_decision_v1(
    pending,pg_temp.github_actor(1),2,pg_temp.github_scope(1),first,repeat('a',64),pg_temp.github_deadline()),
    'one binding cannot carry two unwithdrawn grants');
  PERFORM pg_temp.assert_github_authority(paige_trust.publish_cloud_github_deployment_decision_v1(
    pg_temp.github_grant(2),pg_temp.github_actor(2),1,pg_temp.github_scope(2),second,repeat('a',64),pg_temp.github_deadline()),
    'same GitHub IDs can publish independently in an exact second scope');
  PERFORM pg_temp.assert_github_authority(NOT paige_trust.withdraw_cloud_source_dispatch_decision_v1(
    pg_temp.github_grant(1),(pg_temp.github_scope(1)->>'organization')::uuid,pg_temp.github_actor(1),pg_temp.github_actor(1),pg_temp.github_grant(1)),
    'original one-shot withdrawal cannot modify a standing grant');
  PERFORM pg_temp.assert_github_authority(paige_trust.withdraw_cloud_source_dispatch_decision_v1(
    legacy,(pg_temp.github_scope(1)->>'organization')::uuid,pg_temp.github_actor(1),pg_temp.github_actor(1),legacy),
    'original one-shot withdrawal can still fence its own unpublished operation');
  PERFORM pg_temp.assert_github_authority(NOT paige_trust.withdraw_cloud_github_deployment_decision_v1(
    legacy,(pg_temp.github_scope(1)->>'organization')::uuid,pg_temp.github_actor(1),(pg_temp.github_scope(1)->>'bindingId')::uuid),
    'standing withdrawal cannot modify an original one-shot decision');
  PERFORM pg_temp.assert_github_authority(NOT paige_trust.withdraw_cloud_github_deployment_decision_v1(
    pg_temp.github_grant(1),(pg_temp.github_scope(1)->>'organization')::uuid,pg_temp.github_actor(2),(pg_temp.github_scope(1)->>'bindingId')::uuid),
    'different actor cannot withdraw the standing grant');
  PERFORM pg_temp.assert_github_authority(paige_trust.withdraw_cloud_github_deployment_decision_v1(
    pending,(pg_temp.github_scope(1)->>'organization')::uuid,pg_temp.github_actor(1),(pg_temp.github_scope(1)->>'bindingId')::uuid),
    'withdrawal records a tombstone before a matching grant is published');
END
$publication$;
RESET ROLE;

INSERT INTO public.tenants(id,slug,name,status)
SELECT id,'cloud-work-'||id::text,name,'active' FROM cloud_accounts.organizations;
INSERT INTO auth.users(id) SELECT id FROM cloud_accounts.accounts;
INSERT INTO public.tenant_members(tenant_id,user_id,role,status,is_owner)
SELECT organization_id,account_id,'member','active',false FROM cloud_accounts.memberships;
COMMIT;

BEGIN;
SET LOCAL log_min_messages=notice;
SELECT pg_temp.assert_github_authority(NOT EXISTS (
  SELECT FROM public.pgrowlocks('paige_trust.cloud_source_dispatch_decisions')),
  'committing publication releases the earlier Trust row locks');
SET ROLE paige_native_work_owner;
DO $registration$
DECLARE
  a constant uuid := 'f4cc691c-ad83-58b7-bb1e-20cc6a78363b';
  b constant uuid := 'b6d9cefd-8212-52dc-a3c0-f7a50d110aa7';
  receipt_a jsonb;
  receipt_b jsonb;
BEGIN
  receipt_a := private.register_github_standing_work_v1(a,pg_temp.github_claim(1));
  receipt_b := private.register_github_standing_work_v1(b,pg_temp.github_claim(2));
  PERFORM pg_temp.assert_github_authority(receipt_a->>'workId' <> receipt_b->>'workId'
    AND receipt_a->>'attempt'='1' AND receipt_b->>'attempt'='1', 'original Work admits through the persisted Trust rows');
  PERFORM pg_temp.assert_github_authority(private.register_github_standing_work_v1(a,pg_temp.github_claim(1))=receipt_a,
    'exact Work replay holds the original registration identity');
  PERFORM pg_temp.assert_github_authority(private.register_github_standing_work_v1(a,
    pg_temp.github_claim(1)||'{"grantGeneration":"2"}') IS NULL,'different grant generation cannot register');
  PERFORM set_config('cloud.github_first_work',receipt_a->>'workId',false);
END
$registration$;
RESET ROLE;
SELECT pg_temp.assert_github_authority(EXISTS (
  SELECT FROM public.pgrowlocks('paige_trust.cloud_source_dispatch_decisions') held
  JOIN paige_trust.cloud_source_dispatch_decisions d ON d.ctid=held.locked_row
  WHERE d.id=pg_temp.github_grant(1) AND 'For Share'=ANY(held.modes)),
  'genuine Trust decision row stays locked through the Work transaction');
COMMIT;

BEGIN;
SET LOCAL log_min_messages=notice;
SET ROLE github_test_trust_owner;
SELECT pg_temp.assert_github_authority(paige_trust.withdraw_cloud_github_deployment_decision_v1(
  pg_temp.github_grant(1),(pg_temp.github_scope(1)->>'organization')::uuid,pg_temp.github_actor(1),
  (pg_temp.github_scope(1)->>'bindingId')::uuid),'original standing row withdraws');
SELECT pg_temp.assert_github_authority(NOT paige_trust.publish_cloud_github_deployment_decision_v1(
  '10000000-0000-4000-8000-000000000041',pg_temp.github_actor(1),2,pg_temp.github_scope(1),
  cloud_accounts.lock_github_deployment_decision_snapshot_v1(pg_temp.github_scope(1),pg_temp.github_actor(1)),repeat('a',64),pg_temp.github_deadline()),
  'delayed publication cannot resurrect a tombstoned grant after the older grant withdraws');
SELECT pg_temp.assert_github_authority(NOT paige_trust.publish_cloud_github_deployment_decision_v1(
  pg_temp.github_grant(1),pg_temp.github_actor(1),1,pg_temp.github_scope(1),
  cloud_accounts.lock_github_deployment_decision_snapshot_v1(pg_temp.github_scope(1),pg_temp.github_actor(1)),repeat('a',64),pg_temp.github_deadline()),
  'previously published and withdrawn grant cannot revive');
RESET ROLE;
COMMIT;

BEGIN;
SET LOCAL log_min_messages=notice;
SET ROLE paige_native_work_owner;
SELECT pg_temp.assert_github_authority(private.register_github_standing_work_v1(
  'f4cc691c-ad83-58b7-bb1e-20cc6a78363b',pg_temp.github_claim(1)) IS NULL,
  'committed standing withdrawal denies replay from the original Work registrar');
SELECT pg_temp.assert_github_authority(private.register_github_standing_work_v1(
  'b6d9cefd-8212-52dc-a3c0-f7a50d110aa7',pg_temp.github_claim(2))->>'workId' IS NOT NULL,
  'independent scope remains eligible after first withdrawal');
RESET ROLE;
SELECT pg_temp.assert_github_authority((SELECT count(*) FROM public.paige_durable_work)=2
  AND (SELECT count(*) FROM public.paige_workspace_events)=0, 'publication and receipt checks create no dispatch or Rail effects');
ROLLBACK;

BEGIN;
SET LOCAL log_min_messages=notice;
SET ROLE github_test_trust_owner;
SELECT pg_temp.assert_github_authority(paige_trust.publish_cloud_github_deployment_decision_v1(
  '10000000-0000-4000-8000-000000000042',pg_temp.github_actor(1),2,pg_temp.github_scope(1),
  cloud_accounts.lock_github_deployment_decision_snapshot_v1(pg_temp.github_scope(1),pg_temp.github_actor(1)),
  repeat('b',64),pg_temp.github_deadline()),'fresh separately approved grant can replace a withdrawn grant on the same binding');
RESET ROLE;
SET ROLE paige_native_work_owner;
SELECT pg_temp.assert_github_authority(private.register_github_standing_work_v1(
  'f4cc691c-ad83-58b7-bb1e-20cc6a78363b',pg_temp.github_claim(1)||
  '{"grantId":"10000000-0000-4000-8000-000000000042","grantGeneration":"2"}')->>'workId'
  =current_setting('cloud.github_first_work'),'renewed standing authorization reopens the same original Work');
RESET ROLE;
ROLLBACK;

-- Eligible exact retirement and renewed publication may be recovered separately
-- when the caller loses the result of either protected operation.
BEGIN;
SET LOCAL log_min_messages=notice;
SET ROLE github_test_trust_owner;
SELECT pg_temp.assert_github_authority(paige_trust.publish_cloud_github_deployment_decision_v1(
  '10000000-0000-4000-8000-000000000043',pg_temp.github_actor(1),2,pg_temp.github_scope(1),
  cloud_accounts.lock_github_deployment_decision_snapshot_v1(pg_temp.github_scope(1),pg_temp.github_actor(1)),
  repeat('c',64),clock_timestamp()+interval '1 second'),'fresh short decision occupies the standing binding slot');
RESET ROLE;
COMMIT;
SELECT pg_sleep(1.1);

BEGIN;
SET LOCAL log_min_messages=notice;
SET ROLE paige_native_work_owner;
SELECT pg_temp.assert_github_authority(private.register_github_standing_work_v1(
  'f4cc691c-ad83-58b7-bb1e-20cc6a78363b',pg_temp.github_claim(1)||
  '{"grantId":"10000000-0000-4000-8000-000000000043","grantGeneration":"2"}') IS NULL,
  'naturally expired standing approval cannot reopen Work');
RESET ROLE;
SET ROLE github_test_trust_owner;
SELECT pg_temp.assert_github_authority(NOT paige_trust.publish_cloud_github_deployment_decision_v1(
  '10000000-0000-4000-8000-000000000044',pg_temp.github_actor(1),3,pg_temp.github_scope(1),
  cloud_accounts.lock_github_deployment_decision_snapshot_v1(pg_temp.github_scope(1),pg_temp.github_actor(1)),
  repeat('d',64),pg_temp.github_deadline()),'expired predecessor retains slot until exact retirement');
SELECT pg_temp.assert_github_authority(paige_trust.withdraw_cloud_github_deployment_decision_v1(
  '10000000-0000-4000-8000-000000000043',(pg_temp.github_scope(1)->>'organization')::uuid,pg_temp.github_actor(1),
  (pg_temp.github_scope(1)->>'bindingId')::uuid),'eligible publisher retires the exact expired predecessor');
RESET ROLE;
COMMIT;

BEGIN;
SET LOCAL log_min_messages=notice;
SET ROLE github_test_trust_owner;
SELECT pg_temp.assert_github_authority(paige_trust.withdraw_cloud_github_deployment_decision_v1(
  '10000000-0000-4000-8000-000000000043',(pg_temp.github_scope(1)->>'organization')::uuid,pg_temp.github_actor(1),
  (pg_temp.github_scope(1)->>'bindingId')::uuid),'a lost retirement response recovers the same retired predecessor');
SELECT pg_temp.assert_github_authority(paige_trust.publish_cloud_github_deployment_decision_v1(
  '10000000-0000-4000-8000-000000000044',pg_temp.github_actor(1),3,pg_temp.github_scope(1),
  cloud_accounts.lock_github_deployment_decision_snapshot_v1(pg_temp.github_scope(1),pg_temp.github_actor(1)),
  repeat('d',64),pg_temp.github_deadline()),'fresh approval publishes after committed retirement');
RESET ROLE;
COMMIT;

BEGIN;
SET LOCAL log_min_messages=notice;
SET ROLE github_test_trust_owner;
SELECT pg_temp.assert_github_authority(paige_trust.publish_cloud_github_deployment_decision_v1(
  '10000000-0000-4000-8000-000000000044',pg_temp.github_actor(1),3,pg_temp.github_scope(1),
  cloud_accounts.lock_github_deployment_decision_snapshot_v1(pg_temp.github_scope(1),pg_temp.github_actor(1)),
  repeat('d',64),pg_temp.github_deadline()),'a lost renewed-publication response can replay the exact decision');
RESET ROLE;
SET ROLE paige_native_work_owner;
SELECT pg_temp.assert_github_authority(private.register_github_standing_work_v1(
  'f4cc691c-ad83-58b7-bb1e-20cc6a78363b',pg_temp.github_claim(1)||
  '{"grantId":"10000000-0000-4000-8000-000000000044","grantGeneration":"3"}')->>'workId'
  =current_setting('cloud.github_first_work'),'recovered renewal still reopens the original Work');
RESET ROLE;
ROLLBACK;
