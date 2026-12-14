-- Install on the primary as the original Accounts owner. An already reserved
-- production website budget can be projected here once for its exact scope.
DO $owner$
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR NOT EXISTS (SELECT FROM pg_namespace n JOIN pg_roles r ON r.oid=n.nspowner
      WHERE n.nspname='cloud_accounts' AND r.oid=current_user::regrole AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls))
  THEN RAISE EXCEPTION 'Original confined Accounts owner required'; END IF;
END
$owner$;

CREATE TABLE cloud_accounts.github_production_website_allowances (
  organization_id uuid NOT NULL,
  project_id text NOT NULL,
  application_id text NOT NULL,
  environment_id text NOT NULL DEFAULT 'production' CHECK (environment_id='production'),
  reservation_id uuid NOT NULL UNIQUE,
  ledger_evidence_sha256 text NOT NULL CHECK (ledger_evidence_sha256 ~ '^[a-f0-9]{64}$'),
  gross_limit_microusd bigint NOT NULL CHECK (gross_limit_microusd>0),
  publish_limit_microusd bigint NOT NULL CHECK (publish_limit_microusd>0 AND publish_limit_microusd<=gross_limit_microusd),
  rollback_limit_microusd bigint NOT NULL CHECK (rollback_limit_microusd>0 AND rollback_limit_microusd<=gross_limit_microusd),
  funded_until timestamptz NOT NULL CHECK (isfinite(funded_until)),
  closed_at timestamptz CHECK (isfinite(closed_at)),
  PRIMARY KEY(organization_id,project_id,application_id,environment_id),
  FOREIGN KEY(organization_id,project_id,application_id,environment_id)
    REFERENCES cloud_accounts.registry_targets(organization_id,project_id,application_id,environment_id)
);

CREATE TABLE cloud_accounts.github_production_website_operation_reservations (
  reservation_id uuid NOT NULL REFERENCES cloud_accounts.github_production_website_allowances(reservation_id),
  operation_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('publish','rollback')),
  gross_limit_microusd bigint NOT NULL CHECK (gross_limit_microusd>0),
  PRIMARY KEY(reservation_id,operation_id)
);

-- The effect transaction calls this after verifying the actual Work and
-- independent production authorization. Serialize across the approved window.
CREATE FUNCTION cloud_accounts.reserve_github_production_website_effect_v1(
  _tenant uuid,_project text,_app text,_operation uuid,_action text
) RETURNS timestamptz LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp
AS $reserve$
DECLARE
  allowance cloud_accounts.github_production_website_allowances%ROWTYPE;
  prior cloud_accounts.github_production_website_operation_reservations%ROWTYPE;
  maximum bigint;
  reserved numeric;
BEGIN
  IF current_user<>'paige_cloud_accounts_owner' OR pg_is_in_recovery() OR _operation IS NULL
    OR current_setting('transaction_isolation')<>'read committed'
    OR (_action IN ('publish','rollback')) IS DISTINCT FROM true THEN RETURN NULL; END IF;
  SELECT * INTO allowance FROM cloud_accounts.github_production_website_allowances
    WHERE (organization_id,project_id,application_id,environment_id)=(_tenant,_project,_app,'production') FOR UPDATE;
  IF NOT FOUND OR allowance.closed_at IS NOT NULL OR allowance.funded_until<=clock_timestamp() THEN RETURN NULL; END IF;
  maximum := CASE _action WHEN 'publish' THEN allowance.publish_limit_microusd ELSE allowance.rollback_limit_microusd END;
  SELECT * INTO prior FROM cloud_accounts.github_production_website_operation_reservations
    WHERE (reservation_id,operation_id)=(allowance.reservation_id,_operation);
  IF FOUND THEN
    RETURN CASE WHEN (prior.action,prior.gross_limit_microusd)=(_action,maximum) THEN allowance.funded_until END;
  END IF;
  SELECT coalesce(sum(gross_limit_microusd),0) INTO reserved FROM cloud_accounts.github_production_website_operation_reservations
    WHERE reservation_id=allowance.reservation_id;
  IF reserved+maximum>allowance.gross_limit_microusd THEN RETURN NULL; END IF;
  INSERT INTO cloud_accounts.github_production_website_operation_reservations VALUES
    (allowance.reservation_id,_operation,_action,maximum);
  IF allowance.funded_until<=clock_timestamp() THEN RAISE EXCEPTION 'Production website allowance expired' USING ERRCODE='42501'; END IF;
  RETURN allowance.funded_until;
