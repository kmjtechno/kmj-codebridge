#!/usr/bin/env bash
# Disposable, non-root integration test; never connects to a host database.
set -euo pipefail
if [[ $(id -u) == 0 ]]; then
  echo "POSTGRES_FIXTURE_ROOT_REFUSED" >&2
  exit 1
fi
bindir="$(pg_config --bindir)"
for tool in initdb pg_ctl psql pg_dump pg_restore; do
  [[ -x "$bindir/$tool" ]] || {
    echo "POSTGRES_FIXTURE_TOOL_MISSING" >&2
    exit 1
  }
done
fixture="$(mktemp -d "${TMPDIR:-/tmp}/cb-pg-XXXXXXXX")"
chmod 700 "$fixture"
if [[ "$fixture" == *[[:space:]]* || "$fixture" == *"'"* ]]; then
  rmdir "$fixture"
  echo "POSTGRES_FIXTURE_PATH_UNSUPPORTED" >&2
  exit 1
fi
started=false
cleanup() {
  if [[ "$started" == true ]]; then
    "$bindir/pg_ctl" -D "$fixture/data" -m immediate -w stop >/dev/null || return 1
  fi
  rm -rf -- "$fixture"
}
trap cleanup EXIT
mkdir -m 700 "$fixture/socket"
"$bindir/initdb" -D "$fixture/data" -A trust -U cb_fixture --no-locale >/dev/null
"$bindir/pg_ctl" -D "$fixture/data" -l "$fixture/server.log" \
  -o "-h '' -k '$fixture/socket' -p 55432 -c unix_socket_permissions=0700" \
  -w -t 30 start >/dev/null
started=true
# Never inherit PG* settings, credentials, service files or client startup hooks.
run_sql() {
  env -i PATH=/usr/bin:/bin LC_ALL=C HOME="$fixture" \
    "$bindir/psql" -X -w -h "$fixture/socket" -p 55432 -U cb_fixture \
    -d postgres -v ON_ERROR_STOP=1 "$@"
}
run_sql -c "SELECT current_setting('server_version'), current_setting('listen_addresses');"
run_sql -f database/codebridge-control/001_coordination.sql
run_sql -f database/codebridge-control/001_coordination_test.sql
# Competing sessions must not exceed the enrolled scope limit.
run_sql <<'SQL'
INSERT INTO codebridge_control.execution_scope
  (tenant_id, device_id, project_id, enabled)
VALUES ('race-tenant', 'race-device', 'race-project', true);
SELECT codebridge_control.enqueue_job(
  '00000000-0000-4000-8000-000000000011',
  'race-tenant', 'race-device', 'race-project',
  'race-1', repeat('a',64), repeat('b',40), 50::smallint);
SELECT codebridge_control.enqueue_job(
  '00000000-0000-4000-8000-000000000012',
  'race-tenant', 'race-device', 'race-project',
  'race-2', repeat('c',64), repeat('d',40), 50::smallint);
SQL
run_sql -qAt -c "BEGIN; SELECT job_id FROM codebridge_control.claim_job('race-tenant','race-device','race-project','00000000-0000-4000-8000-000000000021'); SELECT pg_sleep(0.25); COMMIT;" >"$fixture/claim-a" &
first=$!
run_sql -qAt -c "BEGIN; SELECT job_id FROM codebridge_control.claim_job('race-tenant','race-device','race-project','00000000-0000-4000-8000-000000000022'); SELECT pg_sleep(0.25); COMMIT;" >"$fixture/claim-b" &
second=$!
wait "$first"
wait "$second"
run_sql <<'SQL'
DO $$
BEGIN
  IF (SELECT count(*) FROM codebridge_control.job WHERE state='leased') <> 1
     OR (SELECT count(*) FROM codebridge_control.job WHERE state='queued') <> 1
  THEN RAISE EXCEPTION 'CONCURRENT_SCOPE_CAPACITY_FAILED'; END IF;
END;
$$;
SQL
echo "POSTGRES_CONCURRENT_SCOPE_CAPACITY=PASS"

# Optional default-deny aggregate-capacity schema, in this disposable DB only.
run_sql -f database/codebridge-control/002_aggregate_capacity.sql
run_sql -f database/codebridge-control/002_aggregate_capacity_test.sql
run_sql <<'SQL'
INSERT INTO codebridge_control.tenant_capacity (tenant_id,enabled,max_active_jobs)
VALUES ('race-device-cap',true,2), ('race-tenant-cap',true,1);
INSERT INTO codebridge_control.device_capacity (tenant_id,device_id,enabled,max_active_jobs)
VALUES ('race-device-cap','pc-a',true,1),
       ('race-tenant-cap','pc-a',true,2), ('race-tenant-cap','pc-b',true,2);
INSERT INTO codebridge_control.execution_scope
  (tenant_id,device_id,project_id,enabled,max_active_jobs)
VALUES ('race-device-cap','pc-a','p1',true,2), ('race-device-cap','pc-a','p2',true,2),
       ('race-tenant-cap','pc-a','p1',true,2), ('race-tenant-cap','pc-b','p1',true,2);
SELECT codebridge_control.enqueue_job(
  '00000000-0000-4000-8000-000000000201','race-device-cap','pc-a','p1',
  'r1',repeat('a',64),repeat('b',40),50::smallint);
