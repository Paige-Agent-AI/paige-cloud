BEGIN;

-- Additive streaming support for the shared Ask PAIGE conversation store.
--
-- Production already applies 061 (wire read projection) while staging has
-- 022 + 061. This migration upgrades both lineages in place without changing
-- any previously reviewed checksum:
--   * accept_turn_v1       durably records the accepted user turn before 202;
--   * record_turn_stream_v1 persists the confirmed assistant row with the
--                          caller-supplied stable row id used by SSE FINAL;
--   * append_event_v1      append-only ordered per-conversation event log;
--   * read_events_v1       identity-scoped ordered replay after a cursor;
--   * claim_operation_v1   now replays the accepted receipt while generating.
-- Every table stays owner-only and every function stays SECURITY DEFINER with
-- execute granted only to paige_cloud_account_runtime.
CREATE TABLE IF NOT EXISTS cloud_ask.events (
  seq bigserial PRIMARY KEY,
  chat_id uuid NOT NULL REFERENCES cloud_ask.conversations(chat_id) ON DELETE CASCADE,
  actor uuid NOT NULL,
  turn_id uuid NOT NULL,
  name text NOT NULL CHECK (name ~ '^[A-Za-z0-9_-]{1,64}$'),
  data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS events_chat_turn_seq ON cloud_ask.events (chat_id, turn_id, seq);
CREATE INDEX IF NOT EXISTS events_chat_actor_seq ON cloud_ask.events (chat_id, actor, seq);

ALTER TABLE cloud_ask.operations ADD COLUMN IF NOT EXISTS turn_id uuid;
ALTER TABLE cloud_ask.messages ADD COLUMN IF NOT EXISTS intent_id uuid;
ALTER TABLE cloud_ask.messages ADD COLUMN IF NOT EXISTS row_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX IF NOT EXISTS messages_row_id_key ON cloud_ask.messages (row_id);

DO $ask_state$ DECLARE c record; BEGIN
  FOR c IN
    SELECT conname FROM pg_catalog.pg_constraint
    WHERE conrelid = 'cloud_ask.operations'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%state%'
  LOOP
    EXECUTE format('ALTER TABLE cloud_ask.operations DROP CONSTRAINT %I', c.conname);
  END LOOP;
END
$ask_state$;
ALTER TABLE cloud_ask.operations ADD CONSTRAINT operations_state_check
  CHECK (state IN ('pending', 'accepted', 'saved'));

REVOKE ALL ON cloud_ask.events FROM PUBLIC, paige_cloud_account_runtime;
REVOKE ALL ON SEQUENCE cloud_ask.events_seq_seq FROM PUBLIC, paige_cloud_account_runtime;

-- Replace the legacy six-operation claim with one that also reports a durable
-- accepted receipt (deterministic turn id + chat id) while the worker is
-- generating, so an identical retry replays the original 202 instead of 503.
CREATE OR REPLACE FUNCTION cloud_ask.claim_operation_v1(p_key uuid, p_actor uuid, p_chat uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $claim$
DECLARE
  v_inserted integer;
  v_actor uuid;
  v_state text;
  v_response jsonb;
  v_chat_id uuid;
  v_turn_id uuid;
  v_held cloud_ask.held_replies%ROWTYPE;
BEGIN
  IF p_key IS NULL OR p_actor IS NULL THEN
    RETURN to_jsonb('unavailable'::text);
  END IF;
  INSERT INTO cloud_ask.operations (idempotency_key, actor, chat_id, state)
    VALUES (p_key, p_actor, p_chat, 'pending')
    ON CONFLICT (idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted = 1 THEN
    RETURN to_jsonb('fresh'::text);
  END IF;
  SELECT actor, state, response, chat_id, turn_id
    INTO v_actor, v_state, v_response, v_chat_id, v_turn_id
    FROM cloud_ask.operations WHERE idempotency_key = p_key FOR UPDATE;
  IF v_actor IS DISTINCT FROM p_actor THEN
    RETURN to_jsonb('conflict'::text);
  END IF;
  IF v_state = 'saved' THEN
    RETURN jsonb_build_object('state', 'prior', 'saved', true, 'response', v_response);
  END IF;
  SELECT * INTO v_held FROM cloud_ask.held_replies
    WHERE idempotency_key = p_key AND actor = p_actor;
  IF FOUND THEN
    RETURN jsonb_build_object('state', 'prior', 'saved', false,
      'turn', v_held.turn, 'response', v_held.response);
  END IF;
  IF v_state = 'accepted' AND v_turn_id IS NOT NULL THEN
    RETURN jsonb_build_object('state', 'prior', 'saved', false, 'accepted', true,
      'turnId', v_turn_id, 'chatId', COALESCE(v_chat_id, p_chat),
      'response', jsonb_build_object('turnId', v_turn_id,
        'chatId', COALESCE(v_chat_id, p_chat)));
  END IF;
  RETURN jsonb_build_object('state', 'prior', 'saved', false, 'turn', NULL, 'response', NULL);
END
$claim$;

-- Durably accept the user turn before the 202 receipt. Idempotent per
-- operation key; a foreign actor or mismatched chat/turn is refused.
CREATE OR REPLACE FUNCTION cloud_ask.accept_turn_v1(
  p_turn uuid, p_key uuid, p_actor uuid, p_chat uuid, p_user text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $accept$
DECLARE
  v_actor uuid;
  v_state text;
  v_chat_id uuid;
  v_turn_id uuid;
  v_owner uuid;
BEGIN
  IF p_turn IS NULL OR p_key IS NULL OR p_actor IS NULL OR p_chat IS NULL THEN
    RETURN false;
  END IF;
  SELECT actor, state, chat_id, turn_id INTO v_actor, v_state, v_chat_id, v_turn_id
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
  UPDATE cloud_ask.operations
    SET state = 'accepted', chat_id = COALESCE(chat_id, p_chat),
        turn_id = COALESCE(turn_id, p_turn), updated_at = clock_timestamp()
    WHERE idempotency_key = p_key;
  RETURN true;
END
$accept$;

-- Persist the confirmed assistant reply with the worker's stable row id.
CREATE OR REPLACE FUNCTION cloud_ask.record_turn_stream_v1(
  p_turn uuid, p_key uuid, p_actor uuid, p_chat uuid,
  p_user text, p_assistant text, p_served text, p_usage jsonb, p_row uuid
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $stream$
DECLARE
  v_actor uuid;
  v_state text;
  v_chat_id uuid;
  v_turn_id uuid;
  v_owner uuid;
  v_response jsonb;
  v_row uuid := COALESCE(p_row, gen_random_uuid());
BEGIN
  IF p_turn IS NULL OR p_key IS NULL OR p_actor IS NULL OR p_chat IS NULL OR p_row IS NULL THEN
    RETURN false;
  END IF;
  SELECT actor, state, chat_id, turn_id INTO v_actor, v_state, v_chat_id, v_turn_id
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
$stream$;

-- Backward-compatible 8-argument entry point (older callers/tests).
CREATE OR REPLACE FUNCTION cloud_ask.record_turn_v1(
  p_turn uuid, p_key uuid, p_actor uuid, p_chat uuid,
  p_user text, p_assistant text, p_served text, p_usage jsonb
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $legacy$
BEGIN
  RETURN cloud_ask.record_turn_stream_v1(
    p_turn, p_key, p_actor, p_chat, p_user, p_assistant, p_served, p_usage, gen_random_uuid());
END
$legacy$;

-- Append one ordered event to an owned conversation's accepted turn.
CREATE OR REPLACE FUNCTION cloud_ask.append_event_v1(
  p_name text, p_data jsonb, p_chat uuid, p_turn uuid
) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $append$
DECLARE
  v_actor uuid;
  v_seq bigint;
BEGIN
  IF p_name IS NULL OR p_name !~ '^[A-Za-z0-9_-]{1,64}$'
      OR p_data IS NULL OR jsonb_typeof(p_data) <> 'object'
      OR p_chat IS NULL OR p_turn IS NULL THEN
    RETURN NULL;
  END IF;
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
  INSERT INTO cloud_ask.events (chat_id, actor, turn_id, name, data)
    VALUES (p_chat, v_actor, p_turn, p_name, p_data)
    RETURNING seq INTO v_seq;
  RETURN v_seq;
END
$append$;

-- Ordered event replay for one owner's accepted turn after a numeric cursor.
CREATE OR REPLACE FUNCTION cloud_ask.read_events_v1(
  p_actor uuid, p_chat uuid, p_turn uuid, p_after bigint
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $read$
DECLARE
  v_owner uuid;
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
$read$;

REVOKE ALL ON FUNCTION cloud_ask.claim_operation_v1(uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION cloud_ask.accept_turn_v1(uuid, uuid, uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION cloud_ask.record_turn_stream_v1(uuid, uuid, uuid, uuid, text, text, text, jsonb, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION cloud_ask.record_turn_v1(uuid, uuid, uuid, uuid, text, text, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION cloud_ask.append_event_v1(text, jsonb, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION cloud_ask.read_events_v1(uuid, uuid, uuid, bigint) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION cloud_ask.claim_operation_v1(uuid, uuid, uuid) TO paige_cloud_account_runtime;
GRANT EXECUTE ON FUNCTION cloud_ask.accept_turn_v1(uuid, uuid, uuid, uuid, text) TO paige_cloud_account_runtime;
GRANT EXECUTE ON FUNCTION cloud_ask.record_turn_stream_v1(uuid, uuid, uuid, uuid, text, text, text, jsonb, uuid) TO paige_cloud_account_runtime;
GRANT EXECUTE ON FUNCTION cloud_ask.record_turn_v1(uuid, uuid, uuid, uuid, text, text, text, jsonb) TO paige_cloud_account_runtime;
GRANT EXECUTE ON FUNCTION cloud_ask.append_event_v1(text, jsonb, uuid, uuid) TO paige_cloud_account_runtime;
GRANT EXECUTE ON FUNCTION cloud_ask.read_events_v1(uuid, uuid, uuid, bigint) TO paige_cloud_account_runtime;

DO $ask_acl$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'cloud_ask' AND c.relkind IN ('r', 'S')
      AND has_table_privilege('paige_cloud_account_runtime', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'cloud_ask' AND NOT p.prosecdef
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'cloud_ask' AND p.prosecdef
      AND has_function_privilege('public', p.oid, 'EXECUTE')
  ) OR NOT has_function_privilege('paige_cloud_account_runtime',
      to_regprocedure('cloud_ask.accept_turn_v1(uuid, uuid, uuid, uuid, text)'), 'EXECUTE')
    OR NOT has_function_privilege('paige_cloud_account_runtime',
      to_regprocedure('cloud_ask.append_event_v1(text, jsonb, uuid, uuid)'), 'EXECUTE')
    OR NOT has_function_privilege('paige_cloud_account_runtime',
      to_regprocedure('cloud_ask.read_events_v1(uuid, uuid, uuid, bigint)'), 'EXECUTE') THEN
    RAISE EXCEPTION 'Ask streaming conversation storage requires owner-only tables and granted definer functions';
  END IF;
END
$ask_acl$;

COMMIT;
