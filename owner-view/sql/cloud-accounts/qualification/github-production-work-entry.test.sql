-- Run after the original Work fixture installs its first synthetic review,
-- before the original tests register that review. No live credentials or grants.
SAVEPOINT production_review_join;
SET LOCAL ROLE cloud_fixture_owner;
CREATE FUNCTION cloud_accounts.lock_github_production_review_admission_v1(uuid,uuid,uuid,uuid,jsonb,text,text)
RETURNS timestamptz LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $lock$
  SELECT r.approved_until FROM cloud_accounts.fixture_review r
  WHERE (r.viewer,r.review,r.operation,r.native_actor,r.claim)=($1,$2,$3,$4,$5)
    AND $6=repeat('e',64) AND $7=repeat('f',64) AND r.admitted AND r.approved_until>clock_timestamp()
  FOR SHARE
$lock$;
REVOKE ALL ON FUNCTION cloud_accounts.lock_github_production_review_admission_v1(uuid,uuid,uuid,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cloud_accounts.lock_github_production_review_admission_v1(uuid,uuid,uuid,uuid,jsonb,text,text)
  TO paige_native_work_owner;
RESET ROLE;

DO $test$
DECLARE
  r cloud_accounts.fixture_review;
  receipt jsonb;
  replay jsonb;
BEGIN
  SELECT * INTO STRICT r FROM cloud_accounts.fixture_review;
  SET LOCAL ROLE paige_native_work_owner;
  PERFORM pg_temp.proof(private.register_github_production_reviewed_work_v1(r.viewer,r.review,r.operation,r.claim,
    repeat('d',64),repeat('f',64),r.approved_until) IS NULL AND NOT EXISTS (SELECT FROM public.paige_durable_work),
    'review digest substitution writes no original Work');
  PERFORM pg_temp.proof(private.register_github_production_reviewed_work_v1(r.viewer,r.review,r.operation,r.claim,
    repeat('e',64),repeat('d',64),r.approved_until) IS NULL AND NOT EXISTS (SELECT FROM public.paige_durable_work),
    'CI digest substitution writes no original Work');
  PERFORM pg_temp.proof(private.register_github_production_reviewed_work_v1(gen_random_uuid(),r.review,r.operation,r.claim,
    repeat('e',64),repeat('f',64),r.approved_until) IS NULL AND NOT EXISTS (SELECT FROM public.paige_durable_work),
    'foreign customer writes no original Work');
  PERFORM pg_temp.proof(private.register_github_production_reviewed_work_v1(r.viewer,r.review,r.operation,r.claim,
    repeat('e',64),repeat('f',64),clock_timestamp()-interval '1 second') IS NULL
    AND NOT EXISTS (SELECT FROM public.paige_durable_work), 'expired provider evidence writes no original Work');

  receipt := private.register_github_production_reviewed_work_v1(r.viewer,r.review,r.operation,r.claim,
    repeat('e',64),repeat('f',64),r.approved_until);
  replay := private.register_github_production_reviewed_work_v1(r.viewer,r.review,r.operation,r.claim,
    repeat('e',64),repeat('f',64),r.approved_until);
  PERFORM pg_temp.proof(receipt->>'status'='accepted' AND replay->>'status'='duplicate'
    AND receipt->'receipt'=replay->'receipt' AND (SELECT count(*)=1 FROM public.paige_durable_work),
    'exact verified input creates original v1/a1 once and replay returns the same receipt');
  RESET ROLE;
END
$test$;

GRANT EXECUTE ON FUNCTION cloud_accounts.lock_github_production_review_admission_v1(uuid,uuid,uuid,uuid,jsonb,text,text)
  TO paige_cloud_account_runtime;
DO $test$
DECLARE r cloud_accounts.fixture_review;
BEGIN
  SELECT * INTO STRICT r FROM cloud_accounts.fixture_review;
  SET LOCAL ROLE paige_native_work_owner;
  PERFORM pg_temp.proof(private.register_github_production_reviewed_work_v1(r.viewer,r.review,r.operation,r.claim,
    repeat('e',64),repeat('f',64),r.approved_until) IS NULL,
    'production admission refuses a widened Accounts callback');
  RESET ROLE;
END
$test$;
ROLLBACK TO SAVEPOINT production_review_join;
RELEASE SAVEPOINT production_review_join;
