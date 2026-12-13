#!/usr/bin/env python3
"""Elite-only owner operation: align two existing socket Supervisors to signed V3.
Default: read-only. No service restart, socket ACL change, signer, key or new
release authority. Existing drop-ins remain the rollback baseline.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import stat
import subprocess
import sys
import tempfile
import types

REV = "4c7d013c8f2e7ba89f96012270162e0f08890740"
SOURCE = Path("/opt/kmj-codebridge-stable/releases/0.3.2-" + REV[:12])
CURRENT = Path("/opt/kmj-codebridge-stable/current")
NODE = "/opt/kmj-codebridge-node/bin/node"
HELPER = SOURCE / "scripts/production/owner_install_elite_dev_supervisor.py"
HELPER_BLOB = "d62ab1a0c2f03eb92268e2be9f415c5925f0ad52"
CLI_BLOB = "4feb083042e770f5edfd9c38b2cf1bb2083d3e06"
SUP_BLOB = "332f75c8e580d4600abedda5580e61ab455f3d4d"
STATE = Path("/var/lib/kmj-codebridge-release/artifact-v3-state.json")
GW = "kmj-codebridge-gateway-stage.service"
TIMER = "kmj-codebridge-artifact-release-v3.timer"
UNITS = (
    ("PRODUCTION", "kmj-codebridge-supervisor.service",
     "kmj-codebridge-supervisor.socket", ("", "root")),
    ("DEVELOPMENT", "kmj-codebridge-dev-supervisor.service",
     "kmj-codebridge-dev-supervisor.socket", ("kmjdev",)),
)
DROP = "zzzzzzzzzzzzzzzzzz-kmj-v3-4c7d-exact-supervisor.conf"
CONFIRM = "--confirm-owner-reviewed-v3-supervisor-alignment"
UNDO = "--confirm-owner-reviewed-v3-supervisor-rollback"
OLD = re.compile(r"/opt/kmj-codebridge-stable/releases/[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}-[a-f0-9]{12}\Z")
FIELDS = ("Id", "LoadState", "Type", "User", "Group", "Environment",
          "WorkingDirectory", "ExecStart", "DropInPaths", "ActiveState",
          "MainPID", "NeedDaemonReload", "FragmentPath", "NoNewPrivileges",
          "PrivateNetwork", "ProtectSystem", "ProtectHome",
          "CapabilityBoundingSet", "AmbientCapabilities",
          "RestrictAddressFamilies")
FROZEN = ("Id", "LoadState", "Type", "User", "Group", "Environment",
          "FragmentPath", "NoNewPrivileges", "PrivateNetwork",
          "ProtectSystem", "ProtectHome", "CapabilityBoundingSet",
          "AmbientCapabilities", "RestrictAddressFamilies")

class Blocked(Exception):
    pass

def need(ok, reason):
    if not ok:
        raise Blocked(reason)

def root_read(p, cap=100000, private=False):
    for q in reversed(p.parents):
        a = os.lstat(q)
        need(stat.S_ISDIR(a.st_mode) and a.st_uid == 0 and not (a.st_mode & 0o022),
             "V3_SOURCE_PARENT_NOT_ROOT_TRUSTED")
    fd = os.open(p, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        st = os.fstat(fd)
        need(stat.S_ISREG(st.st_mode) and st.st_nlink == 1 and st.st_uid == 0
             and not st.st_mode & 0o022 and 0 < st.st_size <= cap,
             "V3_SOURCE_FILE_NOT_ROOT_TRUSTED")
        if private:
            need(stat.S_IMODE(st.st_mode) == 0o600, "V3_PRIVATE_MODE_INVALID")
        data = bytearray()
        while len(data) < st.st_size:
            chunk = os.read(fd, st.st_size - len(data))
            need(bool(chunk), "V3_SOURCE_TRUNCATED")
            data.extend(chunk)
        after = os.fstat(fd)
        need((st.st_dev, st.st_ino, st.st_size, st.st_ctime_ns, st.st_mtime_ns)
             == (after.st_dev, after.st_ino, after.st_size,
                 after.st_ctime_ns, after.st_mtime_ns), "V3_SOURCE_RACED")
        return bytes(data)
    finally:
        os.close(fd)

def git_blob(raw):
    return hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest()

def attest_signed_source():
    need(CURRENT.is_symlink() and CURRENT.resolve(strict=True) == SOURCE,
         "V3_SIGNED_CURRENT_POINTER_MISMATCH")
    raw = root_read(HELPER)
    need(git_blob(raw) == HELPER_BLOB, "V3_SIGNED_HELPER_BLOB_MISMATCH")
    helper = types.ModuleType("owner_signed_helper")
    helper.__file__ = str(HELPER)
    exec(compile(raw, str(HELPER), "exec"), helper.__dict__)
    source, version = helper.signed_source(REV)
    need(source == SOURCE and version == "0.3.2", "V3_SIGNED_RELEASE_UNVERIFIED")
    need(git_blob(root_read(SOURCE / "src/cli.js")) == CLI_BLOB
         and git_blob(root_read(SOURCE / "src/supervisor.js")) == SUP_BLOB,
         "V3_IMMUTABLE_CODE_CHANGED")
    state = json.loads(root_read(STATE, 16384, private=True))
    need(state.get("phase") == "live" and isinstance(state.get("release"), dict)
         and state["release"].get("revision") == REV,
         "V3_CONTROLLER_NOT_LIVE")
    return source

def systemctl(args):
    cmd = ["/usr/bin/systemctl"] + args
    result = subprocess.run(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, timeout=30, check=False,
                            env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin",
                                 "LC_ALL": "C", "SYSTEMD_PAGER": "cat"})
    need(result.returncode == 0 and len(result.stdout) <= 30000,
         "V3_SYSTEMD_OPERATION_FAILED")
    return result.stdout.decode("utf-8", "strict")

def show(unit, fields=FIELDS):
    raw = systemctl(["show", "--no-pager", unit] +
                    ["--property=" + p for p in fields])
    props = {}
    for line in raw.splitlines():
        key, sep, value = line.partition("=")
        need(sep and key in fields and key not in props,
             "V3_UNIT_PROPERTY_UNEXPECTED")
        props[key] = value
    need(set(props) == set(fields), "V3_UNIT_PROPERTIES_INCOMPLETE")
    return props

def exec_argv(value):
    matches = re.findall(r"(?:^|[;{])\s*argv\[\]=([^;{}]+);", value)
    need(len(matches) == 1, "V3_UNIT_EXEC_AMBIGUOUS")
    return matches[0].strip()

def cmd(source):
    return NODE + " " + str(source) + "/src/cli.js supervisor"

def content():
    return ("# Exact reviewed signed V3 alignment; old drop-ins retained\n"
            "[Service]\nWorkingDirectory=" + str(SOURCE) + "\n"
            "ExecStart=\nExecStart=" + cmd(SOURCE) + "\n").encode()

def inventory(unit, aligned=False):
    folder = Path("/etc/systemd/system") / (unit + ".d")
    # Original dev installer makes direct units without a service.d folder.
    # Only that exact baseline may have an absent directory.
    parent = os.lstat(folder.parent)
    need(stat.S_ISDIR(parent.st_mode) and parent.st_uid == 0
         and not parent.st_mode & 0o022,
         "V3_DROPIN_PARENT_NOT_ROOT_TRUSTED")
    exists = os.path.lexists(folder)
    if not exists:
        need(unit == "kmj-codebridge-dev-supervisor.service" and not aligned,
             "V3_DROPIN_DIRECTORY_MISSING")
        return folder
    a = os.lstat(folder)
    need(stat.S_ISDIR(a.st_mode) and a.st_uid == 0 and not a.st_mode & 0o022,
         "V3_DROPIN_FOLDER_NOT_ROOT_TRUSTED")
    files = sorted(x for x in os.listdir(folder) if x.endswith(".conf"))
    need(len(files) < 100
         and (files or unit == "kmj-codebridge-dev-supervisor.service")
         and all(re.fullmatch(r"[A-Za-z0-9_.-]+\.conf", x) for x in files),
         "V3_DROPIN_INVENTORY_UNEXPECTED")
    for x in files:
        root_read(folder / x, 16384)
    if aligned:
        need(files[-1] == DROP, "V3_NEW_DROPIN_NOT_LAST")
        need(root_read(folder / DROP, 16384) == content(),
             "V3_NEW_DROPIN_CHANGED")
    else:
        need(DROP not in files and (not files or files[-1] < DROP),
             "V3_OLD_DROPIN_ORDER_NOT_SAFE")
    return folder

def unit_verify(role, service, sock, users, aligned):
    u = show(service)
    need(u["Id"] == service and u["LoadState"] == "loaded"
         and u["NeedDaemonReload"] == "no"
         and u["Type"] == "simple"
         and u["FragmentPath"] == "/etc/systemd/system/" + service
         and u["User"] in users and u["Group"] in ("", *users)
         and u["ActiveState"] in ("active", "inactive")
         and u["MainPID"].isdigit(), "V3_SUPERVISOR_IDENTITY_UNVERIFIED")
    if role == "DEVELOPMENT":
        need(u["User"] == "kmjdev" and u["Group"] == "kmjdev"
             and "KMJ_CODEBRIDGE_SUPERVISOR_PROFILE=codebridge-dev-elite"
                 in u["Environment"].split(),
             "V3_DEV_NONROOT_IDENTITY_CHANGED")
    source = u["WorkingDirectory"]
    need(OLD.fullmatch(source) is not None,
         "V3_SUPERVISOR_NOT_PREVIOUS_SIGNED_RELEASE")
    need(exec_argv(u["ExecStart"]) == cmd(Path(source)),
         "V3_SUPERVISOR_EXEC_NOT_PINNED")
    need((source == str(SOURCE)) is aligned,
         "V3_SUPERVISOR_WRONG_BASELINE")
    socket_fields = ("Id", "LoadState", "ActiveState")
    s = show(sock, socket_fields)
    need(s == {"Id": sock, "LoadState": "loaded",
               "ActiveState": "active"},
         "V3_SUPERVISOR_SOCKET_NOT_READY")
    folder = inventory(service, aligned)
    if aligned:
        need(str(folder / DROP) in u["DropInPaths"].split(),
             "V3_SUPERVISOR_NEW_DROPIN_INACTIVE")
    return {"unit": u, "socket": s, "folder": folder}

def preflight(aligned=False):
    need(sys.platform == "linux" and os.geteuid() == 0
         and socket.gethostname().split(".")[0].lower() == "kmj-elite",
         "V3_EXACT_OWNER_HOST_REQUIRED")
    attest_signed_source()
    g = show(GW, ("Id", "LoadState", "ActiveState",
                  "WorkingDirectory", "Environment", "MainPID"))
    need(g["Id"] == GW and g["LoadState"] == "loaded"
         and g["ActiveState"] == "active" and int(g["MainPID"]) > 1
         and g["WorkingDirectory"] == str(SOURCE)
         and "CODEBRIDGE_SOURCE_COMMIT=" + REV in g["Environment"].split(),
         "V3_SIGNED_GATEWAY_NOT_ATTESTED")
    t = show(TIMER, ("Id", "LoadState", "ActiveState", "UnitFileState"))
    need(t == {"Id": TIMER, "LoadState": "loaded", "ActiveState": "active",
               "UnitFileState": "enabled"}, "V3_RELEASE_TIMER_NOT_ENROLLED")
    return {role: unit_verify(role, service, sock, users, aligned)
            for role, service, sock, users in UNITS}

def unchanged(before, after):
    for role in before:
        a, b = before[role]["unit"], after[role]["unit"]
        for field in FROZEN:
            need(a[field] == b[field], "V3_PROTECTED_SERVICE_POLICY_CHANGED")
        need(a["ActiveState"] == b["ActiveState"]
             and a["MainPID"] == b["MainPID"]
             and before[role]["socket"] == after[role]["socket"],
             "V3_SERVICE_PROCESS_OR_SOCKET_CHANGED")

def fsync_dir(folder):
    fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)

def create_new(folder, data):
    path = folder / DROP
    need(not os.path.lexists(path), "V3_NEW_DROPIN_COLLISION")
    fd, temp = tempfile.mkstemp(prefix=".v3-supervisor-", dir=folder)
    try:
        os.fchmod(fd, 0o644)
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        need(root_read(Path(temp), 16384) == data,
             "V3_TEMP_DROPIN_CHANGED")
        os.link(temp, path, follow_symlinks=False)
        fsync_dir(folder)
        return path
    finally:
        if os.path.lexists(temp):
            os.unlink(temp)

def remove_ours(path, data):
    need(os.path.lexists(path) and root_read(path, 16384) == data,
         "V3_DROPIN_ROLLBACK_UNCERTAIN")
    os.unlink(path)
    fsync_dir(path.parent)

def main(args):
    need(args in ([], ["--apply", CONFIRM], ["--rollback", UNDO]),
         "V3_OWNER_EXPLICIT_ARGUMENTS_REQUIRED")
    data = content()
    if args == ["--rollback", UNDO]:
        prior = preflight(aligned=True)
        for role in reversed(list(prior)):
            remove_ours(prior[role]["folder"] / DROP, data)
        systemctl(["daemon-reload"])
        print("V3_SUPERVISORS=KNOWN_CONFIG_ROLLBACK")
        print("V3_SERVICES_RESTARTED=NO")
        return 0
    before = preflight()
    print("V3_SIGNED_SOURCE_AND_EXISTING_SCOPE=PASS")
    if not args:
        print("V3_SUPERVISORS=DRY_RUN_NO_CHANGES")
        return 0
    applied = []
    created_dirs = []
    try:
        unchanged(before, preflight())
        for role in before:
            folder = before[role]["folder"]
            if not os.path.lexists(folder):
                need(role == "DEVELOPMENT", "V3_UNEXPECTED_DROPIN_DIRECTORY_CREATE")
                os.mkdir(folder, 0o755)
                created_dirs.append(folder)
                fsync_dir(folder.parent)
            target = folder / DROP
            # Include the path before the first write so an interrupted sync
            # remains eligible for exact-byte conservative rollback.
            applied.append(target)
            create_new(before[role]["folder"], data)
        systemctl(["daemon-reload"])
        after = preflight(aligned=True)
        unchanged(before, after)
        print("V3_SUPERVISOR_BINDINGS=SIGNED_SOURCE_ALIGNED")
        print("V3_SUPERVISOR_SERVICES_RESTARTED=NO")
        print("V3_SUPERVISOR_PROCESS_RPC=NOT_ATTESTED")
        return 0
    except BaseException:
        if applied:
            recovered = False
            try:
                for target in reversed(applied):
                    if os.path.lexists(target):
                        remove_ours(target, data)
                for folder in reversed(created_dirs):
                    os.rmdir(folder)  # preserves unexpected foreign files
                    fsync_dir(folder.parent)
                systemctl(["daemon-reload"])
                unchanged(before, preflight())
                recovered = True
            except Exception:
                pass
            print("V3_SUPERVISOR_ROLLBACK=" +
                  ("PASS" if recovered else "REVIEW_REQUIRED"))
        raise

if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv[1:]))
    except (Blocked, OSError, ValueError, subprocess.SubprocessError):
        print("V3_SUPERVISOR_ALIGNMENT=BLOCKED_NO_LIVE_CREDIT")
        raise SystemExit(2) from None
