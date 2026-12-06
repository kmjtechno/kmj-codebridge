-- Run only inside the disposable database after 001_coordination.sql.
-- This single-session contract test is not a concurrency/restore benchmark.
BEGIN;
INSERT INTO codebridge_control.execution_scope
    (tenant_id, device_id, project_id, enabled)
VALUES
    ('tenant-a', 'pc-a', 'project', true),
    ('tenant-b', 'pc-b', 'project', true),
    ('tenant-a', 'pc-disabled', 'project', false);

DO $$
DECLARE
    job_a uuid := '00000000-0000-4000-8000-000000000001';
    job_b uuid := '00000000-0000-4000-8000-000000000002';
    lease_a uuid := '00000000-0000-4000-8000-000000000003';
    lease_b uuid := '00000000-0000-4000-8000-000000000004';
    job_c uuid := '00000000-0000-4000-8000-000000000005';
    fingerprint text := repeat('a', 64);
    source_sha text := repeat('b', 40);
    receipt text := repeat('c', 64);
    claimed record;
BEGIN
    IF codebridge_control.enqueue_job(
        job_a, 'tenant-a', 'pc-a', 'project',
        'request-1', fingerprint, source_sha, 50::smallint
    ) IS DISTINCT FROM job_a THEN RAISE EXCEPTION 'ENQUEUE_FAILED'; END IF;

    IF codebridge_control.enqueue_job(
        job_b, 'tenant-a', 'pc-a', 'project',
        'request-1', fingerprint, source_sha, 50::smallint
    ) IS DISTINCT FROM job_a THEN RAISE EXCEPTION 'IDEMPOTENCY_FAILED'; END IF;

    BEGIN
        PERFORM codebridge_control.enqueue_job(
            job_b, 'tenant-a', 'pc-a', 'project',
            'request-1', repeat('d', 64), source_sha, 50::smallint
        );
        RAISE EXCEPTION 'CONFLICT_WAS_ACCEPTED';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'IDEMPOTENCY_CONFLICT' THEN RAISE; END IF;
    END;

    BEGIN
        PERFORM codebridge_control.enqueue_job(
            job_b, 'tenant-a', 'pc-disabled', 'project',
            'request-1', fingerprint, source_sha, 50::smallint
        );
        RAISE EXCEPTION 'DISABLED_SCOPE_ACCEPTED';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'EXECUTION_SCOPE_NOT_ENROLLED' THEN RAISE; END IF;
    END;

    IF EXISTS (SELECT 1 FROM codebridge_control.claim_job(
        'tenant-b', 'pc-b', 'project', lease_b
    )) THEN RAISE EXCEPTION 'CROSS_TENANT_CLAIM'; END IF;

    SELECT * INTO STRICT claimed FROM codebridge_control.claim_job(
        'tenant-a', 'pc-a', 'project', lease_a
    );
    IF claimed.job_id IS DISTINCT FROM job_a OR claimed.lease_epoch <> 1
        THEN RAISE EXCEPTION 'CLAIM_FAILED'; END IF;
    PERFORM codebridge_control.enqueue_job(
        job_c, 'tenant-a', 'pc-a', 'project',
        'request-2', fingerprint, source_sha, 50::smallint
    );
    IF EXISTS (SELECT 1 FROM codebridge_control.claim_job(
        'tenant-a', 'pc-a', 'project', lease_b
    )) THEN RAISE EXCEPTION 'SCOPE_CAPACITY_EXCEEDED'; END IF;

    IF codebridge_control.finish_job(
        'tenant-b', 'pc-b', 'project', job_a, lease_a, 1, 'succeeded', receipt
    ) THEN RAISE EXCEPTION 'CROSS_SCOPE_COMPLETION'; END IF;
    IF codebridge_control.finish_job(
        'tenant-a', 'pc-a', 'project', job_a, lease_b, 1, 'succeeded', receipt
    ) THEN RAISE EXCEPTION 'STALE_LEASE_ACCEPTED'; END IF;
    IF NOT codebridge_control.renew_lease(
        'tenant-a', 'pc-a', 'project', job_a, lease_a, 1
    ) THEN RAISE EXCEPTION 'RENEW_FAILED'; END IF;
    IF NOT codebridge_control.finish_job(
        'tenant-a', 'pc-a', 'project', job_a, lease_a, 1, 'succeeded', receipt
    ) THEN RAISE EXCEPTION 'FINISH_FAILED'; END IF;
    IF NOT codebridge_control.finish_job(
        'tenant-a', 'pc-a', 'project', job_a, lease_a, 1, 'succeeded', receipt
    ) THEN RAISE EXCEPTION 'EXACT_RECEIPT_RETRY_FAILED'; END IF;
    IF codebridge_control.finish_job(
        'tenant-a', 'pc-a', 'project', job_a, lease_b, 1, 'succeeded', receipt
    ) OR codebridge_control.finish_job(
        'tenant-a', 'pc-a', 'project', job_a, lease_a, 2, 'succeeded', receipt
    ) OR codebridge_control.finish_job(
        'tenant-a', 'pc-a', 'project', job_a, lease_a, 1, 'failed', receipt
    ) OR codebridge_control.finish_job(
        'tenant-a', 'pc-a', 'project', job_a, lease_a, 1, 'succeeded', repeat('e', 64)
    ) THEN RAISE EXCEPTION 'CONFLICTING_RECEIPT_ACCEPTED'; END IF;

    SELECT * INTO STRICT claimed FROM codebridge_control.claim_job(
        'tenant-a', 'pc-a', 'project', lease_b
    );
    IF claimed.job_id IS DISTINCT FROM job_c
        THEN RAISE EXCEPTION 'CAPACITY_NOT_RELEASED'; END IF;
    IF NOT codebridge_control.finish_job(
        'tenant-a', 'pc-a', 'project', job_c, lease_b, 1, 'succeeded', receipt
    ) THEN RAISE EXCEPTION 'SECOND_FINISH_FAILED'; END IF;

    PERFORM codebridge_control.enqueue_job(
        job_b, 'tenant-b', 'pc-b', 'project',
        'request-1', fingerprint, source_sha, 50::smallint
    );
    PERFORM codebridge_control.claim_job('tenant-b', 'pc-b', 'project', lease_b);
    UPDATE codebridge_control.job
        SET lease_expires_at = clock_timestamp() - interval '1 second'
        WHERE job_id = job_b;
    IF codebridge_control.finish_job(
        'tenant-b', 'pc-b', 'project', job_b, lease_b, 1, 'succeeded', receipt
    ) THEN RAISE EXCEPTION 'EXPIRED_LEASE_ACCEPTED'; END IF;
    IF codebridge_control.quarantine_expired(16) <> 1
        THEN RAISE EXCEPTION 'QUARANTINE_FAILED'; END IF;
    IF EXISTS (SELECT 1 FROM codebridge_control.claim_job(
        'tenant-b', 'pc-b', 'project', lease_a
    )) THEN RAISE EXCEPTION 'EXPIRED_JOB_REPLAYED'; END IF;
END;
$$;
ROLLBACK;
SELECT 'CODEBRIDGE_COORDINATION_CONTRACT_PASS' AS result;
