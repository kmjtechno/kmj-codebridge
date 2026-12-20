-- Only for the disposable cluster; original 001 fixtures run first.
BEGIN;
INSERT INTO codebridge_control.execution_scope
    (tenant_id, device_id, project_id, enabled, max_active_jobs)
VALUES
    ('aggregate-a', 'pc-a', 'p1', true, 4),
    ('aggregate-a', 'pc-a', 'p2', true, 4),
    ('aggregate-a', 'pc-b', 'p1', true, 4),
    ('aggregate-b', 'pc-a', 'p1', true, 4);
INSERT INTO codebridge_control.tenant_capacity (tenant_id, enabled, max_active_jobs)
VALUES ('aggregate-a', true, 2), ('aggregate-b', true, 1);
INSERT INTO codebridge_control.device_capacity (tenant_id, device_id, enabled, max_active_jobs)
VALUES ('aggregate-a', 'pc-a', true, 1), ('aggregate-a', 'pc-b', false, 2),
       ('aggregate-b', 'pc-a', true, 1);

DO $$
DECLARE
    j1 uuid := '00000000-0000-4000-8000-000000000101';
    j2 uuid := '00000000-0000-4000-8000-000000000102';
    j3 uuid := '00000000-0000-4000-8000-000000000103';
    j4 uuid := '00000000-0000-4000-8000-000000000104';
    j5 uuid := '00000000-0000-4000-8000-000000000105';
    l1 uuid := '00000000-0000-4000-8000-000000000111';
    l2 uuid := '00000000-0000-4000-8000-000000000112';
    l3 uuid := '00000000-0000-4000-8000-000000000113';
    l4 uuid := '00000000-0000-4000-8000-000000000114';
    l5 uuid := '00000000-0000-4000-8000-000000000115';
    fp text := repeat('a',64);
    sha text := repeat('b',40);
    receipt text := repeat('c',64);
BEGIN
    -- Existing 001 scopes must not inherit new aggregate authorization.
    BEGIN
        PERFORM codebridge_control.claim_job('race-tenant','race-device','race-project',l1);
        RAISE EXCEPTION 'LEGACY_PARENT_BYPASS';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'TENANT_CAPACITY_NOT_ENROLLED' THEN RAISE; END IF;
    END;
    PERFORM codebridge_control.enqueue_job(j1,'aggregate-a','pc-a','p1','r1',fp,sha,50::smallint);
    PERFORM codebridge_control.enqueue_job(j2,'aggregate-a','pc-a','p2','r2',fp,sha,50::smallint);
    PERFORM codebridge_control.enqueue_job(j3,'aggregate-a','pc-b','p1','r3',fp,sha,50::smallint);
    PERFORM codebridge_control.enqueue_job(j4,'aggregate-b','pc-a','p1','r4',fp,sha,50::smallint);
    PERFORM codebridge_control.enqueue_job(j5,'aggregate-a','pc-b','p1','r5',fp,sha,50::smallint);
    BEGIN
        PERFORM codebridge_control.claim_job('aggregate-a','pc-b','p1',l3);
        RAISE EXCEPTION 'DISABLED_DEVICE_BYPASS';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'DEVICE_CAPACITY_NOT_ENROLLED' THEN RAISE; END IF;
    END;
    IF (SELECT job_id FROM codebridge_control.claim_job('aggregate-a','pc-a','p1',l1))
      IS DISTINCT FROM j1 THEN RAISE EXCEPTION 'FIRST_CLAIM_FAILED'; END IF;
    IF EXISTS (SELECT 1 FROM codebridge_control.claim_job('aggregate-a','pc-a','p2',l2))
      THEN RAISE EXCEPTION 'DEVICE_AGGREGATE_EXCEEDED'; END IF;
    UPDATE codebridge_control.device_capacity SET enabled=true
      WHERE tenant_id='aggregate-a' AND device_id='pc-b';
    IF (SELECT job_id FROM codebridge_control.claim_job('aggregate-a','pc-b','p1',l3))
      IS DISTINCT FROM j3 THEN RAISE EXCEPTION 'SECOND_DEVICE_CLAIM_FAILED'; END IF;
    IF EXISTS (SELECT 1 FROM codebridge_control.claim_job('aggregate-a','pc-b','p1',l5))
      THEN RAISE EXCEPTION 'TENANT_AGGREGATE_EXCEEDED'; END IF;
    IF (SELECT job_id FROM codebridge_control.claim_job('aggregate-b','pc-a','p1',l4))
      IS DISTINCT FROM j4 THEN RAISE EXCEPTION 'CROSS_TENANT_CAPACITY_LEAK'; END IF;

    UPDATE codebridge_control.device_capacity SET enabled=false
      WHERE tenant_id='aggregate-a' AND device_id='pc-a';
    IF codebridge_control.renew_lease('aggregate-a','pc-a','p1',j1,l1,1)
      THEN RAISE EXCEPTION 'DISABLED_DEVICE_RENEWED'; END IF;
    IF EXISTS (SELECT 1 FROM codebridge_control.claim_job('aggregate-a','pc-b','p1',l5))
      THEN RAISE EXCEPTION 'DISABLED_SCOPE_LEASE_NOT_COUNTED'; END IF;
    -- Exact terminal acknowledgement may release already-executed capacity.
    IF NOT codebridge_control.finish_job('aggregate-a','pc-a','p1',j1,l1,1,'succeeded',receipt)
      THEN RAISE EXCEPTION 'EXACT_RECEIPT_LOST'; END IF;
    IF (SELECT job_id FROM codebridge_control.claim_job('aggregate-a','pc-b','p1',l5))
      IS DISTINCT FROM j5 THEN RAISE EXCEPTION 'CAPACITY_NOT_RELEASED'; END IF;
    UPDATE codebridge_control.job SET lease_expires_at=clock_timestamp()-interval '1 second'
      WHERE job_id=j3;
    PERFORM codebridge_control.quarantine_expired(256);
    IF (SELECT state FROM codebridge_control.job WHERE job_id=j3)
      IS DISTINCT FROM 'needs_reconcile' THEN RAISE EXCEPTION 'QUARANTINE_FAILED'; END IF;
    UPDATE codebridge_control.device_capacity SET enabled=true
      WHERE tenant_id='aggregate-a' AND device_id='pc-a';
    IF EXISTS (SELECT 1 FROM codebridge_control.claim_job('aggregate-a','pc-a','p2',l2))
      THEN RAISE EXCEPTION 'QUARANTINE_NOT_COUNTED'; END IF;
    UPDATE codebridge_control.tenant_capacity SET enabled=false WHERE tenant_id='aggregate-a';
    IF codebridge_control.renew_lease('aggregate-a','pc-b','p1',j5,l5,1)
      THEN RAISE EXCEPTION 'DISABLED_TENANT_RENEWED'; END IF;
    BEGIN
        PERFORM codebridge_control.claim_job('aggregate-a','pc-a','p2',l2);
        RAISE EXCEPTION 'DISABLED_TENANT_BYPASS';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'TENANT_CAPACITY_NOT_ENROLLED' THEN RAISE; END IF;
    END;
END;
$$;
ROLLBACK;
SELECT 'POSTGRES_AGGREGATE_CAPACITY_CONTRACT_PASS' AS result;
