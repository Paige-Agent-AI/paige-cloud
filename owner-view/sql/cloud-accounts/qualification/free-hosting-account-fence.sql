-- The protected reservation owner resolves the existing commercial account
-- before calling this fence. Membership, the organization creator, and the
-- request actor are not a substitute for the billing-account relationship.
-- The owner reads and writes the account's site, period, and operation
-- reservation in this same primary transaction after acquiring the row lock.
BEGIN;

CREATE FUNCTION cloud_accounts.lock_free_hosting_billing_account_v1(billing_account uuid)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fence$
BEGIN
  IF current_user <> 'paige_cloud_accounts_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation') <> 'read committed' OR billing_account IS NULL
  THEN RETURN false; END IF;

  -- Concurrent transactions for different targets under one account all
  -- contend on the existing Accounts row. No lock state moves to the caller.
  PERFORM 1 FROM cloud_accounts.accounts a WHERE a.id = billing_account FOR NO KEY UPDATE;
  RETURN FOUND;
END;
$fence$;

REVOKE ALL ON FUNCTION cloud_accounts.lock_free_hosting_billing_account_v1(uuid)
  FROM PUBLIC, paige_cloud_account_runtime;
DO $acl$
BEGIN
  IF current_user <> 'paige_cloud_accounts_owner' OR pg_is_in_recovery() OR NOT EXISTS (
    SELECT FROM pg_proc f JOIN pg_roles r ON r.oid = f.proowner
    WHERE f.oid = 'cloud_accounts.lock_free_hosting_billing_account_v1(uuid)'::regprocedure
      AND r.rolname = current_user AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND f.proacl = ARRAY[makeaclitem(f.proowner,f.proowner,'EXECUTE',false)]
  ) THEN RAISE EXCEPTION 'Free hosting account fence requires original Accounts custody'; END IF;
END;
$acl$;
COMMIT;
