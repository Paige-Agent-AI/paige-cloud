BEGIN;

DO $test$
DECLARE
  org constant uuid := '10000000-0000-4000-8000-000000000001';
  other_org constant uuid := '20000000-0000-4000-8000-000000000001';
  actor constant uuid := '10000000-0000-4000-8000-000000000002';
  decision constant uuid := '10000000-0000-4000-8000-000000000003';
  other_decision constant uuid := '20000000-0000-4000-8000-000000000003';
  op constant uuid := '10000000-0000-4000-8000-000000000004';
  revoked_op constant uuid := '10000000-0000-4000-8000-000000000005';
  revoked_decision constant uuid := '10000000-0000-4000-8000-000000000006';
  evidence constant text := repeat('a',64);
  deadline timestamptz := clock_timestamp()+interval '2 minutes';
  scope jsonb := jsonb_build_object(
    'operationId',op,'actor',actor,'organization',org,'project','example','application','cloud','environment','preview',
    'expectedBindingId',NULL,'repositoryId','1234','repository','example/source','ref','refs/heads/review',
    'commit',repeat('a',40),'installationId','99','consentReceiptId','10000000-0000-4000-8000-000000000007',
    'accountsMembershipRevision','10000000-0000-4000-8000-000000000008',
    'accountsProjectGrantRevision','10000000-0000-4000-8000-000000000009');
  other_scope jsonb := scope || jsonb_build_object('organization',other_org);
  pending_scope jsonb := scope || jsonb_build_object('operationId',revoked_op);
BEGIN
  IF has_function_privilege('paige_cloud_account_runtime',
      'paige_trust.publish_cloud_github_connect_decision_v1(uuid,text,jsonb,timestamptz)','EXECUTE')
    OR has_function_privilege('paige_cloud_account_runtime',
      'paige_trust.lock_cloud_github_connect_decision_v1(uuid,text,jsonb)','EXECUTE')
    OR has_function_privilege('paige_cloud_account_runtime',
      'paige_trust.withdraw_cloud_github_connect_decision_v1(uuid,uuid,uuid,uuid)','EXECUTE')
    OR has_function_privilege('paige_cloud_account_runtime',
      'paige_trust.read_cloud_github_connect_decision_v1(uuid,uuid,text,text,text,uuid,text,text)','EXECUTE')
  THEN RAISE EXCEPTION 'Ordinary Accounts runtime has Trust decision authority'; END IF;

  IF paige_trust.lock_cloud_github_connect_decision_v1(decision,evidence,scope) IS NOT NULL
    OR paige_trust.publish_cloud_github_connect_decision_v1(decision,evidence,scope,clock_timestamp())
    OR paige_trust.publish_cloud_github_connect_decision_v1((scope->>'consentReceiptId')::uuid,evidence,scope,deadline)
    OR paige_trust.publish_cloud_github_connect_decision_v1(decision,evidence,scope-'expectedBindingId',deadline)
  THEN RAISE EXCEPTION 'Missing, expired, consent-only or incomplete approval escaped'; END IF;

  IF NOT paige_trust.publish_cloud_github_connect_decision_v1(decision,evidence,scope,deadline)
    OR NOT paige_trust.publish_cloud_github_connect_decision_v1(decision,evidence,scope,deadline)
    OR NOT paige_trust.publish_cloud_github_connect_decision_v1(other_decision,evidence,other_scope,deadline)
    OR paige_trust.publish_cloud_github_connect_decision_v1(revoked_decision,evidence,scope,deadline)
  THEN RAISE EXCEPTION 'Publication must reopen only its original tenant operation and decision'; END IF;

  IF paige_trust.lock_cloud_github_connect_decision_v1(decision,evidence,scope) IS DISTINCT FROM deadline
    OR paige_trust.lock_cloud_github_connect_decision_v1(decision,evidence,other_scope) IS NOT NULL
    OR paige_trust.lock_cloud_github_connect_decision_v1(decision,repeat('b',64),scope) IS NOT NULL
    OR paige_trust.lock_cloud_github_connect_decision_v1(decision,evidence,
      scope || '{"accountsMembershipRevision":"10000000-0000-4000-8000-000000000010"}') IS NOT NULL
    OR paige_trust.lock_cloud_github_connect_decision_v1(decision,evidence,
      scope || '{"ref":"refs/heads/another"}') IS NOT NULL
  THEN RAISE EXCEPTION 'Exact current evidence, tenant, branch and Accounts generation must match'; END IF;

  IF paige_trust.read_cloud_github_connect_decision_v1(actor,org,'example','cloud','preview',op,'1234','refs/heads/review')
    ->>'approvalReceiptId' IS DISTINCT FROM decision::text
    OR paige_trust.read_cloud_github_connect_decision_v1(actor,org,'example','foreign','preview',op,'1234','refs/heads/review')
      IS NOT NULL
    OR paige_trust.read_cloud_github_connect_decision_v1(actor,org,'example','cloud','preview',op,'1235','refs/heads/review')
      IS NOT NULL
  THEN RAISE EXCEPTION 'Interactive approval read must resolve only the exact bound decision'; END IF;

  IF paige_trust.withdraw_cloud_source_dispatch_decision_v1(decision,org,actor,actor,op)
    OR NOT paige_trust.withdraw_cloud_github_connect_decision_v1(decision,org,actor,op)
    OR paige_trust.lock_cloud_github_connect_decision_v1(decision,evidence,scope) IS NOT NULL
    OR paige_trust.read_cloud_github_connect_decision_v1(actor,org,'example','cloud','preview',op,'1234','refs/heads/review')
      IS NOT NULL
    OR paige_trust.publish_cloud_github_connect_decision_v1(decision,evidence,scope,deadline)
    OR paige_trust.lock_cloud_github_connect_decision_v1(other_decision,evidence,other_scope) IS DISTINCT FROM deadline
  THEN RAISE EXCEPTION 'Withdrawal must be family-scoped and leave the other tenant live'; END IF;

  IF NOT paige_trust.withdraw_cloud_github_connect_decision_v1(revoked_decision,org,actor,revoked_op)
    OR paige_trust.publish_cloud_github_connect_decision_v1(revoked_decision,evidence,pending_scope,deadline)
    OR paige_trust.lock_cloud_github_connect_decision_v1(revoked_decision,evidence,pending_scope) IS NOT NULL
  THEN RAISE EXCEPTION 'A late publisher can revive a withdrawn operation'; END IF;
END
$test$;

SELECT 'GitHub Connect Trust authority and withdrawal controls passed';

ROLLBACK;
