BEGIN;

-- Owner mid-response interruption for the shared Ask Conversation store
-- (Ask c86ef8b / records 967580d; the fourteenth contract function requestCancel).
--
-- Forward-only revision on top of 061-065; never rewrites an installed checksum.
-- One atomic cancel-vs-completion decision point, mirrored from Ask's reference:
--   * request_cancel_v1 sets a durable cancel flag only while the turn is accepted
--     and generating and unsaved; once saved or terminal it returns false ("too
--     late"); a cancel arriving BEFORE the worker claims is remembered on the same
--     row and inherited by claim_generation so the attempt never produces output.
--   * record_turn_stream_v1 refuses the save while cancelled, so no incomplete
--     assistant reply is ever stored as complete; the user message stays saved.
--   * append_event_v1 refuses ask-delta after cancel or terminal (closes the stream)
--     and refuses every terminal name except INTERRUPTED while cancelled, yielding
--     exactly one INTERRUPTED when cancellation wins.
--   * read_events_v1 reconciliation is skipped for a cancelled turn (it was never
--     saved, so no FINAL is invented).
--   * generation_state_v1 exposes cancelRequested so the worker stops promptly.
-- Production keeps database time; the clock parameters remain test-only. Every
-- function stays SECURITY DEFINER with execute granted only to
-- paige_cloud_account_runtime; owner-only tables are unchanged.

ALTER TABLE cloud_ask.operations ADD COLUMN IF NOT EXISTS gen_cancel boolean NOT NULL DEFAULT false;

-- Owner-requested interruption. Identity-scoped; true only while accepted+generating
-- and unsaved (including a remembered pre-claim cancel); false once saved/terminal or
-- for a foreign actor. Never crosses identities.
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
  -- The turn must be accepted (an assistant turn row exists for this identity).
  IF v_state NOT IN ('accepted', 'saved') THEN
    RETURN false;
  END IF;
  -- Completion already won (saved) or a definitive terminal already committed: too late.
  IF v_state = 'saved' OR v_terminal IS NOT NULL THEN
    RETURN false;
  END IF;
  UPDATE cloud_ask.operations SET gen_cancel = true, updated_at = clock_timestamp()
    WHERE idempotency_key = v_key;
  RETURN true;
END
$cancel066$;

-- ATOMIC cancel-vs-completion decision at save: a cancel requested before this
-- section wins (save refused); a saved turn is definitive (cancel is too late).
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
  v_cancel boolean;
  v_owner uuid;
  v_response jsonb;
  v_row uuid := COALESCE(p_row, gen_random_uuid());
BEGIN
  IF p_turn IS NULL OR p_key IS NULL OR p_actor IS NULL OR p_chat IS NULL OR p_row IS NULL THEN
    RETURN false;
  END IF;
  SELECT actor, state, chat_id, turn_id, gen_cancel INTO v_actor, v_state, v_chat_id, v_turn_id, v_cancel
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
  -- Cancellation won the race: never store an incomplete reply as complete.
  IF v_cancel THEN
    RETURN false;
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
    SET state = 'saved', gen_state = 'saved', turn_id = COALESCE(turn_id, p_turn),
        response = v_response, updated_at = clock_timestamp()
    WHERE idempotency_key = p_key;
  DELETE FROM cloud_ask.held_replies WHERE idempotency_key = p_key;
  RETURN true;
END
$stream066$;

-- Terminal writes: one definitive terminal per turn; while cancelled, only
-- INTERRUPTED may commit. Non-terminal appends (ask-delta) are refused once the
-- stream is closed by either a terminal or a won cancellation.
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
  SELECT gen_cancel INTO v_cancel FROM cloud_ask.operations WHERE turn_id = p_turn FOR UPDATE;
  SELECT (SELECT gen_terminal FROM cloud_ask.operations WHERE turn_id = p_turn) IS NOT NULL
      OR EXISTS (SELECT 1 FROM cloud_ask.events WHERE turn_id = p_turn
        AND name IN ('FINAL', 'REFUSED', 'WITHHELD', 'INTERRUPTED', 'LIMIT_REACHED'))
    INTO v_closed;
  IF v_is_terminal THEN
    -- Cancellation won: the only definitive outcome left is INTERRUPTED.
    IF v_closed OR (COALESCE(v_cancel, false) AND p_name <> 'INTERRUPTED') THEN
      RETURN NULL;
    END IF;
    INSERT INTO cloud_ask.events (chat_id, actor, turn_id, name, data)
      VALUES (p_chat, v_actor, p_turn, p_name, p_data)
      RETURNING seq INTO v_seq;
    UPDATE cloud_ask.operations SET gen_terminal = p_name WHERE turn_id = p_turn;
    RETURN v_seq;
  END IF;
  -- A definitive terminal OR a won cancellation CLOSES the stream to later deltas.
  IF v_closed OR COALESCE(v_cancel, false) THEN
    RETURN NULL;
  END IF;
  INSERT INTO cloud_ask.events (chat_id, actor, turn_id, name, data)
    VALUES (p_chat, v_actor, p_turn, p_name, p_data)
    RETURNING seq INTO v_seq;
  UPDATE cloud_ask.operations
    SET gen_progress = true, gen_lease_ms = (extract(epoch FROM clock_timestamp()) * 1000)::bigint + 30000
    WHERE turn_id = p_turn AND gen_state = 'generating';
  RETURN v_seq;
END
$append066$;

-- Ordered event replay with ownership enforced first. Read-path FINAL reconciliation
-- is skipped for a cancelled turn (never saved) so no completion is invented.
CREATE OR REPLACE FUNCTION cloud_ask.read_events_v1(
  p_actor uuid, p_chat uuid, p_turn uuid, p_after bigint
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $read066$
DECLARE
  v_owner uuid;
  v_state text;
  v_terminal text;
  v_cancel boolean;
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
  SELECT state, gen_terminal, gen_cancel INTO v_state, v_terminal, v_cancel
    FROM cloud_ask.operations WHERE turn_id = p_turn FOR UPDATE;
  IF v_state = 'saved' AND v_terminal IS NULL AND NOT COALESCE(v_cancel, false)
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
$read066$;

-- Generation state now exposes cancelRequested for the running worker's poll.
CREATE OR REPLACE FUNCTION cloud_ask.generation_state_v1(p_turn uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $gstate066$
DECLARE
  v_state text;
  v_gen_state text;
  v_progress boolean;
  v_started boolean;
  v_terminal text;
  v_cancel boolean;
  v_lease bigint;
  v_row uuid;
BEGIN
  IF p_turn IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT state, gen_state, gen_progress, gen_started, gen_terminal, gen_cancel, gen_lease_ms
    INTO v_state, v_gen_state, v_progress, v_started, v_terminal, v_cancel, v_lease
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
REVOKE ALL ON FUNCTION cloud_ask.append_event_v1(text, jsonb, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION cloud_ask.read_events_v1(uuid, uuid, uuid, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION cloud_ask.generation_state_v1(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION cloud_ask.record_turn_stream_v1(uuid, uuid, uuid, uuid, text, text, text, jsonb, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cloud_ask.request_cancel_v1(uuid, uuid) TO paige_cloud_account_runtime;
GRANT EXECUTE ON FUNCTION cloud_ask.append_event_v1(text, jsonb, uuid, uuid) TO paige_cloud_account_runtime;
GRANT EXECUTE ON FUNCTION cloud_ask.read_events_v1(uuid, uuid, uuid, bigint) TO paige_cloud_account_runtime;
GRANT EXECUTE ON FUNCTION cloud_ask.generation_state_v1(uuid) TO paige_cloud_account_runtime;
GRANT EXECUTE ON FUNCTION cloud_ask.record_turn_stream_v1(uuid, uuid, uuid, uuid, text, text, text, jsonb, uuid) TO paige_cloud_account_runtime;

DO $ask_cancel_acl$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'cloud_ask' AND p.proname IN ('request_cancel_v1', 'append_event_v1',
      'read_events_v1', 'generation_state_v1', 'record_turn_stream_v1') AND NOT p.prosecdef
  ) OR has_function_privilege('public', to_regprocedure('cloud_ask.request_cancel_v1(uuid, uuid)'), 'EXECUTE')
    OR NOT has_function_privilege('paige_cloud_account_runtime',
      to_regprocedure('cloud_ask.request_cancel_v1(uuid, uuid)'), 'EXECUTE')
    OR has_table_privilege('paige_cloud_account_runtime', to_regclass('cloud_ask.operations'), 'INSERT, UPDATE')
    OR has_table_privilege('paige_cloud_account_runtime', to_regclass('cloud_ask.events'), 'SELECT, INSERT, UPDATE, DELETE') THEN
    RAISE EXCEPTION 'Ask cancellation contract requires owner-only granted definer functions';
  END IF;
END
$ask_cancel_acl$;

COMMIT;
