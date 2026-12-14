-- The Trust publisher takes the same Accounts-to-Trust locks as Connect.
-- Install under the confined Trust owner. The original publication routines
-- remain owner-only, and this migration grants no callable service access.
BEGIN;

DO $owner$
BEGIN
  IF current_user<>'paige_cloud_trust_owner'
    OR NOT EXISTS (SELECT FROM pg_namespace n JOIN pg_roles r ON r.oid=n.nspowner
      WHERE n.nspname='paige_trust' AND r.rolname='paige_cloud_trust_owner'
        AND NOT(r.rolcanlogin OR r.rolsuper OR r.rolbypassrls OR r.rolcreaterole
          OR r.rolcreatedb OR r.rolreplication))
  THEN RAISE EXCEPTION 'Exact confined Trust owner required'; END IF;
END
$owner$;

CREATE FUNCTION paige_trust.publish_current_cloud_github_connect_decision_v1(
  decision uuid, evidence text, claim jsonb, deadline timestamptz
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $publish_current$
DECLARE
  snapshot jsonb;
  scope jsonb;
  authority_keys constant text[] := ARRAY['repositoryId','repository','installationId','consentReceiptId',
    'expectedBindingId','accountsMembershipRevision','accountsProjectGrantRevision'];
  key text;
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' OR pg_is_in_recovery()
    OR decision IS NULL OR (evidence ~ '^[a-f0-9]{64}$') IS DISTINCT FROM true
    OR (isfinite(deadline) AND deadline>clock_timestamp()) IS DISTINCT FROM true
    OR deadline>clock_timestamp()+interval '2 minutes'
    OR paige_trust.valid_cloud_github_connect_scope_v1(claim) IS DISTINCT FROM true THEN RETURN false; END IF;
  snapshot:=cloud_accounts.read_github_connect_review_snapshot_v1(
    (claim->>'actor')::uuid,(claim->>'organization')::uuid,claim->>'project',
    claim->>'application',claim->>'environment',claim->>'repositoryId');
  scope:=snapshot->'scope';
  IF snapshot IS NULL OR snapshot->'actor' IS DISTINCT FROM claim->'actor'
    OR scope->'organization' IS DISTINCT FROM claim->'organization'
    OR scope->'project' IS DISTINCT FROM claim->'project'
    OR scope->'application' IS DISTINCT FROM claim->'application'
    OR scope->'environment' IS DISTINCT FROM claim->'environment'
    OR (jsonb_typeof(snapshot->'consentExpiresAt')='number'
      AND extract(epoch FROM deadline)*1000 <= (snapshot->>'consentExpiresAt')::numeric) IS DISTINCT FROM true
    OR deadline<=clock_timestamp() THEN RETURN false; END IF;
  FOREACH key IN ARRAY authority_keys LOOP
    IF snapshot->key IS DISTINCT FROM claim->key THEN RETURN false; END IF;
  END LOOP;
  RETURN paige_trust.publish_cloud_github_connect_decision_v1(decision,evidence,claim,deadline);
END
$publish_current$;

REVOKE ALL ON FUNCTION paige_trust.publish_current_cloud_github_connect_decision_v1(uuid,text,jsonb,timestamptz)
FROM PUBLIC,paige_cloud_account_runtime;

DO $closed$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_proc p
    WHERE p.oid='paige_trust.publish_current_cloud_github_connect_decision_v1(uuid,text,jsonb,timestamptz)'::regprocedure
       AND p.proowner='paige_cloud_trust_owner'::regrole AND p.prosecdef
       AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])
  THEN RAISE EXCEPTION 'Current Trust approval publisher must begin owner only'; END IF;
END
$closed$;

COMMIT;
