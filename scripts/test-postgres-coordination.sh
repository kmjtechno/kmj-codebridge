#!/usr/bin/env bash
# Disposable, non-root integration test; never connects to a host database.
set -euo pipefail
if [[ $(id -u) == 0 ]]; then
  echo "POSTGRES_FIXTURE_ROOT_REFUSED" >&2
  exit 1
fi
bindir="$(pg_config --bindir)"
for tool in initdb pg_ctl psql; do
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
echo "POSTGRES_DISPOSABLE_COORDINATION_CONTRACT=PASS"
