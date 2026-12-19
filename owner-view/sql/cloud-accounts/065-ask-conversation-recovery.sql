BEGIN;

-- Shared Ask Conversation streaming recovery contract (Ask badc382 / 2611eec).
--
-- Forward-only revision on top of 061-064; never rewrites an installed
-- checksum. Adds the three recovery functions (generation_state_v1,
-- begin_attempt_v1, renew_lease_v1) and tightens claim/append/read so that the
-- Ask authoritative verifyConversationAdapter passes verbatim:
--   * durable attempt epoch + attemptStarted fencing (one beginAttempt per
--     epoch; a started attempt can never be taken over, only marked uncertain);
--   * live lease suppresses duplicate work; pre-attempt expiry is the ONLY safe
--     automatic takeover;
--   * ONE atomic terminal per turn across every writer (worker publish AND
--     reconnect/read reconciliation) and a definitive terminal CLOSES the stream
--     so later ask-delta appends are refused;
--   * read-path recovery completes a saved turn whose terminal was lost, without
--     re-inference and without duplicating the terminal;
--   * generation state exposes {state,hasProgress,attemptStarted,terminal,rowId,
--     leaseExpires}.
-- Production time stays authoritative: the clock is database time unless the
-- caller explicitly passes p_now (deterministic staging tests only).
-- Every table stays owner-only; every function stays SECURITY DEFINER with
-- execute granted only to paige_cloud_account_runtime.

ALTER TABLE cloud_ask.operations ADD COLUMN IF NOT EXISTS gen_attempt bigint NOT NULL DEFAULT 0;
ALTER TABLE cloud_ask.operations ADD COLUMN IF NOT EXISTS gen_started boolean NOT NULL DEFAULT false;
ALTER TABLE cloud_ask.operations ADD COLUMN IF NOT EXISTS gen_terminal text;
ALTER TABLE cloud_ask.operations ADD COLUMN IF NOT EXISTS gen_lease_ms bigint;
CREATE UNIQUE INDEX IF NOT EXISTS operations_turn_id_key
  ON cloud_ask.operations (turn_id) WHERE turn_id IS NOT NULL;

