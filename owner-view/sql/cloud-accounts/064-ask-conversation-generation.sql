BEGIN;

-- Exactly-once generation claiming and the corrected streaming receipt for the
-- shared Ask PAIGE Conversation store.
--
-- Ask's authoritative adapter verifier (ask-paige 05bb594 / 25ee31d,
-- website/inference/store.mjs verifyConversationAdapter) needs two things the
-- 062/063 lineage does not yet provide, and it must be added FORWARD so the
-- already-applied staging checksums of 062 and 063 are never rewritten:
--   * claim_operation_v1 must replay an accepted-but-unsaved turn as the
--     ORIGINAL receipt flagged generating:true (never saved:true), so a retry
--     while the worker runs keeps its key, turn id, chat id and the accepted
--     user text and the browser keeps its EventSource cursor;
--   * claim_generation_v1 gives an atomic accepted -> generating transition so
--     concurrent or sequential worker redelivery never re-infers, and it
--     distinguishes a retryable pre-execution loss (fresh takeover once the
--     lease expires) from an uncertain provider outcome (a delta was already
--     published).
-- Saved, held and still-pending-reclaimable receipts keep their 062/063 meaning.
-- Every table stays owner-only and every function stays SECURITY DEFINER with
-- execute granted only to paige_cloud_account_runtime.

ALTER TABLE cloud_ask.operations ADD COLUMN IF NOT EXISTS gen_state text;
ALTER TABLE cloud_ask.operations ADD COLUMN IF NOT EXISTS gen_progress boolean NOT NULL DEFAULT false;
ALTER TABLE cloud_ask.operations ADD COLUMN IF NOT EXISTS gen_lease timestamptz;

