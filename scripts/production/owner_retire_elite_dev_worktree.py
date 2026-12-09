#!/usr/bin/env python3
"""Local owner-directed, offline retirement for the dedicated Elite dev agent.

Run ONLY from an independently verified signed stable release, as kmjdev,
after the owner drains and stops the dev agent. Never stop/restart any unit,
change configuration, remove a stale guard, sign, or deploy. The existing
agent lock mutation guard excludes cooperating agent startup during the move.
Independent external writers must also be quiesced by the owner.
"""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import pwd
import socket
import stat
import subprocess
import sys
import tempfile

CONFIG = Path("/etc/kmj-codebridge-dev/agent.json")
UNIT = "kmj-codebridge-dev.service"
RELEASES = Path("/opt/kmj-codebridge-stable/releases")
CURRENT = RELEASES.parent / "current"
CONFIRM = "--confirm-owner-drained-offline-dev-lane"
KEYS = ("Id", "LoadState", "ActiveState", "SubState", "MainPID", "Job",
        "User", "Group", "FragmentPath", "NeedDaemonReload")


def need(ok, reason):
    if not ok:
        raise ValueError(reason)


def private_bytes(file, uid):
    fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    try:
        s = os.fstat(fd)
        need(stat.S_ISREG(s.st_mode) and s.st_uid == uid and s.st_nlink == 1
             and stat.S_IMODE(s.st_mode) == 0o600 and 0 < s.st_size <= 1048576,
             "DEV_LANE_CONFIG_UNTRUSTED")
        raw = bytearray()
        while len(raw) < s.st_size:
            part = os.read(fd, s.st_size - len(raw))
            need(part, "DEV_LANE_CONFIG_CHANGED")
            raw.extend(part)
        fields = lambda v: (v.st_dev, v.st_ino, v.st_uid, v.st_mode, v.st_nlink,
                            v.st_size, v.st_mtime_ns, v.st_ctime_ns)
        need(fields(s) == fields(os.fstat(fd)) == fields(os.lstat(file)),
             "DEV_LANE_CONFIG_CHANGED")
        return bytes(raw)
    finally:
        os.close(fd)


def scope(raw):
    cfg = json.loads(raw)
    projects = cfg.get("projects")
    need(cfg.get("id") == "kmj-codebridge-elite"
         and type(projects) is list and len(projects) == 1
         and projects[0].get("id") == "kmj-codebridge"
         and projects[0].get("writable") is True, "DEV_LANE_SCOPE_INVALID")
    state = Path(cfg["stateDir"])
    root = Path(projects[0]["root"])
    base = Path(cfg.get("laneBaseDir") or state / "isolated-worktrees")
    for value in (state, root, base):
        need(value.is_absolute() and value.resolve(strict=True) == value,
             "DEV_LANE_SCOPE_INVALID")
    return state, root, base / "kmj-codebridge", state / "retained-dev-worktrees"


def service_status():
    proc = subprocess.run(["/usr/bin/systemctl", "show", UNIT, "--no-pager",
                           "--property=" + ",".join(KEYS)], stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL,
                          env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"},
                          timeout=10, check=False)
    need(proc.returncode == 0 and len(proc.stdout) <= 8192,
         "DEV_LANE_SERVICE_READ_FAILED")
    values = {}
    for line in proc.stdout.decode("utf-8", "strict").splitlines():
        key, sep, value = line.partition("=")
        need(sep and key in KEYS and key not in values, "DEV_LANE_SERVICE_INVALID")
        values[key] = value
    return values


def verify_stopped(values):
    need(set(values) == set(KEYS) and values["Id"] == UNIT
         and values["LoadState"] == "loaded" and values["ActiveState"] == "inactive"
         and values["SubState"] == "dead" and values["MainPID"] == "0"
         and values["Job"] in ("", "0", "0 /")
         and values["User"] == "kmjdev" and values["Group"] == "kmjdev"
         and values["FragmentPath"] == "/etc/systemd/system/" + UNIT
         and values["NeedDaemonReload"] == "no", "DEV_LANE_AGENT_NOT_STOPPED")


