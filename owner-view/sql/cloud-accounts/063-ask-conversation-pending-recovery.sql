BEGIN;

-- Pending operation recovery for the shared Ask conversation store.
--
-- 062 was applied to staging with claim_operation_v1 returning a non-replayable
-- prior receipt for an operation that was claimed but had not yet accepted its
-- turn. A crash or retry in that window would leave the idempotency key stuck
-- on 503 forever. This additive revision makes a still-pending operation (same
-- actor and chat, no turn accepted yet) reclaimable as "fresh"; accept_turn_v1
-- continues to serialize the first accepted turn id, so only one turn can win
-- and only one worker is dispatched. Saved/accepted/held operations keep their
-- 062 replay semantics. Checksum of 062 is preserved.
CREATE OR REPLACE FUNCTION cloud_ask.claim_operation_v1(p_key uuid, p_actor uuid, p_chat uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $claim063$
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
  IF v_state = 'pending' AND v_turn_id IS NULL
      AND (v_chat_id IS NULL OR v_chat_id = p_chat) THEN
    RETURN to_jsonb('fresh'::text);
  END IF;
  RETURN jsonb_build_object('state', 'prior', 'saved', false, 'turn', NULL, 'response', NULL);
END
$claim063$;

REVOKE ALL ON FUNCTION cloud_ask.claim_operation_v1(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cloud_ask.claim_operation_v1(uuid, uuid, uuid) TO paige_cloud_account_runtime;

DO $ask_claim_acl$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'cloud_ask' AND p.proname = 'claim_operation_v1' AND NOT p.prosecdef
  ) OR has_function_privilege('public',
      to_regprocedure('cloud_ask.claim_operation_v1(uuid, uuid, uuid)'), 'EXECUTE')
    OR NOT has_function_privilege('paige_cloud_account_runtime',
      to_regprocedure('cloud_ask.claim_operation_v1(uuid, uuid, uuid)'), 'EXECUTE') THEN
    RAISE EXCEPTION 'Ask claim recovery requires an owner-only granted definer function';
  END IF;
END
$ask_claim_acl$;

COMMIT;
