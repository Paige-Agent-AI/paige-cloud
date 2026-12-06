-- Install in the original Trust schema on the same writer as Accounts and Work.
-- The secured Trust publisher validates the approval and original source evidence.
-- This migration deliberately grants no runtime or publisher access.
BEGIN;

CREATE SCHEMA IF NOT EXISTS paige_trust;

CREATE TABLE paige_trust.cloud_source_dispatch_decisions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  requester_id uuid NOT NULL,
  sponsor_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  projection jsonb,
  authority jsonb,
  valid_until timestamptz CHECK (isfinite(valid_until)),
  withdrawn_at timestamptz,
  CHECK (
    (projection IS NOT NULL AND authority IS NOT NULL AND valid_until IS NOT NULL)
    OR (withdrawn_at IS NOT NULL AND projection IS NULL AND authority IS NULL AND valid_until IS NULL)
  ),
  UNIQUE (tenant_id, operation_id)
);

CREATE FUNCTION paige_trust.publish_cloud_source_dispatch_decision_v1(
  decision_id uuid, tenant uuid, requester uuid, sponsor uuid, operation uuid,
  intent_sha256 text, evidence_sha256 text, destination jsonb, approved_authority jsonb, deadline timestamptz
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  current_authority jsonb;
  approved_projection jsonb;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' OR pg_is_in_recovery()
    OR decision_id IS NULL OR tenant IS NULL OR requester IS NULL OR sponsor IS NULL OR operation IS NULL
    OR (intent_sha256 ~ '^[a-f0-9]{64}$') IS DISTINCT FROM true
    OR (evidence_sha256 ~ '^[a-f0-9]{64}$') IS DISTINCT FROM true
    OR jsonb_typeof(approved_authority) IS DISTINCT FROM 'object'
    OR (isfinite(deadline) AND deadline > clock_timestamp()) IS DISTINCT FROM true THEN
    RETURN false;
  END IF;

  -- Match the same Accounts-to-Trust lock order used by the Work marker.
  current_authority := cloud_accounts.lock_source_work_identity_v1(tenant, requester, sponsor, destination);
  IF current_authority IS DISTINCT FROM approved_authority OR deadline <= clock_timestamp() THEN
    RETURN false;
  END IF;
  approved_projection := jsonb_build_object(
    'approvalDecisionId', decision_id, 'sourceIntentSha256', intent_sha256,
    'evidenceSha256', evidence_sha256, 'destination', destination);

  INSERT INTO paige_trust.cloud_source_dispatch_decisions
    (id, tenant_id, requester_id, sponsor_id, operation_id, projection, authority, valid_until)
  VALUES (decision_id, tenant, requester, sponsor, operation, approved_projection, current_authority, deadline)
  ON CONFLICT DO NOTHING;
  IF FOUND AND deadline <= clock_timestamp() THEN
    RAISE EXCEPTION 'Cloud source decision expired before publication';
  END IF;

  -- An identical retry can observe its original result. A replacement, revoked
  -- decision, or approval whose generation changed can never revive this work.
  PERFORM 1 FROM paige_trust.cloud_source_dispatch_decisions AS d
  WHERE (d.id, d.tenant_id, d.requester_id, d.sponsor_id, d.operation_id)
      = (decision_id, tenant, requester, sponsor, operation)
    AND d.projection = approved_projection AND d.authority = current_authority
    AND d.valid_until = deadline AND d.valid_until > clock_timestamp() AND d.withdrawn_at IS NULL
  FOR SHARE;
  RETURN FOUND AND deadline > clock_timestamp();
END
$$;

CREATE FUNCTION paige_trust.withdraw_cloud_source_dispatch_decision_v1(
  decision_id uuid, tenant uuid, requester uuid, sponsor uuid, operation uuid
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' OR pg_is_in_recovery()
    OR decision_id IS NULL OR tenant IS NULL OR requester IS NULL OR sponsor IS NULL OR operation IS NULL THEN
    RETURN false;
  END IF;
  -- A committed withdrawal must fence an independently approved publication still in transit.
  INSERT INTO paige_trust.cloud_source_dispatch_decisions
    (id, tenant_id, requester_id, sponsor_id, operation_id, withdrawn_at)
  VALUES (decision_id, tenant, requester, sponsor, operation, clock_timestamp())
  ON CONFLICT DO NOTHING;
  IF FOUND THEN RETURN true; END IF;

  UPDATE paige_trust.cloud_source_dispatch_decisions AS d
  SET withdrawn_at = coalesce(d.withdrawn_at, clock_timestamp())
  WHERE (d.id, d.tenant_id, d.requester_id, d.sponsor_id, d.operation_id)
      = (decision_id, tenant, requester, sponsor, operation);
  RETURN FOUND;
END
$$;

CREATE FUNCTION paige_trust.lock_cloud_source_dispatch_decision_v1(
  tenant uuid, requester uuid, sponsor uuid, operation uuid,
  work_id uuid, work_version bigint, work_attempt integer, requested_projection jsonb, current_authority jsonb
) RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  deadline timestamptz;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' OR pg_is_in_recovery()
    OR work_id IS NULL OR coalesce(work_version, 0) < 1 OR coalesce(work_attempt, 0) < 1
    OR (requested_projection->>'approvalDecisionId' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$')
      IS DISTINCT FROM true THEN
    RETURN NULL;
  END IF;

  -- The original Work marker independently locks and verifies the exact Work,
  -- its version and attempt before calling this guard through Accounts.
  SELECT d.valid_until INTO deadline
  FROM paige_trust.cloud_source_dispatch_decisions AS d
  WHERE (d.id, d.tenant_id, d.requester_id, d.sponsor_id, d.operation_id)
      = ((requested_projection->>'approvalDecisionId')::uuid, tenant, requester, sponsor, operation)
    AND d.projection = requested_projection AND d.authority = current_authority AND d.withdrawn_at IS NULL
  FOR SHARE;
  IF (deadline > clock_timestamp()) IS DISTINCT FROM true THEN RETURN NULL; END IF;
  RETURN deadline;
END
$$;

REVOKE ALL ON TABLE paige_trust.cloud_source_dispatch_decisions
  FROM PUBLIC, paige_cloud_account_runtime;
REVOKE ALL ON FUNCTION
  paige_trust.publish_cloud_source_dispatch_decision_v1(uuid, uuid, uuid, uuid, uuid, text, text, jsonb, jsonb, timestamptz),
  paige_trust.withdraw_cloud_source_dispatch_decision_v1(uuid, uuid, uuid, uuid, uuid),
  paige_trust.lock_cloud_source_dispatch_decision_v1(uuid, uuid, uuid, uuid, uuid, bigint, integer, jsonb, jsonb)
  FROM PUBLIC, paige_cloud_account_runtime;

-- Reused creator defaults must not expose the newly installed authority.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_namespace AS n WHERE n.nspname = 'paige_trust' AND n.nspowner = current_user::regrole
  ) OR EXISTS (
    SELECT FROM pg_namespace AS n, LATERAL aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) AS a
    WHERE n.nspname = 'paige_trust' AND a.grantee <> n.nspowner
      AND (a.privilege_type = 'CREATE' OR a.is_grantable)
  ) OR EXISTS (
    SELECT FROM pg_class AS t, LATERAL aclexplode(coalesce(t.relacl, acldefault('r', t.relowner))) AS a
    WHERE t.oid = 'paige_trust.cloud_source_dispatch_decisions'::regclass AND a.grantee <> t.relowner
  ) OR EXISTS (
    SELECT FROM pg_proc AS p, LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) AS a
    WHERE p.oid IN (
      'paige_trust.publish_cloud_source_dispatch_decision_v1(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,timestamptz)'::regprocedure,
      'paige_trust.withdraw_cloud_source_dispatch_decision_v1(uuid,uuid,uuid,uuid,uuid)'::regprocedure,
      'paige_trust.lock_cloud_source_dispatch_decision_v1(uuid,uuid,uuid,uuid,uuid,bigint,integer,jsonb,jsonb)'::regprocedure
    ) AND a.grantee <> p.proowner
  ) THEN
    RAISE EXCEPTION 'Unexpected authority grants on new Cloud Trust source objects';
  END IF;
END
$$;

COMMIT;
