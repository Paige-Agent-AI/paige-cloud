-- A native copy of the single authoritative Cloud ledger reservation. This
-- does not allocate headroom or charge the customer. Only the existing budget
-- owner can attest one already-authorized, reconciled production reservation.
DO $owner$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR NOT EXISTS (SELECT FROM pg_namespace n JOIN pg_roles r ON r.oid=n.nspowner
      WHERE n.nspname='cloud_accounts' AND r.oid=current_user::regrole AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls))
  THEN RAISE EXCEPTION 'Original confined Accounts owner required'; END IF;
END
$owner$;

CREATE TABLE cloud_accounts.github_production_work_funding (
  reservation_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES cloud_accounts.organizations(id),
  operation_id uuid NOT NULL,
  ledger_evidence_sha256 text NOT NULL CHECK (ledger_evidence_sha256 ~ '^[a-f0-9]{64}$'),
  gross_limit_microusd bigint NOT NULL CHECK (gross_limit_microusd>=0),
  funded_until timestamptz NOT NULL CHECK (isfinite(funded_until)),
  closed_at timestamptz CHECK (isfinite(closed_at)),
  UNIQUE(organization_id,operation_id)
);

CREATE FUNCTION cloud_accounts.record_github_production_work_funding_v1(
  _tenant uuid,_operation uuid,_reservation uuid,_ledger_digest text,_gross_limit bigint,_deadline timestamptz
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $record$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_tenant,_operation,_reservation,_ledger_digest,_gross_limit,_deadline)<>6
    OR _ledger_digest !~ '^[a-f0-9]{64}$' OR _gross_limit<0
    OR (isfinite(_deadline) AND _deadline>clock_timestamp()) IS DISTINCT FROM true THEN RETURN false; END IF;
  INSERT INTO cloud_accounts.github_production_work_funding
    (reservation_id,organization_id,operation_id,ledger_evidence_sha256,gross_limit_microusd,funded_until)
  VALUES (_reservation,_tenant,_operation,_ledger_digest,_gross_limit,_deadline)
  ON CONFLICT DO NOTHING;
  IF FOUND AND _deadline<=clock_timestamp() THEN RAISE EXCEPTION 'Production funding expired' USING ERRCODE='42501'; END IF;
  PERFORM 1 FROM cloud_accounts.github_production_work_funding f WHERE
    (f.reservation_id,f.organization_id,f.operation_id,f.ledger_evidence_sha256,f.gross_limit_microusd,f.funded_until)
      =(_reservation,_tenant,_operation,_ledger_digest,_gross_limit,_deadline) AND f.closed_at IS NULL FOR SHARE;
  RETURN FOUND AND _deadline>clock_timestamp();
END
$record$;

CREATE FUNCTION cloud_accounts.lock_github_production_work_funding_v1(_tenant uuid,_operation uuid,_reservation uuid)
RETURNS timestamptz LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $funding$
DECLARE
  funding cloud_accounts.github_production_work_funding%ROWTYPE;
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation')<>'read committed' THEN RETURN NULL; END IF;
  SELECT * INTO funding FROM cloud_accounts.github_production_work_funding f
  WHERE (f.organization_id,f.operation_id,f.reservation_id)=(_tenant,_operation,_reservation) FOR SHARE;
  IF NOT FOUND OR funding.closed_at IS NOT NULL OR funding.funded_until<=clock_timestamp() THEN RETURN NULL; END IF;
  RETURN funding.funded_until;
END
$funding$;

CREATE FUNCTION cloud_accounts.close_github_production_work_funding_v1(
  _tenant uuid,_operation uuid,_reservation uuid,_ledger_digest text
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $close$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation')<>'read committed' THEN RETURN false; END IF;
  UPDATE cloud_accounts.github_production_work_funding
    SET closed_at=coalesce(closed_at,clock_timestamp()) WHERE (organization_id,operation_id,reservation_id,ledger_evidence_sha256)
      =(_tenant,_operation,_reservation,_ledger_digest);
  RETURN FOUND;
END
$close$;

REVOKE ALL ON cloud_accounts.github_production_work_funding FROM PUBLIC,anon,authenticated,service_role,paige_cloud_account_runtime;
REVOKE ALL ON FUNCTION cloud_accounts.record_github_production_work_funding_v1(uuid,uuid,uuid,text,bigint,timestamptz),
  cloud_accounts.lock_github_production_work_funding_v1(uuid,uuid,uuid),
  cloud_accounts.close_github_production_work_funding_v1(uuid,uuid,uuid,text)
  FROM PUBLIC,anon,authenticated,service_role,paige_cloud_account_runtime;

DO $acl$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_class c WHERE c.oid='cloud_accounts.github_production_work_funding'::regclass
    AND c.relowner=current_user::regrole AND coalesce(c.relacl,acldefault('r',c.relowner))=acldefault('r',c.relowner))
    OR (SELECT count(*) FROM pg_proc p WHERE p.oid IN (
      'cloud_accounts.record_github_production_work_funding_v1(uuid,uuid,uuid,text,bigint,timestamptz)'::regprocedure,
      'cloud_accounts.lock_github_production_work_funding_v1(uuid,uuid,uuid)'::regprocedure,
      'cloud_accounts.close_github_production_work_funding_v1(uuid,uuid,uuid,text)'::regprocedure)
      AND p.proowner=current_user::regrole AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])<>3
  THEN RAISE EXCEPTION 'Production funding table and functions require owner-only ACLs'; END IF;
END
$acl$;
