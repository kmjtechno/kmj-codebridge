#!/usr/bin/env python3
"""Bounded, owner-approved V3 Supervisor rollover after natural socket idle.

Source-only until an independently signed broker is explicitly enrolled.
Never expose this as a generic MCP command or imply LIVE from a status ACK.
The existing owner_rollover_elite_v3_supervisors.py is the sole mutator.
"""
import hashlib
import os
from pathlib import Path
import re
import socket
import stat
import subprocess
import sys
import time
import types

CURRENT = Path("/opt/kmj-codebridge-stable/current")
RELATIVE = "scripts/production/owner_v3_supervisor_idle_rollover.py"
HELPER = "scripts/production/owner_rollover_elite_v3_supervisors.py"
# The protected source helper at signed sequence 138: fail closed if replaced.
HELPER_GIT_BLOB = "66207a2aa64135a0be24104c9603cfd87089a29c"
CONFIRM = "--confirm-owner-reviewed-v3-supervisor-idle-rollover"
SERVICES = (
    "kmj-codebridge-supervisor.service",
    "kmj-codebridge-dev-supervisor.service",
)
ATTEMPTS = 24
INTERVAL_SECONDS = 5


def require(ok, code):
    if not ok:
        raise ValueError(code)


def root_directory_chain(target):
    for parent in (target, *target.parents):
        info = os.lstat(parent)
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0
                and not info.st_mode & 0o022,
                "V3_IDLE_ROLLOVER_UNTRUSTED_PATH")


def pinned_helper():
    require(sys.platform == "linux" and os.geteuid() == 0
            and socket.gethostname().split(".")[0].lower() == "kmj-elite",
            "V3_IDLE_ROLLOVER_OWNER_HOST_REQUIRED")
    root_directory_chain(CURRENT.parent)
    pointer = os.lstat(CURRENT)
    require(stat.S_ISLNK(pointer.st_mode) and pointer.st_uid == 0
            and re.fullmatch(r"releases/0\.3\.2-[a-f0-9]{12}", os.readlink(CURRENT)),
            "V3_IDLE_ROLLOVER_SIGNED_POINTER_UNVERIFIED")
    source = CURRENT.resolve(strict=True)
    require(source.parent == CURRENT.parent / "releases"
            and Path(__file__).absolute() == source / RELATIVE,
            "V3_IDLE_ROLLOVER_EXACT_SIGNED_SOURCE_REQUIRED")
    root_directory_chain(source)
    path = source / HELPER
    root_directory_chain(path.parent)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        before = os.fstat(fd)
        require(stat.S_ISREG(before.st_mode) and before.st_uid == 0
                and before.st_nlink == 1 and not before.st_mode & 0o022
                and 1 <= before.st_size <= 100000,
                "V3_IDLE_ROLLOVER_HELPER_UNTRUSTED")
        data = bytearray()
        while len(data) < before.st_size:
            portion = os.read(fd, before.st_size - len(data))
            require(bool(portion), "V3_IDLE_ROLLOVER_HELPER_TRUNCATED")
            data.extend(portion)
        after = os.fstat(fd)
        require((before.st_dev, before.st_ino, before.st_size,
                 before.st_mtime_ns, before.st_ctime_ns)
                == (after.st_dev, after.st_ino, after.st_size,
                    after.st_mtime_ns, after.st_ctime_ns),
                "V3_IDLE_ROLLOVER_HELPER_CHANGED")
    finally:
        os.close(fd)
    data = bytes(data)
    git_blob = hashlib.sha1(b"blob " + str(len(data)).encode() + b"\0" + data).hexdigest()
    require(git_blob == HELPER_GIT_BLOB,
            "V3_IDLE_ROLLOVER_HELPER_PIN_MISMATCH")
    module = types.ModuleType("pinned_v3_rollover")
    module.__file__ = str(path)
    exec(compile(data, str(path), "exec"), module.__dict__)
    require(module.CONFIRM == "--confirm-owner-reviewed-v3-supervisor-rollover",
            "V3_IDLE_ROLLOVER_HELPER_CONFIRMATION_MISMATCH")
    return source, module


def fixed_service_observation():
    result = []
    for unit in SERVICES:
        child = subprocess.run(
            ["/usr/bin/systemctl", "show", "--no-pager", unit,
             "-p", "ActiveState", "-p", "MainPID"],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            text=True, timeout=4, check=False,
        )
        require(child.returncode == 0 and len(child.stdout) <= 1024,
                "V3_IDLE_ROLLOVER_SERVICE_UNVERIFIED")
        lines = child.stdout.strip().splitlines()
        require(len(lines) == 2 and set(x.split("=", 1)[0] for x in lines)
                == {"ActiveState", "MainPID"},
                "V3_IDLE_ROLLOVER_SERVICE_UNVERIFIED")
        fields = dict(x.split("=", 1) for x in lines)
        require(fields["ActiveState"] in ("active", "inactive", "failed")
                and re.fullmatch(r"[0-9]{1,10}", fields["MainPID"]),
                "V3_IDLE_ROLLOVER_SERVICE_UNVERIFIED")
        result.append((fields["ActiveState"], fields["MainPID"]))
    return all(state == "inactive" and pid == "0" for state, pid in result)


def transaction(argv, *, load=pinned_helper,
                observe=fixed_service_observation, pause=time.sleep):
    require(argv in ([], ["--apply", CONFIRM]),
            "V3_IDLE_ROLLOVER_EXPLICIT_ARGUMENTS_REQUIRED")
    source, module = load()
    if not argv:
        outcome = module.run([])
        require(outcome == 0, "V3_IDLE_ROLLOVER_PREFLIGHT_UNVERIFIED")
        print("V3_IDLE_ROLLOVER=DRY_RUN_UNCHANGED")
        return outcome
    # Inspect metadata only; do not RPC, stop, kill, disable or restart sockets.
    for attempt in range(ATTEMPTS):
        require(CURRENT.resolve(strict=True) == source,
                "V3_IDLE_ROLLOVER_SIGNED_SOURCE_CHANGED")
        if observe() and observe():
            # The signed helper acquires the V3 lock and repeats every process,
            # archive, live release, predecessor and drop-in guard on apply.
            preflight = module.run([])
            require(preflight == 0,
                    "V3_IDLE_ROLLOVER_PREFLIGHT_UNVERIFIED")
            require(CURRENT.resolve(strict=True) == source,
                    "V3_IDLE_ROLLOVER_SIGNED_SOURCE_CHANGED")
            outcome = module.run(["--apply", module.CONFIRM])
            require(outcome == 0, "V3_IDLE_ROLLOVER_APPLY_UNVERIFIED")
            print("V3_IDLE_ROLLOVER=OWNER_GUARDED_CONFIG_VERIFIED")
            print("V3_IDLE_ROLLOVER_SUPERVISOR_RESTARTED=NO")
            print("V3_IDLE_ROLLOVER_LIVE_RPC=NOT_CLAIMED")
            return 0
        if attempt < ATTEMPTS - 1:
            pause(INTERVAL_SECONDS)
    raise ValueError("V3_IDLE_ROLLOVER_SUPERVISOR_REMAINS_ACTIVE")


if __name__ == "__main__":
    try:
        raise SystemExit(transaction(sys.argv[1:]))
    except Exception as error:
        code = str(error)
        if not re.fullmatch(r"[A-Z][A-Z0-9_]{3,100}", code):
            code = "V3_IDLE_ROLLOVER_OPERATION_UNVERIFIED"
        print("V3_IDLE_ROLLOVER_BLOCKER=" + code)
        raise SystemExit(2) from None
