BEGIN;

-- Source preparation runs behind the internal worker with one routine grant.
-- The managed database login inherits only this group under its own credential.
CREATE ROLE paige_cloud_source_preparation_reader NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA cloud_accounts TO paige_cloud_source_preparation_reader;
GRANT EXECUTE ON FUNCTION cloud_accounts.read_source_admission_binding_v1(uuid, uuid, text, text, text)
  TO paige_cloud_source_preparation_reader;
REVOKE EXECUTE ON FUNCTION cloud_accounts.read_source_admission_binding_v1(uuid, uuid, text, text, text)
  FROM paige_cloud_account_runtime;

COMMIT;