-- Exactly-once generation claim with attempt fencing and lease suppression.
CREATE OR REPLACE FUNCTION cloud_ask.claim_generation_v1(p_turn uuid, p_actor uuid,
  p_now bigint DEFAULT NULL, p_lease_ms integer DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $gen065$
DECLARE
  v_key uuid;
  v_actor uuid;
  v_state text;
  v_gen_state text;
  v_started boolean;
  v_terminal text;
  v_lease bigint;
  v_attempt bigint;
  v_now bigint := COALESCE(p_now, (extract(epoch FROM clock_timestamp()) * 1000)::bigint);
  v_lease_ms bigint := COALESCE(p_lease_ms, 30000);
BEGIN
  IF p_turn IS NULL OR p_actor IS NULL THEN
    RETURN 'unavailable';
  END IF;
  SELECT idempotency_key, actor, state, gen_state, gen_started, gen_terminal, gen_lease_ms, gen_attempt
    INTO v_key, v_actor, v_state, v_gen_state, v_started, v_terminal, v_lease, v_attempt
    FROM cloud_ask.operations WHERE turn_id = p_turn FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'unavailable';
  END IF;
  IF v_actor IS DISTINCT FROM p_actor THEN
    RETURN 'conflict';
  END IF;
  IF v_state = 'saved' OR v_terminal IS NOT NULL THEN
    RETURN 'already';
  END IF;
  IF v_state <> 'accepted' AND v_gen_state IS NULL THEN
    RETURN 'unavailable';
  END IF;
  IF v_gen_state IS DISTINCT FROM 'generating' THEN
    UPDATE cloud_ask.operations
      SET gen_state = 'generating', gen_attempt = 1, gen_started = false, gen_progress = false,
          gen_terminal = NULL, gen_lease_ms = v_now + v_lease_ms, updated_at = clock_timestamp()
      WHERE idempotency_key = v_key;
    RETURN 'fresh';
  END IF;
  IF v_lease IS NOT NULL AND v_lease > v_now THEN
    RETURN 'already'; -- live lease: suppress duplicate work
  END IF;
  IF v_started THEN
    RETURN 'uncertain'; -- attempt started + expired: never take over or regenerate
  END IF;
  UPDATE cloud_ask.operations
    SET gen_attempt = COALESCE(v_attempt, 0) + 1, gen_started = false, gen_progress = false,
        gen_lease_ms = v_now + v_lease_ms, updated_at = clock_timestamp()
    WHERE idempotency_key = v_key;
  RETURN 'fresh'; -- pre-attempt loss: safe automatic takeover, epoch incremented
END
$gen065$;

-- Durably record the external provider attempt start BEFORE the call. Returns
-- the attempt epoch, or NULL (adapter maps to false) when this worker is not the
-- current generating owner, already started, saved or terminal (stale-worker fence).
CREATE OR REPLACE FUNCTION cloud_ask.begin_attempt_v1(p_turn uuid, p_actor uuid,
  p_now bigint DEFAULT NULL, p_lease_ms integer DEFAULT NULL)
RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $begin065$
DECLARE
  v_key uuid;
  v_actor uuid;
  v_state text;
  v_gen_state text;
  v_started boolean;
  v_terminal text;
  v_attempt bigint;
  v_now bigint := COALESCE(p_now, (extract(epoch FROM clock_timestamp()) * 1000)::bigint);
  v_lease_ms bigint := COALESCE(p_lease_ms, 30000);
BEGIN
  IF p_turn IS NULL OR p_actor IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT idempotency_key, actor, state, gen_state, gen_started, gen_terminal, gen_attempt
    INTO v_key, v_actor, v_state, v_gen_state, v_started, v_terminal, v_attempt
    FROM cloud_ask.operations WHERE turn_id = p_turn FOR UPDATE;
  IF NOT FOUND OR v_actor IS DISTINCT FROM p_actor THEN
    RETURN NULL;
  END IF;
  IF v_state = 'saved' OR v_terminal IS NOT NULL OR v_gen_state IS DISTINCT FROM 'generating' OR v_started THEN
    RETURN NULL;
  END IF;
  UPDATE cloud_ask.operations
    SET gen_started = true, gen_lease_ms = v_now + v_lease_ms, updated_at = clock_timestamp()
    WHERE idempotency_key = v_key;
  RETURN v_attempt;
END
$begin065$;

-- Heartbeat while generating: a live worker proves it is still executing, so a
-- slow provider never looks like a lost worker. False once saved or terminal.
CREATE OR REPLACE FUNCTION cloud_ask.renew_lease_v1(p_turn uuid, p_actor uuid,
  p_now bigint DEFAULT NULL, p_lease_ms integer DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $renew065$
DECLARE
  v_key uuid;
  v_actor uuid;
  v_state text;
  v_gen_state text;
  v_terminal text;
  v_now bigint := COALESCE(p_now, (extract(epoch FROM clock_timestamp()) * 1000)::bigint);
  v_lease_ms bigint := COALESCE(p_lease_ms, 30000);
BEGIN
  IF p_turn IS NULL OR p_actor IS NULL THEN
    RETURN false;
  END IF;
  SELECT idempotency_key, actor, state, gen_state, gen_terminal
    INTO v_key, v_actor, v_state, v_gen_state, v_terminal
    FROM cloud_ask.operations WHERE turn_id = p_turn FOR UPDATE;
  IF NOT FOUND OR v_actor IS DISTINCT FROM p_actor OR v_state = 'saved'
      OR v_terminal IS NOT NULL OR v_gen_state IS DISTINCT FROM 'generating' THEN
    RETURN false;
  END IF;
  UPDATE cloud_ask.operations SET gen_lease_ms = v_now + v_lease_ms, updated_at = clock_timestamp()
    WHERE idempotency_key = v_key;
  RETURN true;
END
$renew065$;

CREATE OR REPLACE FUNCTION cloud_ask.generation_state_v1(p_turn uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $gstate065$
DECLARE
  v_state text;
  v_gen_state text;
  v_progress boolean;
  v_started boolean;
  v_terminal text;
  v_lease bigint;
  v_row uuid;
BEGIN
  IF p_turn IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT state, gen_state, gen_progress, gen_started, gen_terminal, gen_lease_ms
    INTO v_state, v_gen_state, v_progress, v_started, v_terminal, v_lease
    FROM cloud_ask.operations WHERE turn_id = p_turn;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT row_id INTO v_row FROM cloud_ask.messages
    WHERE intent_id = p_turn AND role = 'assistant' LIMIT 1;
  RETURN jsonb_build_object('state', CASE WHEN v_state = 'saved' THEN 'saved' ELSE v_gen_state END,
    'hasProgress', COALESCE(v_progress, false), 'attemptStarted', COALESCE(v_started, false),
    'terminal', v_terminal, 'rowId', v_row, 'leaseExpires', v_lease);
END
$gstate065$;

-- Append one ordered event. Terminal recording is atomic and idempotent: the
-- first terminal per turn is its one definitive outcome (advisory lock serialises
-- every writer, so concurrent workers and reconnect readers commit exactly one).
-- A definitive terminal CLOSES the stream: later ask-delta appends are refused.
CREATE OR REPLACE FUNCTION cloud_ask.append_event_v1(
  p_name text, p_data jsonb, p_chat uuid, p_turn uuid
) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $append065$
DECLARE
  v_actor uuid;
  v_seq bigint;
  v_closed boolean;
  v_is_terminal boolean := p_name IN ('FINAL', 'REFUSED', 'WITHHELD', 'INTERRUPTED', 'LIMIT_REACHED');
BEGIN
  IF p_name IS NULL OR p_name !~ '^[A-Za-z0-9_-]{1,64}$'
      OR p_data IS NULL OR jsonb_typeof(p_data) <> 'object'
      OR p_chat IS NULL OR p_turn IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_turn::text, 0));
  SELECT actor INTO v_actor FROM cloud_ask.conversations WHERE chat_id = p_chat;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM cloud_ask.messages
    WHERE chat_id = p_chat AND actor = v_actor AND intent_id = p_turn
  ) THEN
    RETURN NULL;
  END IF;
  SELECT (SELECT gen_terminal FROM cloud_ask.operations WHERE turn_id = p_turn) IS NOT NULL
      OR EXISTS (SELECT 1 FROM cloud_ask.events WHERE turn_id = p_turn
        AND name IN ('FINAL', 'REFUSED', 'WITHHELD', 'INTERRUPTED', 'LIMIT_REACHED'))
    INTO v_closed;
  IF v_closed THEN
    RETURN NULL; -- one terminal only; a closed stream refuses any later append
  END IF;
  INSERT INTO cloud_ask.events (chat_id, actor, turn_id, name, data)
    VALUES (p_chat, v_actor, p_turn, p_name, p_data)
    RETURNING seq INTO v_seq;
  IF v_is_terminal THEN
    UPDATE cloud_ask.operations SET gen_terminal = p_name WHERE turn_id = p_turn;
  ELSE
    UPDATE cloud_ask.operations
      SET gen_progress = true, gen_lease_ms = (extract(epoch FROM clock_timestamp()) * 1000)::bigint + 30000
      WHERE turn_id = p_turn AND gen_state = 'generating';
  END IF;
  RETURN v_seq;
