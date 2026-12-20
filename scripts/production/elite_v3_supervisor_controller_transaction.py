"""Durable single-controller replacement core for V3 migration.

Not a host installer or authorization boundary. The existing reviewed owner
host adapter must hold both release and signer fences and provide independent
guard readback before each mutation. This core never changes dependency pins,
policy, enrollment, runtime pointers, systemd units, or signing state.
"""
import hashlib
import json
import os
from pathlib import Path
import tempfile

OLD = "cb6c4e730264db3f3949836ff5e5de1897995295e1e6094f1982ee5b8faa3828"
NEW = "05e21f0d7f141e9471b17d292c57d85c6872b3058250db528fa3a1bd83510412"


class Blocked(Exception):
    pass


def need(ok, code):
    if not ok:
        raise Blocked(code)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def encode(record):
    return (json.dumps(record, separators=(",", ":")) + "\n").encode()


def replace_controller(helper, target, before, candidate, check):
    """Apply one exact replacement or restore the verified original.

    The check callback must independently re-observe the held host fences,
    unchanged enrolled dependencies, gateway and systemd state. Never retry
    an ambiguous terminal write or remove retained recovery evidence.
    """
    target = Path(target)
    need(digest(before["data"]) == OLD and before["mode"] == 0o644
         and digest(candidate) == NEW, "V3_SUPERVISOR_TRANSACTION_BYTES_INVALID")
    check(before)
    need(helper.snapshot(target) == before, "V3_SUPERVISOR_TARGET_CHANGED")
    stage = Path(tempfile.mkdtemp(prefix=".v3-supervisor-transaction-", dir=target.parent))
    os.chmod(stage, 0o700)
    helper.sync_directory(target.parent)
    backup = stage / "controller.original.py"
    pending = stage / "controller.pending.py"
    original = helper.exclusive(backup, before["data"], 0o600)
    staged = helper.exclusive(pending, candidate, before["mode"])
    need(staged["identity"][0] == before["identity"][0],
         "V3_SUPERVISOR_FILESYSTEM_CHANGED")
    helper.exclusive(stage / "prepared.json", encode({
        "schema": 1, "state": "PREPARED",
        "originalSha256": OLD, "candidateSha256": NEW,
        "originalIdentity": list(before["identity"]),
        "backupIdentity": list(original["identity"]),
        "candidateIdentity": list(staged["identity"]),
    }), 0o600)
    check(before)
    need(helper.snapshot(target) == before and helper.snapshot(pending) == staged
         and helper.snapshot(backup, private=True) == original,
         "V3_SUPERVISOR_PREPARED_CHANGED")
    try:
        os.replace(pending, target)
        helper.sync_directory(target.parent)
        helper.sync_directory(stage)
        after = helper.snapshot(target)
        need(helper.same_replacement(after, staged),
             "V3_SUPERVISOR_REPLACEMENT_UNVERIFIED")
        check(after)
    except Exception:
        # Only our own exact staged inode (or unchanged original) is eligible.
        # Unknown state or a lost fence retains the journal and backup.
        current = helper.snapshot(target)
        need(current == before or helper.same_replacement(current, staged),
             "V3_SUPERVISOR_RECOVERY_TARGET_CHANGED")
        need(helper.snapshot(backup, private=True) == original,
             "V3_SUPERVISOR_RECOVERY_BACKUP_CHANGED")
        check(current)
        if current != before:
            restore = stage / "controller.rollback.py"
            restored = helper.exclusive(restore, original["data"], before["mode"])
            need(restored["identity"][0] == before["identity"][0],
                 "V3_SUPERVISOR_FILESYSTEM_CHANGED")
            helper.exclusive(stage / "rollback-prepared.json", encode({
                "schema": 1, "state": "ROLLBACK_PREPARED",
                "priorIdentity": list(current["identity"]),
                "restorationIdentity": list(restored["identity"]),
                "sha256": OLD,
            }), 0o600)
            check(current)
            need(helper.snapshot(target) == current
                 and helper.snapshot(restore) == restored
                 and helper.snapshot(backup, private=True) == original,
                 "V3_SUPERVISOR_RECOVERY_TARGET_CHANGED")
            os.replace(restore, target)
            helper.sync_directory(target.parent)
            helper.sync_directory(stage)
            current = helper.snapshot(target)
            need(helper.same_replacement(current, restored),
                 "V3_SUPERVISOR_ROLLBACK_UNVERIFIED")
        check(current)
        terminal = stage / "rolled-back.json"
        terminal_bytes = encode({"schema": 1, "state": "ROLLED_BACK", "sha256": OLD,
                                 "identity": list(current["identity"])})
        record = helper.exclusive(terminal, terminal_bytes, 0o600)
        check(current)
        need(helper.snapshot(terminal, private=True) == record
             and helper.snapshot(target) == current,
             "V3_SUPERVISOR_TERMINAL_CHANGED")
        return {"state": "ROLLED_BACK", "target": current, "backup": stage}
    # Commit errors are not rollback authority: terminal may already be durable.
    terminal = stage / "committed.json"
    terminal_bytes = encode({"schema": 1, "state": "REPLACEMENTS_VERIFIED",
                             "sha256": NEW, "identity": list(after["identity"])})
    record = helper.exclusive(terminal, terminal_bytes, 0o600)
    check(after)
    need(helper.snapshot(terminal, private=True) == record
         and helper.snapshot(target) == after,
         "V3_SUPERVISOR_TERMINAL_CHANGED")
    return {"state": "REPLACEMENTS_VERIFIED", "target": after, "backup": stage}
