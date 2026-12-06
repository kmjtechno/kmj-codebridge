-- Initial isolated CodeBridge central-coordination contract.
-- Apply only to a fresh disposable CodeBridge DB until independently approved.
-- This migration grants no public/agent access and stores no source or secrets.
BEGIN;
CREATE SCHEMA codebridge_control;
REVOKE ALL ON SCHEMA codebridge_control FROM PUBLIC;

CREATE TABLE codebridge_control.execution_scope (
    tenant_id text NOT NULL CHECK (tenant_id ~ '^[A-Za-z0-9_-]{1,64}$'),
    device_id text NOT NULL CHECK (device_id ~ '^[A-Za-z0-9_-]{1,64}$'),
    project_id text NOT NULL CHECK (project_id ~ '^[A-Za-z0-9_-]{1,64}$'),
    enabled boolean NOT NULL DEFAULT false,
    -- Trusted control-plane enrollment only; never a customer tool argument.
    max_active_jobs smallint NOT NULL DEFAULT 1 CHECK (max_active_jobs BETWEEN 1 AND 64),
    PRIMARY KEY (tenant_id, device_id, project_id)
);

CREATE TABLE codebridge_control.job (
    job_id uuid PRIMARY KEY,
    tenant_id text NOT NULL,
    device_id text NOT NULL,
    project_id text NOT NULL,
    request_key text NOT NULL CHECK (length(request_key) BETWEEN 1 AND 128),
    request_fingerprint text NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
    source_sha text NOT NULL CHECK (source_sha ~ '^[0-9a-f]{40}$'),
    priority smallint NOT NULL DEFAULT 0 CHECK (priority BETWEEN 0 AND 100),
    state text NOT NULL DEFAULT 'queued'
        CHECK (state IN ('queued', 'leased', 'needs_reconcile', 'succeeded', 'failed', 'cancelled')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    lease_id uuid,
    lease_epoch bigint NOT NULL DEFAULT 0 CHECK (lease_epoch >= 0),
    lease_expires_at timestamptz,
    receipt_lease_id uuid,
    receipt_digest text CHECK (receipt_digest ~ '^[0-9a-f]{64}$'),
    UNIQUE (tenant_id, device_id, project_id, request_key),
    FOREIGN KEY (tenant_id, device_id, project_id)
        REFERENCES codebridge_control.execution_scope,
    CHECK ((state IN ('leased', 'needs_reconcile')) = (lease_id IS NOT NULL)),
    CHECK ((lease_id IS NULL) = (lease_expires_at IS NULL)),
    CHECK ((state IN ('succeeded', 'failed')) = (receipt_digest IS NOT NULL)),
    CHECK ((receipt_lease_id IS NULL) = (receipt_digest IS NULL)),
    CHECK (state <> 'queued' OR lease_epoch = 0)
);

CREATE INDEX job_claim_ready
    ON codebridge_control.job
    (tenant_id, device_id, project_id, priority DESC, created_at, job_id)
    WHERE state = 'queued';

CREATE INDEX job_active_scope
    ON codebridge_control.job (tenant_id, device_id, project_id)
    WHERE state IN ('leased', 'needs_reconcile');

CREATE INDEX job_lease_expiry
    ON codebridge_control.job (lease_expires_at)
    WHERE state = 'leased';

-- Trusted gateway must authenticate tenant/device/project and validate
-- authorization, entitlement and approved operation BEFORE calling this.
-- No device/customer DB credentials or direct SQL exposure are permitted.
CREATE FUNCTION codebridge_control.enqueue_job(
    p_job uuid, p_tenant text, p_device text, p_project text,
    p_request_key text, p_fingerprint text, p_sha text, p_priority smallint
) RETURNS uuid
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, codebridge_control
AS $$
DECLARE existing codebridge_control.job%ROWTYPE;
BEGIN
    PERFORM 1 FROM codebridge_control.execution_scope
      WHERE tenant_id = p_tenant AND device_id = p_device
        AND project_id = p_project AND enabled
      FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'EXECUTION_SCOPE_NOT_ENROLLED'; END IF;

    INSERT INTO codebridge_control.job (
      job_id, tenant_id, device_id, project_id, request_key,
      request_fingerprint, source_sha, priority
    ) VALUES (
      p_job, p_tenant, p_device, p_project, p_request_key,
      p_fingerprint, p_sha, p_priority
    ) ON CONFLICT (tenant_id, device_id, project_id, request_key) DO NOTHING;

    SELECT * INTO STRICT existing FROM codebridge_control.job
      WHERE tenant_id = p_tenant AND device_id = p_device
        AND project_id = p_project AND request_key = p_request_key;
    IF existing.request_fingerprint IS DISTINCT FROM p_fingerprint
      OR existing.source_sha IS DISTINCT FROM p_sha
      OR existing.priority IS DISTINCT FROM p_priority THEN
        RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';
    END IF;
    RETURN existing.job_id;
END;
$$;

-- One transaction, exact enrolled local destination, no cross-device routing.
-- Caller supplies a fresh random UUID and independently checks current capacity.
CREATE FUNCTION codebridge_control.claim_job(
    p_tenant text, p_device text, p_project text, p_lease uuid
) RETURNS TABLE (job_id uuid, source_sha text, lease_epoch bigint, expires_at timestamptz)
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, codebridge_control
AS $$
DECLARE allowed_slots smallint;
BEGIN
    IF p_lease IS NULL THEN RAISE EXCEPTION 'LEASE_ID_REQUIRED'; END IF;
    -- Serialize capacity admission for this exact scope. Requires READ COMMITTED
    -- transactions, so each count sees claims committed by the previous holder.
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'CLAIM_ISOLATION_UNSUPPORTED';
    END IF;
    SELECT max_active_jobs INTO allowed_slots FROM codebridge_control.execution_scope
      WHERE tenant_id = p_tenant AND device_id = p_device
        AND project_id = p_project AND enabled
      FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'EXECUTION_SCOPE_NOT_ENROLLED'; END IF;
    IF (SELECT count(*) FROM codebridge_control.job j
      WHERE j.tenant_id = p_tenant AND j.device_id = p_device
        AND j.project_id = p_project AND j.state IN ('leased', 'needs_reconcile'))
      >= allowed_slots THEN RETURN; END IF;
    RETURN QUERY
    WITH candidate AS (
      SELECT j.job_id FROM codebridge_control.job j
        WHERE j.tenant_id = p_tenant AND j.device_id = p_device
          AND j.project_id = p_project AND j.state = 'queued'
        ORDER BY j.priority DESC, j.created_at, j.job_id
        FOR UPDATE SKIP LOCKED LIMIT 1
    )
    UPDATE codebridge_control.job j
       SET state = 'leased', lease_id = p_lease,
           lease_epoch = j.lease_epoch + 1,
           lease_expires_at = clock_timestamp() + interval '60 seconds'
      FROM candidate c WHERE j.job_id = c.job_id
      RETURNING j.job_id, j.source_sha, j.lease_epoch, j.lease_expires_at;
END;
$$;

-- Lease renewal and completion require the same exact scope/fence.
-- Expired jobs become reconciliation-required; never replay a possible side effect.
CREATE FUNCTION codebridge_control.renew_lease(
    p_tenant text, p_device text, p_project text, p_job uuid,
    p_lease uuid, p_epoch bigint
) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, codebridge_control
AS $$
BEGIN
    PERFORM 1 FROM codebridge_control.execution_scope
      WHERE tenant_id = p_tenant AND device_id = p_device
        AND project_id = p_project AND enabled
      FOR SHARE;
    IF NOT FOUND THEN RETURN false; END IF;
    UPDATE codebridge_control.job j
      SET lease_expires_at = clock_timestamp() + interval '60 seconds'
      WHERE j.tenant_id = p_tenant AND j.device_id = p_device
        AND j.project_id = p_project AND j.job_id = p_job
        AND j.state = 'leased' AND j.lease_id = p_lease
        AND j.lease_epoch = p_epoch AND j.lease_expires_at > clock_timestamp();
    RETURN FOUND;
END;
$$;

CREATE FUNCTION codebridge_control.finish_job(
    p_tenant text, p_device text, p_project text, p_job uuid,
    p_lease uuid, p_epoch bigint, p_state text, p_digest text
) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, codebridge_control
AS $$
BEGIN
    IF p_state IS NULL OR p_state NOT IN ('succeeded', 'failed')
      OR p_digest IS NULL OR p_digest !~ '^[0-9a-f]{64}$'
      THEN RAISE EXCEPTION 'INVALID_TERMINAL_RECEIPT'; END IF;
    UPDATE codebridge_control.job j
       SET state = p_state, receipt_digest = p_digest,
           receipt_lease_id = p_lease, lease_id = NULL, lease_expires_at = NULL
      WHERE j.tenant_id = p_tenant AND j.device_id = p_device
        AND j.project_id = p_project AND j.job_id = p_job
        AND j.state = 'leased' AND j.lease_id = p_lease
        AND j.lease_epoch = p_epoch AND j.lease_expires_at > clock_timestamp();
    IF FOUND THEN RETURN true; END IF;
    -- The exact committed receipt may be acknowledged after a lost response.
    -- Never execute the work again, overwrite a terminal result or accept a
    -- different lease, epoch, state or digest.
    RETURN EXISTS (SELECT 1 FROM codebridge_control.job j
      WHERE j.tenant_id = p_tenant AND j.device_id = p_device
        AND j.project_id = p_project AND j.job_id = p_job
        AND j.state = p_state AND j.receipt_lease_id = p_lease
        AND j.lease_epoch = p_epoch AND j.receipt_digest = p_digest);
END;
$$;

CREATE FUNCTION codebridge_control.quarantine_expired(p_limit integer)
RETURNS integer
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, codebridge_control
AS $$
DECLARE affected integer;
BEGIN
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 256
      THEN RAISE EXCEPTION 'INVALID_BATCH_LIMIT'; END IF;
    WITH expired AS (
      SELECT j.job_id FROM codebridge_control.job j
        WHERE j.state = 'leased' AND j.lease_expires_at <= clock_timestamp()
        ORDER BY j.lease_expires_at, j.job_id FOR UPDATE SKIP LOCKED LIMIT p_limit
    )
    UPDATE codebridge_control.job j SET state = 'needs_reconcile'
      FROM expired e WHERE j.job_id = e.job_id;
    GET DIAGNOSTICS affected = ROW_COUNT;
    RETURN affected;
END;
$$;

REVOKE ALL ON ALL TABLES IN SCHEMA codebridge_control FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA codebridge_control FROM PUBLIC;
COMMIT;