END
$append065$;

-- Ordered event replay for one owner's accepted turn after a cursor. Enforces
-- ownership BEFORE any mutation, then reconciles a saved turn whose terminal was
-- lost by appending exactly one FINAL (same advisory lock as every writer).
CREATE OR REPLACE FUNCTION cloud_ask.read_events_v1(
  p_actor uuid, p_chat uuid, p_turn uuid, p_after bigint
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $read065$
DECLARE
  v_owner uuid;
  v_state text;
  v_terminal text;
  v_row uuid;
  v_after bigint := COALESCE(p_after, 0);
  v_result jsonb;
BEGIN
  IF p_actor IS NULL OR p_chat IS NULL OR p_turn IS NULL OR v_after < 0 THEN
    RETURN NULL;
  END IF;
  SELECT actor INTO v_owner FROM cloud_ask.conversations WHERE chat_id = p_chat;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF v_owner IS DISTINCT FROM p_actor THEN
    RAISE EXCEPTION 'conversation_access_denied' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM cloud_ask.messages
    WHERE chat_id = p_chat AND actor = p_actor AND intent_id = p_turn
  ) THEN
    RETURN NULL;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_turn::text, 0));
  SELECT state INTO v_state FROM cloud_ask.operations WHERE turn_id = p_turn;
  SELECT gen_terminal INTO v_terminal FROM cloud_ask.operations WHERE turn_id = p_turn;
  IF v_state = 'saved' AND v_terminal IS NULL
      AND NOT EXISTS (SELECT 1 FROM cloud_ask.events WHERE turn_id = p_turn
        AND name IN ('FINAL', 'REFUSED', 'WITHHELD', 'INTERRUPTED', 'LIMIT_REACHED')) THEN
    SELECT row_id INTO v_row FROM cloud_ask.messages
      WHERE intent_id = p_turn AND role = 'assistant' AND actor = p_actor LIMIT 1;
    INSERT INTO cloud_ask.events (chat_id, actor, turn_id, name, data)
      VALUES (p_chat, p_actor, p_turn, 'FINAL', jsonb_build_object('role', 'assistant',
        'turn_id', COALESCE(v_row, p_turn), 'thread_id', p_chat, 'interactive_intent_id', p_turn));
    UPDATE cloud_ask.operations SET gen_terminal = 'FINAL' WHERE turn_id = p_turn;
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'seq', e.seq, 'name', e.name, 'data', e.data,
      'chatId', e.chat_id, 'turnId', e.turn_id,
      'at', (extract(epoch FROM e.created_at) * 1000)::bigint
    ) ORDER BY e.seq), '[]'::jsonb)
    INTO v_result
    FROM cloud_ask.events e
    WHERE e.chat_id = p_chat AND e.actor = p_actor AND e.turn_id = p_turn AND e.seq > v_after;
  RETURN v_result;
