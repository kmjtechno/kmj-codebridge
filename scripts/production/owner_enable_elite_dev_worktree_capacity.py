#!/usr/bin/env python3
"""Owner-local, offline capacity enrollment for the dedicated Elite dev agent.

This is a bounded configuration change, not a new license or execution grant.
Run from the independently verified signed current runtime as kmjdev after
draining and stopping the dedicated dev agent. No other service is changed.
The owner must start the agent and verify the live 8-lane readback separately.
"""
import copy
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
NODE = Path("/opt/kmj-codebridge-node/bin/node")
CONFIRM = "--confirm-owner-drained-dev-capacity-eight"


def need(ok, reason):
    if not ok:
        raise ValueError(reason)


def candidate(raw):
    original = json.loads(raw)
    projects = original.get("projects")
    need(original.get("id") == "kmj-codebridge-elite"
         and type(projects) is list and len(projects) == 1
         and projects[0].get("id") == "kmj-codebridge"
         and projects[0].get("writable") is True, "DEV_CAPACITY_SCOPE_INVALID")
    need("eliteDevExtraWorktrees" not in original
         or type(original["eliteDevExtraWorktrees"]) is bool,
         "DEV_CAPACITY_CONFIG_INVALID")
    desired = copy.deepcopy(original)
    desired["eliteDevExtraWorktrees"] = True
    return original, desired


def fields(s):
    return (s.st_dev, s.st_ino, s.st_uid, s.st_gid, s.st_mode, s.st_nlink,
            s.st_size, s.st_mtime_ns, s.st_ctime_ns)


def private_snapshot(file):
    fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    try:
        st = os.fstat(fd)
        need(stat.S_ISREG(st.st_mode) and st.st_uid == os.geteuid()
             and st.st_nlink == 1 and stat.S_IMODE(st.st_mode) == 0o600
             and 0 < st.st_size <= 1048576, "DEV_CAPACITY_CONFIG_UNTRUSTED")
        buf = bytearray()
        while len(buf) < st.st_size:
            part = os.read(fd, st.st_size - len(buf))
            need(part, "DEV_CAPACITY_CONFIG_CHANGED")
            buf.extend(part)
        need(fields(st) == fields(os.fstat(fd)) == fields(file.lstat()),
             "DEV_CAPACITY_CONFIG_CHANGED")
        return {"raw": bytes(buf), "fields": fields(st), "gid": st.st_gid,
                "identity": (st.st_dev, st.st_ino, st.st_uid)}
    finally:
        os.close(fd)


def private_directory(folder):
    st = folder.lstat()
    need(folder.is_absolute() and folder.resolve(strict=True) == folder
         and stat.S_ISDIR(st.st_mode) and st.st_uid == os.geteuid()
         and stat.S_IMODE(st.st_mode) == 0o700, "DEV_CAPACITY_DIRECTORY_UNTRUSTED")
    return st.st_dev, st.st_ino


def sync(folder):
    fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def exclusive(file, raw, gid):
    fd = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        os.fchmod(fd, 0o600)
        os.fchown(fd, -1, gid)
        with os.fdopen(fd, "wb", closefd=False) as stream:
            stream.write(raw)
            stream.flush()
        os.fsync(fd)
    finally:
        os.close(fd)
    sync(file.parent)
    result = private_snapshot(file)
    need(result["raw"] == raw and result["gid"] == gid,
         "DEV_CAPACITY_WRITE_UNVERIFIED")
    return result


def same_inode_bytes(actual, expected):
    return (actual["identity"] == expected["identity"]
            and actual["raw"] == expected["raw"] and actual["gid"] == expected["gid"])


def apply_offline(file, state, validate, owner_check):
    """Durable one-file change under the existing agent startup guard."""
    parent_id = private_directory(file.parent)
    state_id = private_directory(state)
    before = private_snapshot(file)
    old, new = candidate(before["raw"])
    need(Path(old["stateDir"]) == state, "DEV_CAPACITY_STATE_CHANGED")
    validate(new)
    if old == new:
        return {"state": "ALREADY_CONFIGURED", "configurationChanged": False}
    owner_check()
    guard = state / "agent.lock.mutation"
    lock = state / "agent.lock"
    need(not os.path.lexists(lock), "DEV_CAPACITY_AGENT_LOCK_PRESENT")
    guard.mkdir(mode=0o700)
    guard_id = private_directory(guard)
    sync(state)

    def check(expected):
        owner_check()
        need(private_directory(state) == state_id
             and private_directory(file.parent) == parent_id
             and private_directory(guard) == guard_id
             and not os.path.lexists(lock)
             and private_snapshot(file) == expected, "DEV_CAPACITY_GUARD_CHANGED")

    check(before)
    stage = Path(tempfile.mkdtemp(prefix=".dev-capacity-eight-", dir=file.parent))
    os.chmod(stage, 0o700)
    sync(file.parent)
    backup = stage / "agent.original.json"
    pending = stage / "agent.pending.json"
    saved = exclusive(backup, before["raw"], before["gid"])
    raw = (json.dumps(new, indent=2, ensure_ascii=True) + "\n").encode()
    staged = exclusive(pending, raw, before["gid"])
    check(before)
    need(private_snapshot(backup) == saved and private_snapshot(pending) == staged,
         "DEV_CAPACITY_STAGE_CHANGED")
    # If the replacement is uncertain, retain the private original and startup
    # guard; never silently retry, overwrite another owner's edit or restart.
    os.replace(pending, file)
    sync(file.parent)
    sync(stage)
    after = private_snapshot(file)
    need(same_inode_bytes(after, staged), "DEV_CAPACITY_REPLACEMENT_UNVERIFIED")
    check(after)
    validate(json.loads(after["raw"]))
    check(after)
    need(private_snapshot(backup) == saved, "DEV_CAPACITY_BACKUP_CHANGED")
    guard.rmdir()
    sync(state)
    return {"state": "CONFIGURED_EIGHT", "configurationChanged": True,
            "privateBackup": stage.name}


