#!/usr/bin/env bash
# KMJ-elite owner-only single attempt at the *existing* signed stable updater.
# Never falls back to an unsigned development updater or enables timers.
# It does not create signing keys, change config, or claim a release is live.
set -Eeuo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
unset BASH_ENV ENV CDPATH
fail() { printf 'CODEBRIDGE_ACTIVATION=BLOCKED:%s\n' "$1"; exit 2; }

[[ $# == 0 ]] || fail ARGUMENTS_FORBIDDEN
[[ $(id -u) == 0 ]] || fail ROOT_REQUIRED
[[ $(hostname -s | tr '[:upper:]' '[:lower:]') == kmj-elite ]] || fail WRONG_HOST
UNIT=kmj-codebridge-stable-update.service
CONFIG=/etc/kmj-codebridge-update/stable-update.json
UNIT_PATH=/etc/systemd/system/kmj-codebridge-stable-update.service

# Read the exact installed systemd unit. No caller-selected units/paths.
[[ $(systemctl show "$UNIT" -p LoadState --value 2>/dev/null) == loaded ]] ||
  fail SIGNED_UNIT_NOT_INSTALLED
[[ $(systemctl show "$UNIT" -p FragmentPath --value 2>/dev/null) == "$UNIT_PATH" ]] ||
  fail SIGNED_UNIT_PATH_UNVERIFIED
# The single owner-inspected ELITE drain-runtime override is permitted only
# with its exact read-only receipt, effective systemd command and root trust.
# All other drop-ins fail closed. Never permit a caller-supplied allowlist.
DROPIN_PATH=/etc/systemd/system/kmj-codebridge-stable-update.service.d/99-kmj-drain-runtime.conf
DROPIN_SHA256=6d7451c4759b6090f8d016ca8d12a97a7d9212b4f2b4d65be143c3f034204360
# Effective command is verified against an exact allowlist, not unstable runtime metadata.
dropins=$(systemctl show "$UNIT" -p DropInPaths --value 2>/dev/null) ||
  fail SIGNED_UNIT_DROPINS_UNAVAILABLE
[[ -z "$dropins" || "$dropins" == "$DROPIN_PATH" ]] ||
  fail SIGNED_UNIT_HAS_UNREVIEWED_DROPINS
if [[ -n "$dropins" ]]; then
  [[ $(systemctl show "$UNIT" -p NeedDaemonReload --value 2>/dev/null) == no ]] ||
    fail SIGNED_UNIT_RELOAD_PENDING
  [[ $(systemctl show "$UNIT" -p WorkingDirectory --value 2>/dev/null) == /opt/kmj-codebridge-stable/current ]] ||
    fail SIGNED_UNIT_WORKDIR_DRIFT
  current_exec=$(systemctl show "$UNIT" -p ExecStart --value 2>/dev/null) ||
    fail SIGNED_UNIT_EXEC_UNVERIFIED
  # systemctl show ExecStart contains volatile last-run timestamps, PID, code
  # and status. Hashing the entire rendering falsely rejects an unchanged,
  # root-owned effective command after a service invocation. Require exactly
  # one fully parsed, fixed executable+argv+ignore_errors=no command instead.
  # All metadata fields are explicitly bounded; extra commands, flags, shell,
  # changed path/argv or malformed properties remain fail-closed. The exact
  # root-owned override's SHA256, directives and systemd unit ownership are
  # independently checked below before any start.
  if ! python3 -I -S - "$current_exec" <<'PY'
import re, sys
raw = sys.argv[1]
if len(raw) > 3072 or "\n" in raw or "\r" in raw:
    sys.exit(2)
pattern = (
    r"\{\s*"
    r"path=/opt/kmj-codebridge-node/bin/node\s*;\s*"
    r"argv\[\]=/opt/kmj-codebridge-node/bin/node "
    r"/opt/kmj-codebridge-stable/current/src/cli\.js "
    r"stable-update /etc/kmj-codebridge-update/stable-update\.json\s*;\s*"
    r"ignore_errors=no\s*;\s*"
    r"start_time=\[[^\[\];\r\n]{1,96}\]\s*;\s*"
    r"stop_time=\[[^\[\];\r\n]{1,96}\]\s*;\s*"
    r"pid=(?:0|[1-9][0-9]{0,9})\s*;\s*"
    r"code=(?:\(null\)|exited|killed|dumped)\s*;\s*"
    r"status=[0-9]{1,5}(?:/[0-9]{1,5})?\s*"
    r"\}"
)
if re.fullmatch(pattern, raw.strip()) is None:
    sys.exit(2)
PY
  then
    fail SIGNED_UNIT_EXEC_DRIFT
  fi
  unset current_exec
fi
[[ $(systemctl show "$UNIT" -p User --value 2>/dev/null) == root ]] ||
  fail SIGNED_UNIT_NOT_ROOT
[[ $(systemctl show "$UNIT" -p Type --value 2>/dev/null) == oneshot ]] ||
  fail SIGNED_UNIT_TYPE_UNEXPECTED
[[ $(systemctl show "$UNIT" -p ActiveState --value 2>/dev/null) == inactive ]] ||
  fail SIGNED_UNIT_BUSY
[[ $(systemctl show "$UNIT" -p Result --value 2>/dev/null) == success ]] ||
  fail SIGNED_UNIT_FAILED_NEEDS_OWNER_REVIEW

# Verify protected file/ancestor metadata without exposing file contents.
python3 -I -S - "$UNIT_PATH" "$CONFIG" "$dropins" "$DROPIN_SHA256" <<'PY' || fail TRUST_OR_CONFIG_NOT_READY
import hashlib, json, os, re, stat, sys, urllib.parse
unit, config, dropin, expected_sha = sys.argv[1:]
def protected(path, private):
    if not path.startswith('/') or '..' in path.split('/'):
        raise ValueError('path')
    parent = os.path.dirname(path)
    while True:
        s = os.lstat(parent)
        if not stat.S_ISDIR(s.st_mode) or s.st_uid != 0 or s.st_mode & 0o022:
            raise ValueError('parent')
        if parent == '/':
            break
        parent = os.path.dirname(parent)
    s = os.lstat(path)
    if (not stat.S_ISREG(s.st_mode) or s.st_uid != 0 or s.st_nlink != 1
            or s.st_mode & (0o077 if private else 0o022)):
        raise ValueError('file')
    return s
try:
    protected(unit, False)
    if dropin:
        st_d = protected(dropin, False)
        if st_d.st_size > 32768:
            raise ValueError('dropin_size')
        fd_d = os.open(dropin, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
        try:
            before_d = os.fstat(fd_d)
            data = os.read(fd_d, 32769)
            after_d = os.fstat(fd_d)
        finally:
            os.close(fd_d)
        def stable_metadata(st):
            # Reading a file can update atime (relatime); that is not a write.
            return (st.st_dev, st.st_ino, st.st_mode, st.st_uid, st.st_gid,
                    st.st_nlink, st.st_size, st.st_mtime_ns, st.st_ctime_ns)
        if (len(data) != before_d.st_size or
                stable_metadata(before_d) != stable_metadata(after_d) or
                hashlib.sha256(data).hexdigest() != expected_sha):
            raise ValueError('dropin_hash')
        expected_directives = [
            'WorkingDirectory=/opt/kmj-codebridge-stable/current',
            'ExecStart=',
            'ExecStart=/opt/kmj-codebridge-node/bin/node /opt/kmj-codebridge-stable/current/src/cli.js stable-update /etc/kmj-codebridge-update/stable-update.json',
            'RuntimeDirectory=kmj-codebridge-update',
            'RuntimeDirectoryMode=0755',
            'RuntimeDirectoryPreserve=yes',
            'ReadWritePaths=/run/kmj-codebridge-update',
        ]
        active_section = None
        actual_directives = []
        for line in data.decode('utf-8').splitlines():
            line = line.strip()
            if not line or line.startswith(('#', ';')):
                continue
            if line.startswith('[') and line.endswith(']'):
                active_section = line
                if active_section != '[Service]':
                    raise ValueError('dropin_section')
            elif active_section != '[Service]':
                raise ValueError('dropin_section_missing')
            else:
                actual_directives.append(line)
        if actual_directives != expected_directives:
            raise ValueError('dropin_directives')
    st = protected(config, True)
    if st.st_size < 100 or st.st_size > 65536:
        raise ValueError('config_size')
    fd = os.open(config, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        before = os.fstat(fd)
        obj = json.loads(os.read(fd, 65537))
        after = os.fstat(fd)
        if (before.st_dev, before.st_ino, before.st_mtime_ns, before.st_ctime_ns,
            before.st_size) != (after.st_dev, after.st_ino, after.st_mtime_ns,
            after.st_ctime_ns, after.st_size):
            raise ValueError('race')
    finally:
        os.close(fd)
    needed = {'schema','channel','manifestUrl','signatureUrl','trustedKeys',
              'installRoot','stateDir','agentStateDir','workDir'}
    if not isinstance(obj, dict) or not needed <= obj.keys():
        raise ValueError('schema')
    if obj['schema'] != 1 or obj['channel'] != 'stable':
        raise ValueError('channel')
    keys = obj['trustedKeys']
    if (not isinstance(keys, dict) or not 1 <= len(keys) <= 10
            or any(not isinstance(v, str) or len(v) < 32 or len(v) > 8192
                   or 'PRIVATE KEY' in v for v in keys.values())):
        raise ValueError('keys')
    for field in ('manifestUrl', 'signatureUrl'):
        value = obj[field]
        if not isinstance(value,str):
            raise ValueError('url')
        url = urllib.parse.urlsplit(value)
        if (url.scheme != 'https' or not url.netloc or url.username or url.password
            or url.query or url.fragment or not url.hostname):
            raise ValueError('url')
    if (urllib.parse.urlsplit(obj['manifestUrl']).netloc !=
        urllib.parse.urlsplit(obj['signatureUrl']).netloc):
        raise ValueError('origin')
    for field in ('installRoot','stateDir','agentStateDir','workDir'):
        value = obj[field]
        if not isinstance(value,str) or not value.startswith('/') or '..' in value.split('/'):
            raise ValueError('state_path')
    if obj['stateDir'] == obj['agentStateDir']:
        raise ValueError('state_overlap')
except (OSError, ValueError, TypeError, UnicodeError, json.JSONDecodeError):
    print('CODEBRIDGE_SIGNED_CONFIG=UNVERIFIED')
    sys.exit(2)
print('CODEBRIDGE_SIGNED_CONFIG=OWNER_PROTECTED')
PY

# The root-owned unit is the sole authority for signature, anti-rollback,
# installed bundle checks, agent health and automatic rollback.
exec_meta=$(systemctl show "$UNIT" -p ExecStart --value 2>/dev/null) ||
  fail SIGNED_UNIT_EXEC_UNVERIFIED
[[ "$exec_meta" == *"stable-update"* &&
   "$exec_meta" == *"$CONFIG"* &&
   "$exec_meta" == *"src/cli.js"* ]] || fail SIGNED_UNIT_EXEC_UNVERIFIED
unset exec_meta
# Capture the final journal cursor BEFORE the one-shot. A systemd oneshot
# can be garbage-collected immediately after exit: the unloaded unit's
# ConditionResult and ExecMainStartTimestamp can revert to "no"/empty even
# though its signed CLI ran. A successful systemctl start can also mean a
# condition-skip, so systemctl exit 0 alone is never activation evidence.
cursor_before=$(journalctl -b -u "$UNIT" -n 1 --show-cursor --no-pager -o cat 2>/dev/null |
  sed -n 's/^-- cursor: //p') || fail SIGNED_JOURNAL_CURSOR_UNAVAILABLE
# journalctl succeeded but printed no cursor: this unit has not logged anything
# in the current boot (first run after a reboot). That is not an error. Every
# entry this unit writes in this boot is then new, so the completion check
# below reads the unit's whole current-boot journal instead of a cursor range.
# It still requires exactly one completion line, so it stays fail-closed.
if [[ -z "$cursor_before" ]]; then
  printf 'CODEBRIDGE_SIGNED_JOURNAL=NO_PRIOR_ENTRY_THIS_BOOT\n'
fi
printf 'CODEBRIDGE_SIGNED_UPDATE=TRIGGERING_EXISTING_GUARDED_UNIT\n'
if ! systemctl start "$UNIT" >/dev/null 2>&1; then
  fail SIGNED_UPDATE_SERVICE_FAILED
fi
result=$(systemctl show "$UNIT" -p Result --value 2>/dev/null) ||
  fail RESULT_UNAVAILABLE
code=$(systemctl show "$UNIT" -p ExecMainStatus --value 2>/dev/null) ||
  fail RESULT_UNAVAILABLE
[[ "$result" == success && "$code" == 0 ]] || fail SIGNED_UPDATE_SERVICE_FAILED

# Require EXACT new root-unit CLI completion, not a stale unit property or an
# unrelated journal entry. Never echo arbitrary journal text or secrets.
if ! python3 -I -S - "$UNIT" "$cursor_before" <<'PY'
import json, re, subprocess, sys
unit, cursor = sys.argv[1:]
try:
    p = subprocess.run(
        ['journalctl', '-b', '-u', unit]
        + (['--after-cursor=' + cursor] if cursor else [])
        + ['-n', '200', '-o', 'json', '--no-pager'],
        capture_output=True, timeout=12, check=False)
    if p.returncode or len(p.stdout) > 262144:
        raise ValueError('journal_unavailable')
    matches = []
    pattern = re.compile(
        r'KMJ CodeBridge stable update complete; version '
        r'([A-Za-z0-9.+_-]{1,80}), sequence ([0-9]{1,18}), '
        r'updated=(true|false)\.')
    for line in p.stdout.splitlines():
        row = json.loads(line)
        if row.get('_SYSTEMD_UNIT') != unit:
            continue
        message = row.get('MESSAGE')
        if isinstance(message, str):
            m = pattern.fullmatch(message)
            if m:
                matches.append((m.group(1), m.group(2), m.group(3)))
    if len(matches) != 1:
        raise ValueError('missing_or_ambiguous_cli_completion')
except (OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired,
        json.JSONDecodeError):
    print('CODEBRIDGE_SIGNED_JOB=NOT_PROVEN')
    sys.exit(2)
print('CODEBRIDGE_SIGNED_JOB=COMPLETED')
print('CODEBRIDGE_SIGNED_UPDATED=' + matches[0][2].upper())
print('CODEBRIDGE_SIGNED_VERSION=' + matches[0][0])
print('CODEBRIDGE_SIGNED_SEQUENCE=' + matches[0][1])
PY
then
  fail SIGNED_JOB_EXECUTION_UNVERIFIED
fi
printf 'CODEBRIDGE_ACTIVATION=RECHECK_LIVE_RELEASE_SHA_AND_OAUTH\n'