END
$read065$;

REVOKE ALL ON FUNCTION cloud_ask.claim_generation_v1(uuid, uuid, bigint, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION cloud_ask.begin_attempt_v1(uuid, uuid, bigint, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION cloud_ask.renew_lease_v1(uuid, uuid, bigint, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION cloud_ask.generation_state_v1(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION cloud_ask.append_event_v1(text, jsonb, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION cloud_ask.read_events_v1(uuid, uuid, uuid, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cloud_ask.claim_generation_v1(uuid, uuid, bigint, integer) TO paige_cloud_account_runtime;
GRANT EXECUTE ON FUNCTION cloud_ask.begin_attempt_v1(uuid, uuid, bigint, integer) TO paige_cloud_account_runtime;
GRANT EXECUTE ON FUNCTION cloud_ask.renew_lease_v1(uuid, uuid, bigint, integer) TO paige_cloud_account_runtime;
GRANT EXECUTE ON FUNCTION cloud_ask.generation_state_v1(uuid) TO paige_cloud_account_runtime;
GRANT EXECUTE ON FUNCTION cloud_ask.append_event_v1(text, jsonb, uuid, uuid) TO paige_cloud_account_runtime;
GRANT EXECUTE ON FUNCTION cloud_ask.read_events_v1(uuid, uuid, uuid, bigint) TO paige_cloud_account_runtime;

DO $ask_recovery_acl$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'cloud_ask' AND p.proname IN ('claim_generation_v1', 'begin_attempt_v1',
      'renew_lease_v1', 'generation_state_v1', 'append_event_v1', 'read_events_v1') AND NOT p.prosecdef
  ) OR has_function_privilege('public', to_regprocedure('cloud_ask.begin_attempt_v1(uuid, uuid, bigint, integer)'), 'EXECUTE')
    OR NOT has_function_privilege('paige_cloud_account_runtime',
      to_regprocedure('cloud_ask.begin_attempt_v1(uuid, uuid, bigint, integer)'), 'EXECUTE')
    OR NOT has_function_privilege('paige_cloud_account_runtime',
      to_regprocedure('cloud_ask.renew_lease_v1(uuid, uuid, bigint, integer)'), 'EXECUTE')
    OR NOT has_function_privilege('paige_cloud_account_runtime',
      to_regprocedure('cloud_ask.generation_state_v1(uuid)'), 'EXECUTE')
    OR has_table_privilege('paige_cloud_account_runtime', to_regclass('cloud_ask.operations'), 'INSERT, UPDATE')
    OR has_table_privilege('paige_cloud_account_runtime', to_regclass('cloud_ask.events'), 'SELECT, INSERT, UPDATE, DELETE') THEN
    RAISE EXCEPTION 'Ask recovery contract requires owner-only granted definer functions';
  END IF;
END
$ask_recovery_acl$;

COMMIT;
