-- Optional isolated aggregate admission qualification. Never apply to a live
-- database without a separately reviewed migration and authenticated enrollment.
-- Existing scopes are not implicitly enrolled. These caps are not signatures.
BEGIN;

CREATE TABLE codebridge_control.tenant_capacity (
    tenant_id text PRIMARY KEY CHECK (tenant_id ~ '^[A-Za-z0-9_-]{1,64}$'),
    enabled boolean NOT NULL DEFAULT false,
    max_active_jobs smallint NOT NULL DEFAULT 1 CHECK (max_active_jobs BETWEEN 1 AND 64)
);
CREATE TABLE codebridge_control.device_capacity (
    tenant_id text NOT NULL REFERENCES codebridge_control.tenant_capacity,
    device_id text NOT NULL CHECK (device_id ~ '^[A-Za-z0-9_-]{1,64}$'),
    enabled boolean NOT NULL DEFAULT false,
    max_active_jobs smallint NOT NULL DEFAULT 1 CHECK (max_active_jobs BETWEEN 1 AND 64),
    PRIMARY KEY (tenant_id, device_id)
);

-- Admission serializes all claims for a tenant, then its selected device and
-- project. The original active-scope index covers all three count prefixes.
-- A disabled/missing parent never inherits a grant from an old project row.
-- Privileged enrollment must use the same tenant/device/scope lock order.
CREATE OR REPLACE FUNCTION codebridge_control.claim_job(
    p_tenant text, p_device text, p_project text, p_lease uuid
) RETURNS TABLE (job_id uuid, source_sha text, lease_epoch bigint, expires_at timestamptz)
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, codebridge_control
AS $$
DECLARE tenant_slots smallint;
        device_slots smallint;
        scope_slots smallint;
BEGIN
    IF p_lease IS NULL THEN RAISE EXCEPTION 'LEASE_ID_REQUIRED'; END IF;
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'CLAIM_ISOLATION_UNSUPPORTED';
    END IF;
    SELECT t.max_active_jobs INTO tenant_slots
      FROM codebridge_control.tenant_capacity t
      WHERE t.tenant_id = p_tenant AND t.enabled FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'TENANT_CAPACITY_NOT_ENROLLED'; END IF;
    SELECT d.max_active_jobs INTO device_slots
      FROM codebridge_control.device_capacity d
      WHERE d.tenant_id = p_tenant AND d.device_id = p_device AND d.enabled FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'DEVICE_CAPACITY_NOT_ENROLLED'; END IF;
    SELECT s.max_active_jobs INTO scope_slots
      FROM codebridge_control.execution_scope s
      WHERE s.tenant_id = p_tenant AND s.device_id = p_device
        AND s.project_id = p_project AND s.enabled FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'EXECUTION_SCOPE_NOT_ENROLLED'; END IF;

    -- Existing leases in *all* projects count, including disabled scopes and
    -- quarantined work with uncertain side effects. Reducing a cap stops new
    -- claims but does not revoke or kill an already-running local process.
    IF (SELECT count(*) FROM codebridge_control.job j
      WHERE j.tenant_id = p_tenant AND j.state IN ('leased', 'needs_reconcile'))
      >= tenant_slots THEN RETURN; END IF;
    IF (SELECT count(*) FROM codebridge_control.job j
      WHERE j.tenant_id = p_tenant AND j.device_id = p_device
        AND j.state IN ('leased', 'needs_reconcile'))
      >= device_slots THEN RETURN; END IF;
    IF (SELECT count(*) FROM codebridge_control.job j
      WHERE j.tenant_id = p_tenant AND j.device_id = p_device
        AND j.project_id = p_project AND j.state IN ('leased', 'needs_reconcile'))
      >= scope_slots THEN RETURN; END IF;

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

-- Prevent a newly disabled parent from extending a lease. Terminal receipts
-- retain the original exact-fence semantics: authentic already-executed work
-- may still report its outcome; this never admits new execution.
CREATE OR REPLACE FUNCTION codebridge_control.renew_lease(
    p_tenant text, p_device text, p_project text, p_job uuid,
    p_lease uuid, p_epoch bigint
) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, codebridge_control
AS $$
BEGIN
    PERFORM 1 FROM codebridge_control.tenant_capacity t
      WHERE t.tenant_id = p_tenant AND t.enabled FOR SHARE;
    IF NOT FOUND THEN RETURN false; END IF;
    PERFORM 1 FROM codebridge_control.device_capacity d
      WHERE d.tenant_id = p_tenant AND d.device_id = p_device AND d.enabled FOR SHARE;
    IF NOT FOUND THEN RETURN false; END IF;
    PERFORM 1 FROM codebridge_control.execution_scope s
      WHERE s.tenant_id = p_tenant AND s.device_id = p_device
        AND s.project_id = p_project AND s.enabled FOR SHARE;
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

REVOKE ALL ON codebridge_control.tenant_capacity, codebridge_control.device_capacity FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA codebridge_control FROM PUBLIC;
COMMIT;