def stopped_service():
    names = ("Id", "LoadState", "ActiveState", "SubState", "MainPID", "Job",
             "User", "Group", "FragmentPath", "NeedDaemonReload")
    p = subprocess.run(["/usr/bin/systemctl", "show", UNIT, "--no-pager",
                        "--property=" + ",".join(names)], stdout=subprocess.PIPE,
                       stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL,
                       env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"},
                       timeout=10, check=False)
    need(p.returncode == 0 and len(p.stdout) <= 8192, "DEV_CAPACITY_SERVICE_INVALID")
    props = {}
    for line in p.stdout.decode("utf-8", "strict").splitlines():
        k, sep, v = line.partition("=")
        need(sep and k in names and k not in props, "DEV_CAPACITY_SERVICE_INVALID")
        props[k] = v
    need(set(props) == set(names) and props["Id"] == UNIT
         and props["LoadState"] == "loaded" and props["ActiveState"] == "inactive"
         and props["SubState"] == "dead" and props["MainPID"] == "0"
         and props["Job"] in ("", "0", "0 /") and props["User"] == "kmjdev"
         and props["Group"] == "kmjdev"
         and props["FragmentPath"] == "/etc/systemd/system/" + UNIT
         and props["NeedDaemonReload"] == "no", "DEV_CAPACITY_AGENT_NOT_STOPPED")


def trusted_runtime():
    source = Path(__file__).resolve(strict=True).parents[2]
    need(source.parent == RELEASES and CURRENT.is_symlink()
         and CURRENT.resolve(strict=True) == source, "DEV_CAPACITY_SIGNED_CURRENT_REQUIRED")
    for file in (source / "src/config.js", source / "src/worktree-lanes.js", NODE.resolve(strict=True)):
        for parent in file.parents:
            s = parent.lstat()
            need(stat.S_ISDIR(s.st_mode) and s.st_uid == 0 and not s.st_mode & 0o022,
                 "DEV_CAPACITY_RUNTIME_UNTRUSTED")
        s = file.lstat()
        need(stat.S_ISREG(s.st_mode) and s.st_uid == 0 and not s.st_mode & 0o022,
             "DEV_CAPACITY_RUNTIME_UNTRUSTED")
    return source


def validate_runtime(source, cfg):
    # Actual enrolled schema AND active runtime's capacity function must agree.
    # No config content or validation errors are printed.
    js = """import fs from 'node:fs';
import { enrolledAgentSchema } from './src/config.js';
import { configuredWorktreeLaneLimit } from './src/worktree-lanes.js';
const cfg=enrolledAgentSchema.parse(JSON.parse(fs.readFileSync(0,'utf8')));
if(configuredWorktreeLaneLimit(cfg)!==8)process.exit(2);
"""
    p = subprocess.run([str(NODE), "--input-type=module", "-e", js],
                       input=json.dumps(cfg).encode(), cwd=source,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                       env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"},
                       timeout=20, check=False)
    need(p.returncode == 0, "DEV_CAPACITY_ACTIVE_SCHEMA_REJECTED")


def main(argv):
    need(argv in ([], ["--apply", CONFIRM]), "DEV_CAPACITY_OWNER_CONFIRM_REQUIRED")
    need(sys.platform == "linux" and socket.gethostname().split(".")[0].lower() == "kmj-elite"
         and os.geteuid() != 0 and os.geteuid() == pwd.getpwnam("kmjdev").pw_uid,
         "DEV_CAPACITY_OWNER_HOST_REQUIRED")
    source = trusted_runtime()
    original, desired = candidate(private_snapshot(CONFIG)["raw"])
    validate_runtime(source, desired)
    if not argv:
        print(json.dumps({"state": "ALREADY_CONFIGURED" if original == desired
                          else "CONFIGURATION_CANDIDATE", "configurationChanged": False,
                          "liveCapacityVerified": False}))
        return 0
    stopped_service()
    result = apply_offline(CONFIG, Path(original["stateDir"]),
                           lambda cfg: validate_runtime(source, cfg), stopped_service)
    print(json.dumps({**result, "agentRestarted": False, "liveCapacityVerified": False,
                      "additionalExecutionSlots": False}))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv[1:]))
    except Exception:
        print("DEV_CAPACITY=BLOCKED_OWNER_RECONCILIATION_REQUIRED")
        raise SystemExit(2) from None
