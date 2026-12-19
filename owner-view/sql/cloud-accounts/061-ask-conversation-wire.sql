BEGIN;

-- Additive shared Ask PAIGE conversation wire projection.
--
-- Production already carries a cloud_account_migrations.applied ledger with
-- versions through 060 from an earlier lineage, and its version 022 is not the
-- Ask conversation store. This migration is therefore numbered after 060 and
-- is self-contained/idempotent so it can create the cloud_ask schema on
-- production or upgrade a staging schema that was created by the staging-only
-- 022 migration. It adds stable Ask row ids and per-turn intent ids needed by
-- the hosted Ask browser wire contract (chat_select and FINAL event rows).
CREATE SCHEMA IF NOT EXISTS cloud_ask;
REVOKE ALL ON SCHEMA cloud_ask FROM PUBLIC;
REVOKE ALL ON SCHEMA cloud_ask FROM paige_cloud_account_runtime;
GRANT USAGE ON SCHEMA cloud_ask TO paige_cloud_account_runtime;

CREATE TABLE IF NOT EXISTS cloud_ask.operations (
  idempotency_key uuid PRIMARY KEY,
  actor uuid NOT NULL,
  chat_id uuid,
  state text NOT NULL CHECK (state IN ('pending', 'saved')),
  response jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS cloud_ask.conversations (
  chat_id uuid PRIMARY KEY,
  actor uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS cloud_ask.messages (
  id bigserial PRIMARY KEY,
  chat_id uuid NOT NULL REFERENCES cloud_ask.conversations(chat_id) ON DELETE CASCADE,
  actor uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  row_id uuid NOT NULL DEFAULT gen_random_uuid(),
  intent_id uuid
);
CREATE INDEX IF NOT EXISTS messages_chat_order ON cloud_ask.messages (chat_id, id);

ALTER TABLE cloud_ask.messages ADD COLUMN IF NOT EXISTS row_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE cloud_ask.messages ADD COLUMN IF NOT EXISTS intent_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS messages_row_id_key ON cloud_ask.messages (row_id);

CREATE TABLE IF NOT EXISTS cloud_ask.held_replies (
  idempotency_key uuid PRIMARY KEY,
  actor uuid NOT NULL,
  chat_id uuid,
  turn jsonb NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

REVOKE ALL ON cloud_ask.operations, cloud_ask.conversations, cloud_ask.messages,
  cloud_ask.held_replies FROM PUBLIC, paige_cloud_account_runtime;
REVOKE ALL ON SEQUENCE cloud_ask.messages_id_seq FROM PUBLIC, paige_cloud_account_runtime;

-- Identity-scoped operation claim: fresh | prior(saved/held) | conflict.
CREATE OR REPLACE FUNCTION cloud_ask.claim_operation_v1(p_key uuid, p_actor uuid, p_chat uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $claim$
DECLARE
  v_inserted integer;
  v_actor uuid;
  v_state text;
  v_response jsonb;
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
  SELECT actor, state, response INTO v_actor, v_state, v_response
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
  RETURN jsonb_build_object('state', 'prior', 'saved', false, 'turn', NULL, 'response', NULL);
END
$claim$;

-- Durable history for the actor's chat; never crosses identities.
CREATE OR REPLACE FUNCTION cloud_ask.read_history_v1(p_actor uuid, p_chat uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $history$
DECLARE
  v_owner uuid;
  v_result jsonb;
BEGIN
  SELECT actor INTO v_owner FROM cloud_ask.conversations WHERE chat_id = p_chat;
  IF NOT FOUND THEN
    RETURN '[]'::jsonb;
  END IF;
  IF v_owner IS DISTINCT FROM p_actor THEN
    RAISE EXCEPTION 'conversation_access_denied' USING ERRCODE = '42501';
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('role', role, 'content', content) ORDER BY id), '[]'::jsonb)
    INTO v_result FROM cloud_ask.messages WHERE chat_id = p_chat AND actor = p_actor;
  RETURN v_result;
END
$history$;

-- Finalize one turn (user message + assistant reply) idempotently by key.
-- The assistant row records the accepted turn/intent id and receives a stable
-- uuid row id used by chat_select and terminal FINAL event delivery.
CREATE OR REPLACE FUNCTION cloud_ask.record_turn_v1(
  p_turn uuid, p_key uuid, p_actor uuid, p_chat uuid,
  p_user text, p_assistant text, p_served text, p_usage jsonb
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $record$
DECLARE
  v_op_actor uuid;
  v_state text;
  v_owner uuid;
  v_response jsonb;
BEGIN
  IF p_turn IS NULL OR p_key IS NULL OR p_actor IS NULL OR p_chat IS NULL THEN
    RETURN false;
  END IF;
  SELECT actor, state INTO v_op_actor, v_state
    FROM cloud_ask.operations WHERE idempotency_key = p_key FOR UPDATE;
  IF NOT FOUND OR v_op_actor IS DISTINCT FROM p_actor THEN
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
    VALUES (p_chat, p_actor, 'user', COALESCE(p_user, ''), NULL),
           (p_chat, p_actor, 'assistant', COALESCE(p_assistant, ''), p_turn);
  v_response := jsonb_build_object('turnId', p_turn, 'chatId', p_chat,
    'model', 'openrouter/free', 'served', p_served, 'usage', p_usage,
    'reply', COALESCE(p_assistant, ''));
  UPDATE cloud_ask.operations
    SET state = 'saved', response = v_response, updated_at = clock_timestamp()
    WHERE idempotency_key = p_key;
  DELETE FROM cloud_ask.held_replies WHERE idempotency_key = p_key;
  RETURN true;
END
$record$;

-- Hold a generated reply when the save fails, keyed by operation id.
CREATE OR REPLACE FUNCTION cloud_ask.hold_reply_v1(p_key uuid, p_actor uuid, p_chat uuid, p_turn jsonb, p_response jsonb)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $hold$
BEGIN
  IF p_key IS NULL OR p_actor IS NULL OR p_turn IS NULL OR p_response IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO cloud_ask.held_replies (idempotency_key, actor, chat_id, turn, response)
    VALUES (p_key, p_actor, p_chat, p_turn, p_response)
    ON CONFLICT (idempotency_key) DO UPDATE
      SET actor = EXCLUDED.actor, chat_id = EXCLUDED.chat_id,
          turn = EXCLUDED.turn, response = EXCLUDED.response,
          created_at = clock_timestamp();
  RETURN true;
END
$hold$;

-- Owned-chat listing for the sidebar.
CREATE OR REPLACE FUNCTION cloud_ask.list_conversations_v1(p_actor uuid)
RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $list$
  SELECT COALESCE(jsonb_agg(row ORDER BY (row->>'updated')::bigint DESC, row->>'chatId'), '[]'::jsonb)
  FROM (
    SELECT jsonb_build_object(
      'chatId', c.chat_id,
      'created', (extract(epoch FROM c.created_at) * 1000)::bigint,
      'title', CASE
        WHEN clean = '' THEN 'New conversation'
        WHEN length(clean) > 48 THEN left(clean, 45) || '.'
        ELSE clean END,
      'messageCount', (SELECT count(*) FROM cloud_ask.messages m WHERE m.chat_id = c.chat_id),
      'updated', COALESCE((SELECT (extract(epoch FROM max(m.created_at)) * 1000)::bigint
        FROM cloud_ask.messages m WHERE m.chat_id = c.chat_id),
        (extract(epoch FROM c.created_at) * 1000)::bigint)
    ) AS row
    FROM cloud_ask.conversations c
    CROSS JOIN LATERAL (
      SELECT btrim(regexp_replace(COALESCE((
        SELECT m.content FROM cloud_ask.messages m
        WHERE m.chat_id = c.chat_id AND m.role = 'user' ORDER BY m.id LIMIT 1
      ), ''), '\s+', ' ', 'g'), E' \t\n\r') AS clean
    ) t
    WHERE c.actor = p_actor
  ) listed
$list$;

-- Read one chat, enforcing ownership (null when absent or foreign).
CREATE OR REPLACE FUNCTION cloud_ask.read_conversation_v1(p_actor uuid, p_chat uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $read$
DECLARE
  v_created timestamptz;
  v_messages jsonb;
BEGIN
  SELECT created_at INTO v_created FROM cloud_ask.conversations
    WHERE chat_id = p_chat AND actor = p_actor;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('role', role, 'content', content,
      'at', (extract(epoch FROM created_at) * 1000)::bigint) ORDER BY id), '[]'::jsonb)
    INTO v_messages FROM cloud_ask.messages WHERE chat_id = p_chat AND actor = p_actor;
  RETURN jsonb_build_object('chatId', p_chat,
    'created', (extract(epoch FROM v_created) * 1000)::bigint, 'messages', v_messages);
END
$read$;

-- Read one chat projected to the hosted Ask browser wire rows. Foreign or
-- absent chats return null; owned chats return stable row ids and strictly
-- increasing per-conversation sequence numbers.
CREATE OR REPLACE FUNCTION cloud_ask.read_conversation_wire_v1(p_actor uuid, p_chat uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $wire$
DECLARE
  v_created timestamptz;
  v_messages jsonb;
BEGIN
  IF p_actor IS NULL OR p_chat IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT created_at INTO v_created FROM cloud_ask.conversations
    WHERE chat_id = p_chat AND actor = p_actor;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT COALESCE(jsonb_agg(
      jsonb_build_object('id', x.row_id, 'seq', x.seq, 'role', x.role, 'content', x.content)
      || CASE WHEN x.role = 'assistant' AND x.intent_id IS NOT NULL THEN
           jsonb_build_object('interactive_intent_id', x.intent_id,
             'interactive_terminal_state', 'FINAL')
         ELSE '{}'::jsonb END
      ORDER BY x.id), '[]'::jsonb)
    INTO v_messages
    FROM (
      SELECT m.id, m.row_id, m.role, m.content, m.intent_id,
        ROW_NUMBER() OVER (ORDER BY m.id)::integer AS seq
      FROM cloud_ask.messages m
      WHERE m.chat_id = p_chat AND m.actor = p_actor
    ) x;
  RETURN jsonb_build_object('chatId', p_chat,
    'created', (extract(epoch FROM v_created) * 1000)::bigint,
    'messages', v_messages);
END
$wire$;

REVOKE ALL ON FUNCTION cloud_ask.claim_operation_v1(uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION cloud_ask.read_history_v1(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION cloud_ask.record_turn_v1(uuid, uuid, uuid, uuid, text, text, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION cloud_ask.hold_reply_v1(uuid, uuid, uuid, jsonb, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION cloud_ask.list_conversations_v1(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION cloud_ask.read_conversation_v1(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION cloud_ask.read_conversation_wire_v1(uuid, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION cloud_ask.claim_operation_v1(uuid, uuid, uuid) TO paige_cloud_account_runtime;
GRANT EXECUTE ON FUNCTION cloud_ask.read_history_v1(uuid, uuid) TO paige_cloud_account_runtime;
GRANT EXECUTE ON FUNCTION cloud_ask.record_turn_v1(uuid, uuid, uuid, uuid, text, text, text, jsonb) TO paige_cloud_account_runtime;
GRANT EXECUTE ON FUNCTION cloud_ask.hold_reply_v1(uuid, uuid, uuid, jsonb, jsonb) TO paige_cloud_account_runtime;
GRANT EXECUTE ON FUNCTION cloud_ask.list_conversations_v1(uuid) TO paige_cloud_account_runtime;
GRANT EXECUTE ON FUNCTION cloud_ask.read_conversation_v1(uuid, uuid) TO paige_cloud_account_runtime;
GRANT EXECUTE ON FUNCTION cloud_ask.read_conversation_wire_v1(uuid, uuid) TO paige_cloud_account_runtime;

DO $ask_acl$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'cloud_ask'
      AND c.relkind IN ('r', 'S')
      AND has_table_privilege('paige_cloud_account_runtime', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'cloud_ask' AND NOT p.prosecdef
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'cloud_ask' AND p.prosecdef
      AND has_function_privilege('public', p.oid, 'EXECUTE')
  ) OR NOT has_function_privilege('paige_cloud_account_runtime',
      to_regprocedure('cloud_ask.read_conversation_wire_v1(uuid, uuid)'), 'EXECUTE') THEN
    RAISE EXCEPTION 'Ask conversation storage requires owner-only tables and granted definer functions';
  END IF;
END
$ask_acl$;

COMMIT;