END
$reserve$;

-- Read and lock only. A browser retry does not reserve or incur a charge.
-- The separate sender must take its operation amount under this same allowance.
CREATE FUNCTION cloud_accounts.lock_github_production_website_rollback_v1(
  _actor uuid,_tenant uuid,_project text,_app text,_operation uuid,_expected uuid,_destination uuid
) RETURNS timestamptz LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $authority$
DECLARE
  cutoff timestamptz;
BEGIN
  IF pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed'
    OR num_nonnulls(_actor,_tenant,_project,_app,_operation,_expected,_destination)<>7 OR _expected=_destination
    THEN RETURN NULL; END IF;
  SELECT a.funded_until INTO cutoff FROM cloud_accounts.memberships m
  JOIN cloud_accounts.registry_grants g ON (g.organization_id,g.account_id)=(m.organization_id,m.account_id)
  JOIN cloud_accounts.registry_targets t ON (t.organization_id,t.project_id)=(g.organization_id,g.project_id)
  JOIN cloud_accounts.github_production_website_allowances a
    ON (a.organization_id,a.project_id,a.application_id,a.environment_id)=
      (t.organization_id,t.project_id,t.application_id,t.environment_id)
  JOIN cloud_accounts.managed_dns_bindings d ON (d.organization_id,d.project_id,d.application_id,d.environment_id)=
      (t.organization_id,t.project_id,t.application_id,t.environment_id)
  WHERE (m.organization_id,m.account_id,g.project_id,t.application_id,t.environment_id)=(_tenant,_actor,_project,_app,'production')
    AND g.role='owner' AND m.revoked_at IS NULL AND a.closed_at IS NULL AND a.funded_until>clock_timestamp()
    AND d.revoked_at IS NULL AND d.verified_at<=clock_timestamp() AND d.edge_distribution_id IS NOT NULL
    AND d.certificate_id IS NOT NULL FOR SHARE OF m,g,t,d FOR UPDATE OF a;
  RETURN cutoff;
END
$authority$;

REVOKE ALL ON cloud_accounts.github_production_website_allowances,cloud_accounts.github_production_website_operation_reservations
  FROM PUBLIC,anon,authenticated,service_role,paige_cloud_account_runtime;
REVOKE ALL ON FUNCTION cloud_accounts.lock_github_production_website_rollback_v1(uuid,uuid,text,text,uuid,uuid,uuid),
  cloud_accounts.reserve_github_production_website_effect_v1(uuid,text,text,uuid,text)
  FROM PUBLIC,anon,authenticated,service_role,paige_cloud_account_runtime;
DO $acl$
BEGIN
  IF (SELECT count(*) FROM pg_class c WHERE c.oid IN ('cloud_accounts.github_production_website_allowances'::regclass,
      'cloud_accounts.github_production_website_operation_reservations'::regclass)
      AND c.relowner=current_user::regrole AND coalesce(c.relacl,acldefault('r',c.relowner))=acldefault('r',c.relowner))<>2
    OR (SELECT count(*) FROM pg_proc p WHERE p.oid IN (
      'cloud_accounts.lock_github_production_website_rollback_v1(uuid,uuid,text,text,uuid,uuid,uuid)'::regprocedure,
      'cloud_accounts.reserve_github_production_website_effect_v1(uuid,text,text,uuid,text)'::regprocedure)
      AND p.proowner=current_user::regrole AND p.proacl=ARRAY[makeaclitem(p.proowner,p.proowner,'EXECUTE',false)])<>2
  THEN RAISE EXCEPTION 'Production website allowance requires owner-only ACLs'; END IF;
END
$acl$;