SELECT codebridge_control.enqueue_job(
  '00000000-0000-4000-8000-000000000202','race-device-cap','pc-a','p2',
  'r2',repeat('a',64),repeat('b',40),50::smallint);
SELECT codebridge_control.enqueue_job(
  '00000000-0000-4000-8000-000000000203','race-tenant-cap','pc-a','p1',
  'r1',repeat('a',64),repeat('b',40),50::smallint);
SELECT codebridge_control.enqueue_job(
  '00000000-0000-4000-8000-000000000204','race-tenant-cap','pc-b','p1',
  'r2',repeat('a',64),repeat('b',40),50::smallint);
SQL
run_sql -qAt -c "BEGIN; SELECT job_id FROM codebridge_control.claim_job('race-device-cap','pc-a','p1','00000000-0000-4000-8000-000000000211'); SELECT pg_sleep(0.25); COMMIT;" >"$fixture/device-a" &
first=$!
run_sql -qAt -c "BEGIN; SELECT job_id FROM codebridge_control.claim_job('race-device-cap','pc-a','p2','00000000-0000-4000-8000-000000000212'); SELECT pg_sleep(0.25); COMMIT;" >"$fixture/device-b" &
second=$!
wait "$first"
wait "$second"
run_sql -qAt -c "BEGIN; SELECT job_id FROM codebridge_control.claim_job('race-tenant-cap','pc-a','p1','00000000-0000-4000-8000-000000000213'); SELECT pg_sleep(0.25); COMMIT;" >"$fixture/tenant-a" &
first=$!
run_sql -qAt -c "BEGIN; SELECT job_id FROM codebridge_control.claim_job('race-tenant-cap','pc-b','p1','00000000-0000-4000-8000-000000000214'); SELECT pg_sleep(0.25); COMMIT;" >"$fixture/tenant-b" &
second=$!
wait "$first"
wait "$second"
run_sql <<'SQL'
DO $$
BEGIN
  IF EXISTS (
    SELECT tenant_id FROM codebridge_control.job
    WHERE tenant_id IN ('race-device-cap','race-tenant-cap')
    GROUP BY tenant_id
    HAVING count(*) FILTER (WHERE state='leased') <> 1
       OR count(*) FILTER (WHERE state='queued') <> 1
  ) OR (SELECT count(*) FROM codebridge_control.job
        WHERE tenant_id IN ('race-device-cap','race-tenant-cap')) <> 4
  THEN RAISE EXCEPTION 'CONCURRENT_AGGREGATE_CAPACITY_FAILED'; END IF;
END;
$$;
SQL
echo "POSTGRES_CONCURRENT_AGGREGATE_CAPACITY=PASS"

# Verify committed rows after a normal restart and independent archive restore.
manifest_sql="SELECT job_id,tenant_id,device_id,project_id,request_key,request_fingerprint,source_sha,priority,state,created_at,lease_id,lease_epoch,lease_expires_at,receipt_lease_id,receipt_digest FROM codebridge_control.job ORDER BY job_id;"
scope_sql="SELECT tenant_id,device_id,project_id,enabled,max_active_jobs FROM codebridge_control.execution_scope ORDER BY tenant_id,device_id,project_id;"
tenant_sql="SELECT tenant_id,enabled,max_active_jobs FROM codebridge_control.tenant_capacity ORDER BY tenant_id;"
device_sql="SELECT tenant_id,device_id,enabled,max_active_jobs FROM codebridge_control.device_capacity ORDER BY tenant_id,device_id;"
run_sql -qAt -c "$manifest_sql" -c "$scope_sql" -c "$tenant_sql" -c "$device_sql" >"$fixture/before"
"$bindir/pg_ctl" -D "$fixture/data" -m fast -w stop >/dev/null
started=false
"$bindir/pg_ctl" -D "$fixture/data" -l "$fixture/server.log" \
  -o "-h '' -k '$fixture/socket' -p 55432 -c unix_socket_permissions=0700" \
  -w -t 30 start >/dev/null
started=true
run_sql -qAt -c "$manifest_sql" -c "$scope_sql" -c "$tenant_sql" -c "$device_sql" >"$fixture/reopened"
cmp "$fixture/before" "$fixture/reopened"
env -i PATH=/usr/bin:/bin LC_ALL=C HOME="$fixture" \
  "$bindir/pg_dump" -w -h "$fixture/socket" -p 55432 -U cb_fixture \
  -d postgres -Fc -f "$fixture/coordination.dump"
run_sql -c "CREATE DATABASE cb_restore;"
env -i PATH=/usr/bin:/bin LC_ALL=C HOME="$fixture" \
  "$bindir/pg_restore" -w -h "$fixture/socket" -p 55432 -U cb_fixture \
  -d cb_restore --exit-on-error "$fixture/coordination.dump"
run_sql -d cb_restore -qAt -c "$manifest_sql" -c "$scope_sql" -c "$tenant_sql" -c "$device_sql" >"$fixture/restored"
cmp "$fixture/before" "$fixture/restored"
echo "POSTGRES_RESTART_AND_RESTORE=PASS"
echo "POSTGRES_DISPOSABLE_COORDINATION_CONTRACT=PASS"