-- Corrected streaming claim. An accepted turn that has not been saved replays
-- the original receipt as generating:true; a saved or held receipt is unchanged;
-- a still-pending, never-accepted operation stays reclaimable as fresh.
CREATE OR REPLACE FUNCTION cloud_ask.claim_operation_v1(p_key uuid, p_actor uuid, p_chat uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $claim064$
DECLARE
  v_inserted integer;
  v_actor uuid;
  v_state text;
  v_response jsonb;
  v_chat_id uuid;
  v_turn_id uuid;
  v_user text;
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
    SELECT content INTO v_user FROM cloud_ask.messages
      WHERE chat_id = COALESCE(v_chat_id, p_chat) AND actor = p_actor
        AND role = 'user' AND intent_id = v_turn_id
      LIMIT 1;
    RETURN jsonb_build_object('state', 'prior', 'saved', false, 'generating', true,
      'turnId', v_turn_id, 'chatId', COALESCE(v_chat_id, p_chat), 'user', COALESCE(v_user, ''),
      'response', jsonb_build_object('turnId', v_turn_id, 'chatId', COALESCE(v_chat_id, p_chat)));
  END IF;
  -- A claim that has not yet accepted its turn replays as a prior with no turn
  -- so the handler re-derives the same deterministic turn and calls acceptTurn
  -- idempotently. It must NOT report fresh again, which would let a retried
  -- unaccepted send look like brand-new work (Ask verifyConversationAdapter
  -- requires "prior on replay"). This is the same shape as the final return.
  RETURN jsonb_build_object('state', 'prior', 'saved', false, 'turn', NULL, 'response', NULL);
END
$claim064$;

-- Atomic accepted -> generating transition. Returns
--   unavailable (turn not accepted for this identity),
--   conflict    (foreign actor),
--   already     (saved, or an active worker lease with no published output),
--   uncertain   (a delta was published: never silently regenerate),
--   fresh       (first claim, or a pre-execution takeover after lease expiry).
CREATE OR REPLACE FUNCTION cloud_ask.claim_generation_v1(p_turn uuid, p_actor uuid)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $gen064$
DECLARE
  v_key uuid;
  v_actor uuid;
  v_state text;
  v_gen_state text;
  v_progress boolean;
  v_lease timestamptz;
  v_now timestamptz := clock_timestamp();
BEGIN
  IF p_turn IS NULL OR p_actor IS NULL THEN
    RETURN 'unavailable';
  END IF;
  SELECT idempotency_key, actor, state, gen_state, gen_progress, gen_lease
    INTO v_key, v_actor, v_state, v_gen_state, v_progress, v_lease
    FROM cloud_ask.operations WHERE turn_id = p_turn FOR UPDATE;
  IF NOT FOUND OR v_state NOT IN ('accepted', 'saved') THEN
    RETURN 'unavailable';
  END IF;
  IF v_actor IS DISTINCT FROM p_actor THEN
    RETURN 'conflict';
  END IF;
  IF v_state = 'saved' OR v_gen_state = 'saved' THEN
    RETURN 'already';
  END IF;
  IF v_gen_state = 'generating' AND v_progress = true THEN
    RETURN 'uncertain';
  END IF;
  IF v_gen_state = 'generating' AND v_lease IS NOT NULL AND v_lease > v_now THEN
    RETURN 'already';
  END IF;
  UPDATE cloud_ask.operations
    SET gen_state = 'generating', gen_progress = false,
        gen_lease = v_now + interval '30 seconds', updated_at = clock_timestamp()
    WHERE idempotency_key = v_key;
  RETURN 'fresh';
END
$gen064$;

-- A published delta proves the provider started: refresh the lease and record
-- progress so a later redelivery resolves uncertain, never a silent regenerate.
CREATE OR REPLACE FUNCTION cloud_ask.append_event_v1(
  p_name text, p_data jsonb, p_chat uuid, p_turn uuid
) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $append064$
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
  UPDATE cloud_ask.operations
    SET gen_progress = true, gen_lease = clock_timestamp() + interval '30 seconds'
    WHERE turn_id = p_turn AND gen_state = 'generating';
  RETURN v_seq;
END
$append064$;

-- Saving a turn is terminal for generation: a later claim is always already.
CREATE OR REPLACE FUNCTION cloud_ask.record_turn_stream_v1(
  p_turn uuid, p_key uuid, p_actor uuid, p_chat uuid,
  p_user text, p_assistant text, p_served text, p_usage jsonb, p_row uuid
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $stream064$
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
    SET state = 'saved', gen_state = 'saved', turn_id = COALESCE(turn_id, p_turn),
        response = v_response, updated_at = clock_timestamp()
    WHERE idempotency_key = p_key;
  DELETE FROM cloud_ask.held_replies WHERE idempotency_key = p_key;
  RETURN true;
END
$stream064$;

REVOKE ALL ON FUNCTION cloud_ask.claim_operation_v1(uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION cloud_ask.claim_generation_v1(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION cloud_ask.append_event_v1(text, jsonb, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION cloud_ask.record_turn_stream_v1(uuid, uuid, uuid, uuid, text, text, text, jsonb, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION cloud_ask.claim_operation_v1(uuid, uuid, uuid) TO paige_cloud_account_runtime;
GRANT EXECUTE ON FUNCTION cloud_ask.claim_generation_v1(uuid, uuid) TO paige_cloud_account_runtime;
GRANT EXECUTE ON FUNCTION cloud_ask.append_event_v1(text, jsonb, uuid, uuid) TO paige_cloud_account_runtime;
GRANT EXECUTE ON FUNCTION cloud_ask.record_turn_stream_v1(uuid, uuid, uuid, uuid, text, text, text, jsonb, uuid) TO paige_cloud_account_runtime;

DO $ask_generation_acl$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'cloud_ask' AND p.proname IN ('claim_operation_v1', 'claim_generation_v1',
      'append_event_v1', 'record_turn_stream_v1') AND NOT p.prosecdef
  ) OR has_function_privilege('public',
      to_regprocedure('cloud_ask.claim_generation_v1(uuid, uuid)'), 'EXECUTE')
    OR NOT has_function_privilege('paige_cloud_account_runtime',
      to_regprocedure('cloud_ask.claim_generation_v1(uuid, uuid)'), 'EXECUTE')
    OR NOT has_function_privilege('paige_cloud_account_runtime',
      to_regprocedure('cloud_ask.claim_operation_v1(uuid, uuid, uuid)'), 'EXECUTE')
    OR has_table_privilege('paige_cloud_account_runtime',
      to_regclass('cloud_ask.operations'), 'INSERT, UPDATE') THEN
    RAISE EXCEPTION 'Ask generation claiming requires owner-only granted definer functions';
  END IF;
END
$ask_generation_acl$;

COMMIT;
