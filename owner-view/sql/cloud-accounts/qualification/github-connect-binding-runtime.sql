BEGIN;

DO $preimage$
DECLARE
  owner_role oid := 'paige_cloud_accounts_owner'::regrole;
  runtime_role oid := 'paige_cloud_github_connect_approval_runtime'::regrole;
  native_effect oid := 'cloud_accounts.record_approved_github_connect_v1(uuid,uuid,uuid,text,text,text,uuid,uuid,text,text,text,text,text,uuid,text,timestamptz)'::regprocedure;
  native_receipt oid := 'cloud_accounts.read_github_current_binding_receipt_v1(uuid,uuid,text,text,text)'::regprocedure;
BEGIN
  IF current_database()<>'paige_cloud' OR pg_is_in_recovery()
    OR current_user<>'paige_cloud_accounts_owner' OR session_user<>'cloud_migration_admin'
    OR NOT EXISTS (SELECT FROM pg_namespace WHERE nspname='cloud_accounts' AND nspowner=owner_role)
    OR NOT EXISTS (SELECT FROM pg_roles WHERE oid=owner_role AND NOT (rolcanlogin OR rolsuper OR rolbypassrls))
    OR NOT EXISTS (SELECT FROM pg_roles WHERE oid=runtime_role AND rolcanlogin
      AND NOT (rolinherit OR rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls))
    OR (SELECT count(*) FROM pg_proc WHERE oid IN (native_effect,native_receipt)
      AND proowner=owner_role AND proacl=ARRAY[makeaclitem(owner_role,owner_role,'EXECUTE',false)]
      AND NOT proretset AND prorettype='jsonb'::regtype AND proconfig=ARRAY['search_path=pg_catalog, pg_temp'])<>2
    OR NOT EXISTS (SELECT FROM pg_proc WHERE oid=native_effect AND NOT prosecdef AND provolatile='v'
      AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='ff33ae9801ff80606f8f7dcd359c2d428f364ddd21cf9c501c197d82fff2d057')
    OR NOT EXISTS (SELECT FROM pg_proc WHERE oid=native_receipt AND prosecdef AND provolatile='s'
      AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='b497643d05064c25e9365e11cce4dfa2874536ab691cec66360717a546c65786')
  THEN RAISE EXCEPTION 'Expected original protected GitHub Connect writer and receipt'; END IF;
END
$preimage$;

CREATE FUNCTION cloud_accounts.read_reviewed_github_connect_operation_v1(
  _operation uuid, _actor uuid, _org uuid, _project text, _app text, _environment text,
  _approval uuid, _evidence text, _repository_id text, _ref text, _commit text
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $receipt$
DECLARE
  receipt jsonb;
BEGIN
  IF session_user<>'paige_cloud_github_connect_approval_runtime' THEN RETURN NULL; END IF;
  receipt := cloud_accounts.read_github_current_binding_receipt_v1(_actor,_org,_project,_app,_environment);
  IF (receipt->>'operationId',receipt->>'repositoryId',receipt->>'ref')
      IS DISTINCT FROM (_operation::text,_repository_id,_ref)
    OR NOT EXISTS (SELECT FROM cloud_accounts.repository_binding_operations r
      WHERE r.id=_operation AND r.authorization_receipt=_approval AND r.evidence_sha256=_evidence
        AND r.intent->>'reviewedCommit'=_commit)
  THEN RETURN NULL; END IF;
  RETURN receipt;
END
$receipt$;

CREATE FUNCTION cloud_accounts.apply_reviewed_github_connect_operation_v1(
  _operation uuid, _actor uuid, _org uuid, _project text, _app text, _environment text,
  _expected_binding uuid, _approval uuid, _evidence text, _repository_id text, _repository text,
  _ref text, _commit text, _consent uuid, _installation text, _provider_until timestamptz
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $apply$
DECLARE
  now_at_effect timestamptz := clock_timestamp();
  recorded jsonb;
BEGIN
  IF session_user<>'paige_cloud_github_connect_approval_runtime'
    OR isfinite(_provider_until) IS DISTINCT FROM true OR _provider_until<=now_at_effect
    OR _provider_until>now_at_effect+interval '4 seconds' THEN RETURN NULL; END IF;
  recorded := cloud_accounts.record_approved_github_connect_v1(
    _operation,_actor,_org,_project,_app,_environment,_expected_binding,_approval,_evidence,
    _repository_id,_repository,_ref,_commit,_consent,_installation,_provider_until);
  IF recorded ? 'error' THEN RETURN jsonb_build_object('error',recorded->>'error'); END IF;
  RETURN recorded->'connection';
END
$apply$;

REVOKE ALL ON FUNCTION
  cloud_accounts.read_reviewed_github_connect_operation_v1(uuid,uuid,uuid,text,text,text,uuid,text,text,text,text),
  cloud_accounts.apply_reviewed_github_connect_operation_v1(uuid,uuid,uuid,text,text,text,uuid,uuid,text,text,text,text,text,uuid,text,timestamptz)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  cloud_accounts.read_reviewed_github_connect_operation_v1(uuid,uuid,uuid,text,text,text,uuid,text,text,text,text),
  cloud_accounts.apply_reviewed_github_connect_operation_v1(uuid,uuid,uuid,text,text,text,uuid,uuid,text,text,text,text,text,uuid,text,timestamptz)
TO paige_cloud_github_connect_approval_runtime;

DO $confinement$
DECLARE
  owner_role oid := 'paige_cloud_accounts_owner'::regrole;
  runtime_role oid := 'paige_cloud_github_connect_approval_runtime'::regrole;
  operator_role oid := 'cloud_migration_admin'::regrole;
  allowed oid[] := ARRAY[
    'cloud_accounts.read_reviewed_github_connect_operation_v1(uuid,uuid,uuid,text,text,text,uuid,text,text,text,text)'::regprocedure::oid,
    'cloud_accounts.apply_reviewed_github_connect_operation_v1(uuid,uuid,uuid,text,text,text,uuid,uuid,text,text,text,text,text,uuid,text,timestamptz)'::regprocedure::oid
  ];
BEGIN
  IF EXISTS (SELECT FROM pg_proc p JOIN LATERAL aclexplode(p.proacl) acl ON true
      WHERE p.oid=ANY(allowed) AND (p.proowner<>owner_role OR NOT p.prosecdef
        OR acl.grantee NOT IN (owner_role,runtime_role) OR acl.privilege_type<>'EXECUTE'
        OR (acl.grantee=runtime_role AND acl.is_grantable)))
    OR (SELECT count(*) FROM pg_proc p WHERE p.oid=ANY(allowed)
      AND has_schema_privilege(runtime_role,p.pronamespace,'USAGE')
      AND has_function_privilege(runtime_role,p.oid,'EXECUTE'))<>2
    OR EXISTS (SELECT FROM pg_roles login
      JOIN pg_roles reachable ON reachable.oid=login.oid OR pg_has_role(login.oid,reachable.oid,'SET')
      JOIN pg_proc p ON p.oid=ANY(allowed)
      WHERE login.rolcanlogin AND NOT login.rolsuper AND login.oid NOT IN (operator_role,runtime_role)
        AND has_schema_privilege(reachable.oid,p.pronamespace,'USAGE')
        AND has_function_privilege(reachable.oid,p.oid,'EXECUTE'))
  THEN RAISE EXCEPTION 'Reviewed GitHub Connect callable boundary differs'; END IF;
END
$confinement$;
COMMIT;