def signed_source():
    source = Path(__file__).resolve(strict=True).parents[2]
    need(source.parent == RELEASES and CURRENT.is_symlink()
         and CURRENT.resolve(strict=True) == source, "DEV_LANE_SIGNED_CURRENT_REQUIRED")
    file = source / "scripts/production/elite_lossless_worktree_retirement.py"
    for parent in (file.parent, *file.parent.parents):
        st = parent.lstat()
        need(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022,
             "DEV_LANE_SOURCE_PARENT_UNTRUSTED")
    st = file.lstat()
    need(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and st.st_nlink == 1
         and not st.st_mode & 0o022, "DEV_LANE_SOURCE_UNTRUSTED")
    spec = importlib.util.spec_from_file_location("retirement", file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def identity(folder):
    s = folder.lstat()
    need(stat.S_ISDIR(s.st_mode) and s.st_uid == os.geteuid()
         and stat.S_IMODE(s.st_mode) == 0o700
         and folder.resolve(strict=True) == folder, "DEV_LANE_GUARD_UNTRUSTED")
    return s.st_dev, s.st_ino


def journal_write(path, record, core):
    """Atomically publish a private, durable, create-only recovery record."""
    fd, stage = tempfile.mkstemp(prefix=".retirement-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb", closefd=False) as stream:
            stream.write((json.dumps(record, sort_keys=True) + "\n").encode())
            stream.flush()
        os.fchmod(fd, 0o600)
        os.fsync(fd)
        os.link(stage, path, follow_symlinks=False)
        os.unlink(stage)
        core.sync(path.parent)
    finally:
        os.close(fd)
        if os.path.lexists(stage):
            os.unlink(stage)


def run_offline(core, state, root, active, archive, lane, head, check_owner):
    """Acquire the existing agent lock mutation guard; never recover stale locks."""
    check_owner()
    identity(state)
    guard = state / "agent.lock.mutation"
    lock = state / "agent.lock"
    need(not os.path.lexists(lock), "DEV_LANE_AGENT_LOCK_PRESENT")
    guard.mkdir(mode=0o700)
    os.chmod(guard, 0o700)
    recorded = identity(guard)
    core.sync(state)

    def check():
        check_owner()
        need(identity(guard) == recorded and not os.path.lexists(lock),
             "DEV_LANE_MAINTENANCE_LOST")

    # A failed or ambiguous transaction retains the original guard. The owner
    # must reconcile the registered lane and guard before starting the agent.
    check()
    if not os.path.lexists(archive):
        archive.mkdir(mode=0o700)
        core.sync(state)
    identity(archive)
    # Keep the journal outside the active lane inventory. The guard remains
    # present if a crash occurs before either durable record is completed.
    journal = state / "dev-retirement-journal"
    if not os.path.lexists(journal):
        journal.mkdir(mode=0o700)
        core.sync(state)
    identity(journal)
    need(core.LANE.fullmatch(lane) and core.SHA.fullmatch(head),
         "DEV_LANE_INPUT_INVALID")
    stem = lane + "-" + head
    intent = journal / (stem + ".intent.json")
    complete = journal / (stem + ".complete.json")
    need(not os.path.lexists(intent) and not os.path.lexists(complete),
         "DEV_LANE_JOURNAL_EXISTS")
    record = {"schema": 1, "laneId": lane, "head": head,
              "source": str(active / lane), "destination": str(archive / stem),
              "guardDevice": recorded[0], "guardInode": recorded[1]}
    check()
    journal_write(intent, {**record, "phase": "MOVE_INTENT"}, core)
    check()
    result = core.retire(root, active, archive, lane, head, check)
    check()
    need(result.get("state") == "RETAINED_LOCKED_WORKTREE"
         and result.get("activeSlotReleased") is True
         and result.get("dataDeleted") is False, "DEV_LANE_RESULT_UNVERIFIED")
    journal_write(complete, {**record, "phase": "RETAINED_LOCKED_WORKTREE"}, core)
    check()
    guard.rmdir()
    core.sync(state)
    return result


def main(argv):
    need(len(argv) == 3 and argv[2] == CONFIRM, "DEV_LANE_OWNER_CONFIRM_REQUIRED")
    need(sys.platform == "linux" and socket.gethostname().split(".")[0].lower() == "kmj-elite"
         and os.geteuid() != 0 and os.geteuid() == pwd.getpwnam("kmjdev").pw_uid,
         "DEV_LANE_OWNER_HOST_REQUIRED")
    raw = private_bytes(CONFIG, os.geteuid())
    state, root, active, archive = scope(raw)
    digest = hashlib.sha256(raw).digest()

    def check_owner():
        verify_stopped(service_status())
        need(hashlib.sha256(private_bytes(CONFIG, os.geteuid())).digest() == digest,
             "DEV_LANE_CONFIG_CHANGED")

    core = signed_source()
    need(core.LANE.fullmatch(argv[0]) and core.SHA.fullmatch(argv[1]),
         "DEV_LANE_INPUT_INVALID")
    result = run_offline(core, state, root, active, archive, argv[0], argv[1], check_owner)
    print(json.dumps({**result, "agentRestarted": False, "productionMutation": False}))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv[1:]))
    except Exception:
        # Never leak config, paths, job logs or secrets; no automatic unlock.
        print("DEV_LANE_RETIREMENT=BLOCKED_OWNER_RECONCILIATION_REQUIRED")
        raise SystemExit(2) from None
