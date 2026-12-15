-- Candidate for the original Accounts owner. No runtime grant or mount.
-- The two private hooks are integration contracts and have no fallback.
BEGIN;

CREATE FUNCTION cloud_accounts.read_registered_database_status_decision_v1(
  session_ref uuid, actor uuid, org uuid, project text, app text, env text, database_id text
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $decision$
DECLARE
  unavailable CONSTANT jsonb := '{"state":"authority-unavailable"}';
  database_slug CONSTANT text := '^[a-z0-9][a-z0-9-]{0,63}$';
  target_slug CONSTANT text := '^[a-z0-9][a-z0-9-]{0,47}$';
  scope jsonb;
  request jsonb;
  authority jsonb;
  cutoff timestamptz;
  registration jsonb;
  selected jsonb;
  observation jsonb;
  port regprocedure;
BEGIN
  IF pg_is_in_recovery() OR current_setting('transaction_isolation') <> 'read committed' THEN
    RETURN unavailable;
  END IF;
  IF session_ref IS NULL OR actor IS NULL THEN
    RETURN '{"state":"session-denied"}';
  END IF;
  IF (org IS NOT NULL AND project ~ target_slug AND app ~ target_slug AND env ~ target_slug
      AND database_id ~ database_slug) IS DISTINCT FROM true THEN
    RETURN '{"state":"denied"}';
  END IF;

  scope := jsonb_build_object('organization', org, 'project', project, 'application', app, 'environment', env);
  request := jsonb_build_object('scope', scope, 'actor', actor,
    'operation', 'cloud.database.status.read.v1', 'databaseId', database_id);

  -- The original authority must keep the session and grant current through
  -- this transaction. A session reference is a lookup key, never proof.
  port := to_regprocedure('cloud_accounts.lock_registered_database_status_authority_v1(uuid,uuid,jsonb)');
  IF port IS NULL OR NOT has_function_privilege(port::oid, 'EXECUTE') THEN RETURN unavailable; END IF;
  authority := cloud_accounts.lock_registered_database_status_authority_v1(session_ref, actor, request);
  IF authority->>'state' IN ('session-denied', 'denied') THEN
    RETURN jsonb_build_object('state', authority->>'state');
  END IF;
  IF authority->>'state' IS DISTINCT FROM 'authorized' OR authority->'request' IS DISTINCT FROM request
     OR pg_input_is_valid(authority->>'cutoffAt', 'timestamptz') IS DISTINCT FROM true THEN
    RETURN unavailable;
  END IF;
  cutoff := (authority->>'cutoffAt')::timestamptz;
  IF NOT isfinite(cutoff) OR cutoff <= clock_timestamp() THEN RETURN unavailable; END IF;

  port := to_regprocedure('cloud_accounts.read_customer_database_registration_v1(uuid,text,text,text,text)');
  IF port IS NULL OR NOT has_function_privilege(port::oid, 'EXECUTE') THEN RETURN unavailable; END IF;
  registration := cloud_accounts.read_customer_database_registration_v1(org, project, app, env, database_id);

  IF registration IS NOT NULL THEN
    IF registration->'scope' IS DISTINCT FROM scope OR registration->>'databaseId' IS DISTINCT FROM database_id
       OR cutoff <= clock_timestamp() THEN RETURN unavailable; END IF;

    -- Backend owns the authenticated observation and its immutable provenance.
    -- Only its explicit, authorized absence can produce a null observation.
    port := to_regprocedure('cloud_accounts.read_registered_database_status_observation_v1(jsonb)');
    IF port IS NULL OR NOT has_function_privilege(port::oid, 'EXECUTE') THEN RETURN unavailable; END IF;
    selected := cloud_accounts.read_registered_database_status_observation_v1(registration);
    IF selected->>'state' = 'observed' THEN
      observation := selected->'observation';
      IF jsonb_typeof(observation) IS DISTINCT FROM 'object'
         OR (observation @> registration) IS DISTINCT FROM true THEN RETURN unavailable; END IF;
    ELSIF selected IS DISTINCT FROM '{"state":"absent"}'::jsonb THEN
      RETURN unavailable;
    END IF;
  END IF;

  IF cutoff <= clock_timestamp() THEN RETURN unavailable; END IF;
  RETURN request || jsonb_build_object('state', 'authorized',
    'cutoffAt', to_char(cutoff AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'registration', registration, 'observation', observation);
EXCEPTION WHEN OTHERS THEN
  RETURN unavailable;
END;
$decision$;

REVOKE ALL ON FUNCTION cloud_accounts.read_registered_database_status_decision_v1(uuid,uuid,uuid,text,text,text,text)
  FROM PUBLIC, paige_cloud_account_runtime;

COMMIT;
