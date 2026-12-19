BEGIN;

-- Shared Ask Conversation owner-cancellation contract (Ask c86ef8b; review
-- 421d4bf5 / 21af9727). Forward-only on top of 061-065; never rewrites an
-- installed checksum. Adds the 14th function (request_cancel_v1) and ONE atomic
-- cancel-vs-completion rule:
--   * the save (record_turn_stream_v1, and the legacy wrapper through it) is the
--     single synchronous decision point: a won cancellation refuses the save;
--   * request_cancel_v1 sets the durable flag only while the turn is accepted
--     (pre-claim, inherited by claim_generation_v1 which never resets the flag)
--     or generating, and returns FALSE once saved/terminal ("too late");
--   * a won cancellation CLOSES the stream: later ask-delta appends refused and
--     terminal appends refused for any name except INTERRUPTED;
--   * generation_state_v1 exposes cancelRequested for the worker poll.
-- Every table stays owner-only; every function stays SECURITY DEFINER with
-- execute granted only to paige_cloud_account_runtime.

ALTER TABLE cloud_ask.operations ADD COLUMN IF NOT EXISTS cancel_requested boolean NOT NULL DEFAULT false;

-- Owner-scoped durable cancellation. True while accepted (pre-claim) or
-- generating and unsaved; false once saved/terminal or for a foreign actor.
CREATE OR REPLACE FUNCTION cloud_ask.request_cancel_v1(p_turn uuid, p_actor uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $cancel066$
DECLARE
  v_key uuid;
  v_actor uuid;
  v_state text;
  v_gen_state text;
  v_terminal text;
BEGIN
  IF p_turn IS NULL OR p_actor IS NULL THEN
    RETURN false;
  END IF;
  SELECT idempotency_key, actor, state, gen_state, gen_terminal
    INTO v_key, v_actor, v_state, v_gen_state, v_terminal
    FROM cloud_ask.operations WHERE turn_id = p_turn FOR UPDATE;
  IF NOT FOUND OR v_actor IS DISTINCT FROM p_actor THEN
    RETURN false;
  END IF;
  IF v_state = 'saved' OR v_terminal IS NOT NULL THEN
    RETURN false; -- completion already won: cancellation is too late
  END IF;
  IF v_gen_state IS NOT NULL AND v_gen_state IS DISTINCT FROM 'generating' THEN
    RETURN false;
  END IF;
  UPDATE cloud_ask.operations SET cancel_requested = true, updated_at = clock_timestamp()
    WHERE idempotency_key = v_key;
  RETURN true;
END
$cancel066$;

-- The atomic cancel-vs-completion decision point: refuse the save when a
-- cancellation won. Body otherwise identical to the installed 062 revision.
CREATE OR REPLACE FUNCTION cloud_ask.record_turn_stream_v1(
  p_turn uuid, p_key uuid, p_actor uuid, p_chat uuid,
  p_user text, p_assistant text, p_served text, p_usage jsonb, p_row uuid
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $stream066$
DECLARE
  v_actor uuid;
  v_state text;
  v_chat_id uuid;
  v_turn_id uuid;
  v_owner uuid;
  v_response jsonb;
  v_cancel boolean;
  v_row uuid := COALESCE(p_row, gen_random_uuid());
BEGIN
  IF p_turn IS NULL OR p_key IS NULL OR p_actor IS NULL OR p_chat IS NULL OR p_row IS NULL THEN
    RETURN false;
  END IF;
  SELECT actor, state, chat_id, turn_id, cancel_requested
    INTO v_actor, v_state, v_chat_id, v_turn_id, v_cancel
    FROM cloud_ask.operations WHERE idempotency_key = p_key FOR UPDATE;
  IF NOT FOUND OR v_actor IS DISTINCT FROM p_actor THEN
    RETURN false;
  END IF;
  IF v_chat_id IS NOT NULL AND v_chat_id IS DISTINCT FROM p_chat THEN
    RETURN false;
  END IF;
  IF v_turn_id IS NOT NULL AND v_turn_id IS DISTINCT FROM p_turn THEN
    RETURN false;
  END IF;
  IF v_state = 'saved' THEN
    RETURN true;
  END IF;
  IF v_cancel THEN
    RETURN false; -- cancellation won the race: no partial reply saved as complete
  END IF;
  SELECT actor INTO v_owner FROM cloud_ask.conversations WHERE chat_id = p_chat FOR UPDATE;
  IF FOUND THEN
    IF v_owner IS DISTINCT FROM p_actor THEN
      RETURN false;
    END IF;
  ELSE
    INSERT INTO cloud_ask.conversations (chat_id, actor) VALUES (p_chat, p_actor);
  END IF;
  INSERT INTO cloud_ask.messages (chat_id, actor, role, content, intent_id)
    SELECT p_chat, p_actor, 'user', COALESCE(p_user, ''), p_turn
    WHERE NOT EXISTS (
      SELECT 1 FROM cloud_ask.messages
      WHERE chat_id = p_chat AND actor = p_actor AND role = 'user' AND intent_id = p_turn
    );
  INSERT INTO cloud_ask.messages (chat_id, actor, role, content, intent_id, row_id)
    SELECT p_chat, p_actor, 'assistant', COALESCE(p_assistant, ''), p_turn, v_row
    WHERE NOT EXISTS (
      SELECT 1 FROM cloud_ask.messages
      WHERE chat_id = p_chat AND actor = p_actor AND role = 'assistant' AND intent_id = p_turn
    );
  v_response := jsonb_build_object('turnId', p_turn, 'chatId', p_chat,
    'model', 'openrouter/free', 'served', p_served, 'usage', p_usage,
    'reply', COALESCE(p_assistant, ''));
  UPDATE cloud_ask.operations
    SET state = 'saved', turn_id = COALESCE(turn_id, p_turn), response = v_response,
        updated_at = clock_timestamp()
    WHERE idempotency_key = p_key;
  DELETE FROM cloud_ask.held_replies WHERE idempotency_key = p_key;
  RETURN true;
END
$stream066$;

-- Append one ordered event. 065 atomicity preserved (advisory lock, one terminal
-- per turn, closed stream) PLUS the cancellation fence: a won cancellation
-- refuses later deltas and any terminal except INTERRUPTED.
CREATE OR REPLACE FUNCTION cloud_ask.append_event_v1(
  p_name text, p_data jsonb, p_chat uuid, p_turn uuid
) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $append066$
DECLARE
  v_actor uuid;
  v_seq bigint;
  v_closed boolean;
  v_cancel boolean;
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
        AND name IN ('FINAL', 'REFUSED', 'WITHHELD', 'INTERRUPTED', 'LIMIT_REACHED')),
    COALESCE((SELECT cancel_requested FROM cloud_ask.operations WHERE turn_id = p_turn), false)
    INTO v_closed, v_cancel;
  IF v_closed THEN
    RETURN NULL; -- one terminal only; a closed stream refuses any later append
  END IF;
  IF v_cancel AND (p_name = 'ask-delta' OR (v_is_terminal AND p_name <> 'INTERRUPTED')) THEN
    RETURN NULL; -- cancellation won: only INTERRUPTED may commit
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
$append066$;

-- Generation state exposes the durable cancel flag for the worker poll.
CREATE OR REPLACE FUNCTION cloud_ask.generation_state_v1(p_turn uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $gstate066$
DECLARE
  v_state text;
  v_gen_state text;
  v_progress boolean;
  v_started boolean;
  v_terminal text;
  v_lease bigint;
  v_cancel boolean;
  v_row uuid;
BEGIN
  IF p_turn IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT state, gen_state, gen_progress, gen_started, gen_terminal, gen_lease_ms, cancel_requested
    INTO v_state, v_gen_state, v_progress, v_started, v_terminal, v_lease, v_cancel
    FROM cloud_ask.operations WHERE turn_id = p_turn;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT row_id INTO v_row FROM cloud_ask.messages
    WHERE intent_id = p_turn AND role = 'assistant' LIMIT 1;
  RETURN jsonb_build_object('state', CASE WHEN v_state = 'saved' THEN 'saved' ELSE v_gen_state END,
    'hasProgress', COALESCE(v_progress, false), 'attemptStarted', COALESCE(v_started, false),
    'terminal', v_terminal, 'rowId', v_row, 'leaseExpires', v_lease,
    'cancelRequested', COALESCE(v_cancel, false));
END
$gstate066$;

REVOKE ALL ON FUNCTION cloud_ask.request_cancel_v1(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cloud_ask.request_cancel_v1(uuid, uuid) TO paige_cloud_account_runtime;
REVOKE ALL ON FUNCTION cloud_ask.record_turn_stream_v1(uuid, uuid, uuid, uuid, text, text, text, jsonb, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cloud_ask.record_turn_stream_v1(uuid, uuid, uuid, uuid, text, text, text, jsonb, uuid) TO paige_cloud_account_runtime;
REVOKE ALL ON FUNCTION cloud_ask.append_event_v1(text, jsonb, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cloud_ask.append_event_v1(text, jsonb, uuid, uuid) TO paige_cloud_account_runtime;
REVOKE ALL ON FUNCTION cloud_ask.generation_state_v1(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cloud_ask.generation_state_v1(uuid) TO paige_cloud_account_runtime;

DO $ask_cancellation_acl$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'cloud_ask' AND p.proname IN ('request_cancel_v1', 'record_turn_stream_v1',
      'append_event_v1', 'generation_state_v1') AND NOT p.prosecdef
  ) OR has_function_privilege('public', to_regprocedure('cloud_ask.request_cancel_v1(uuid, uuid)'), 'EXECUTE')
    OR NOT has_function_privilege('paige_cloud_account_runtime',
      to_regprocedure('cloud_ask.request_cancel_v1(uuid, uuid)'), 'EXECUTE')
    OR has_table_privilege('paige_cloud_account_runtime', to_regclass('cloud_ask.operations'), 'INSERT, UPDATE') THEN
    RAISE EXCEPTION 'Ask cancellation contract requires owner-only granted definer functions';
  END IF;
END
$ask_cancellation_acl$;

COMMIT;
