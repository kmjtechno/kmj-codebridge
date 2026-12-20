"""Offline successor builder for the existing Universal Release dispatcher.

The generated candidate is NOT installed or approved. Preserve the enrolled
predecessor and its installer pins. This adds no parallel signing authority.
"""
import hashlib

PREDECESSOR_SHA256 = "ba82d12ce71542d75982ba3e4065f87b24b687ee2c2eab8ff88285a6bfc29fb1"

BEFORE = """    require(timer == 'ACTIVE', 'V3_AUTOMATIC_CONTROLLER_NOT_ACTIVE')
    raise Blocked('V3_AUTOMATIC_CONTROLLER_OWNS_RELEASE')
"""

AFTER = """    require(timer == 'ACTIVE', 'V3_AUTOMATIC_CONTROLLER_NOT_ACTIVE')
    # The existing V3 controller follows its own enrolled main policy.
    # Never pretend that a request with a pinned SHA can bind that controller.
    require(sha is None, 'V3_AUTOMATIC_CONTROLLER_OWNS_RELEASE')
    require(record is not None and record['phase'] in ('idle', 'live'),
            'V3_TRANSACTION_REQUIRES_EXISTING_CONTROLLER_RECOVERY')
    env = {'PATH': '/usr/bin:/bin', 'LC_ALL': 'C', 'SYSTEMD_PAGER': 'cat'}
    unit = 'kmj-codebridge-artifact-release-v3.service'
    bound = subprocess.run(
        ['/usr/bin/systemctl', 'show', V3_TIMER, '-p', 'Unit', '--value'],
        capture_output=True, text=True, timeout=10, cwd='/', env=env, check=False)
    require(bound.returncode == 0 and bound.stdout.strip() == unit,
            'V3_TIMER_TARGET_UNVERIFIED')
    loaded = subprocess.run(
        ['/usr/bin/systemctl', 'show', unit, '-p', 'LoadState', '-p', 'NeedDaemonReload'],
        capture_output=True, text=True, timeout=10, cwd='/', env=env, check=False)
    require(loaded.returncode == 0 and
            sorted(loaded.stdout.splitlines()) == ['LoadState=loaded', 'NeedDaemonReload=no'],
            'V3_SERVICE_UNVERIFIED')
    invoke_fixed(['/usr/bin/systemctl', 'start', '--no-block', unit], 15, env)
    print('FAST_RELEASE=V3_REQUEST_ACCEPTED_NOT_LIVE_ATTESTED')
    print('CODEBRIDGE_REQUEST_SCOPE=ENROLLED_CURRENT_MAIN_POLICY_NOT_PINNED')
"""


def build_candidate(predecessor):
    if type(predecessor) is not bytes or hashlib.sha256(predecessor).hexdigest() != PREDECESSOR_SHA256:
        raise ValueError("UNIVERSAL_RELEASE_PREDECESSOR_MISMATCH")
    before = BEFORE.encode("utf-8")
    if predecessor.count(before) != 1:
        raise ValueError("UNIVERSAL_RELEASE_PATCH_ANCHOR_MISMATCH")
    candidate = predecessor.replace(before, AFTER.encode("utf-8"))
    compile(candidate, "<universal-release-successor>", "exec")
    return candidate
