-- Owner-approved enrollment of the two commissioned PAIGE reviewer seats for
-- Ask PAIGE production. The seats are identified by the internal actor UUIDs
-- assigned to the immutable IAM role IDs; the per-run protected workflow
-- approval remains a separate GitHub control.
DO $seats$
DECLARE
  seat_until timestamptz := '2027-03-14T00:00:00Z';
BEGIN
  IF current_user<>'paige_cloud_trust_owner' OR pg_is_in_recovery()
    OR current_setting('transaction_isolation')<>'read committed'
    OR seat_until<=clock_timestamp() OR seat_until>clock_timestamp()+interval '90 days'
    OR EXISTS (SELECT FROM paige_trust.github_production_reviewer_grants g
      WHERE (g.tenant_id,g.project_id,g.application_id)=
        ('e5e8967a-215f-4716-8daa-3b6346e08c0d','ask-paige','ask-paige') AND g.withdrawn_at IS NULL)
    OR EXISTS (SELECT FROM paige_trust.github_production_reviewer_grants g
      WHERE g.withdrawn_at IS NULL AND (g.reviewer_actor IN
        ('9f22dc06-6073-5234-871e-b244d6481381','5fba92c7-b026-5f0d-9505-248863ad8621')
        OR g.reviewer_role_id IN ('AROA5KD33UEOSMX4IBDG5','AROA5KD33UEO4J2CZIXKF')))
  THEN RAISE EXCEPTION 'Reviewer seats require the Owner-approved empty preimage'; END IF;

  INSERT INTO paige_trust.github_production_reviewer_grants
    (id,tenant_id,project_id,application_id,reviewer_class,reviewer_actor,reviewer_role_id,valid_until)
  VALUES
    ('c3068706-bcfd-5749-8453-d6ebc999bfe4','e5e8967a-215f-4716-8daa-3b6346e08c0d','ask-paige','ask-paige',
      'coder','9f22dc06-6073-5234-871e-b244d6481381','AROA5KD33UEOSMX4IBDG5',seat_until),
    ('8e19f5b5-bf74-5cb4-b79a-aad850c08fbb','e5e8967a-215f-4716-8daa-3b6346e08c0d','ask-paige','ask-paige',
      'ria','5fba92c7-b026-5f0d-9505-248863ad8621','AROA5KD33UEO4J2CZIXKF',seat_until);

  IF (SELECT count(*) FROM paige_trust.github_production_reviewer_grants g
      WHERE (g.tenant_id,g.project_id,g.application_id)=
        ('e5e8967a-215f-4716-8daa-3b6346e08c0d','ask-paige','ask-paige')
        AND g.withdrawn_at IS NULL AND g.valid_until=seat_until)<>2
  THEN RAISE EXCEPTION 'Reviewer seats were not recorded exactly'; END IF;
END
$seats$;
