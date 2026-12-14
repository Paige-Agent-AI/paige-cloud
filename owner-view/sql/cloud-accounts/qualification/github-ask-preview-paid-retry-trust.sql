-- Install in the same migration as the confined Accounts retry authorizations.
BEGIN;

DO $evidence_gate$
DECLARE
  publisher text:=pg_get_functiondef('paige_trust.publish_cloud_github_build_once_v1(uuid,uuid,jsonb,jsonb,text,timestamptz)'::regprocedure);
  decision text:=pg_get_functiondef('paige_trust.lock_cloud_github_deployment_decision_v1(uuid,jsonb)'::regprocedure);
  current_decision text:=pg_get_functiondef('paige_trust.is_current_github_build_once_v1(uuid,uuid,uuid,jsonb)'::regprocedure);
  publication_gate text:=$p$  IF snapshot IS NULL OR snapshot IS DISTINCT FROM _approved_snapshot OR _deadline<=clock_timestamp()$p$;
  once_family text:=$d$      OR (d.decision_family='github-preview-build-once.v1' AND d.operation_id=_operation
          AND d.projection=_claim-ARRAY['grantId','grantGeneration']))$d$;
  current_gate text:=$c$    AND d.projection=_claim-ARRAY['grantId','grantGeneration'] AND d.authority->>'generation'=_claim->>'grantGeneration'$c$;
BEGIN
  IF current_user<>'paige_cloud_trust_owner' OR pg_is_in_recovery()
    OR has_function_privilege('cloud_accounts.matches_github_build_approval_evidence_v1(uuid,jsonb,text)','EXECUTE') IS DISTINCT FROM true
    OR (length(publisher)-length(replace(publisher,publication_gate,'')))<>length(publication_gate)
    OR (length(decision)-length(replace(decision,once_family,'')))<>length(once_family)
    OR (length(current_decision)-length(replace(current_decision,current_gate,'')))<>length(current_gate)
  THEN RAISE EXCEPTION 'Original Trust approval evidence gates differ'; END IF;

  EXECUTE replace(publisher,publication_gate,publication_gate||$p$
    OR cloud_accounts.matches_github_build_approval_evidence_v1(_operation,_claim,_evidence) IS DISTINCT FROM true$p$);
  EXECUTE replace(decision,once_family,$d$      OR (d.decision_family='github-preview-build-once.v1' AND d.operation_id=_operation
          AND d.projection=_claim-ARRAY['grantId','grantGeneration']
          AND cloud_accounts.matches_github_build_approval_evidence_v1(
            _operation,_claim,d.authority->>'approvalEvidenceSha256')))$d$);
  EXECUTE replace(current_decision,current_gate,current_gate||$c$
    AND cloud_accounts.matches_github_build_approval_evidence_v1(
      _operation,_claim,d.authority->>'approvalEvidenceSha256')$c$);
END
$evidence_gate$;

COMMIT;
