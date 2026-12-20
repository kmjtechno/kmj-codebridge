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

# Choose the current owner-signed source, never a stale revision. The pinned
# historical Ed25519 verifier independently checks the complete signed archive.
RELEASES = Path("/opt/kmj-codebridge-stable/releases")
CURRENT = Path("/opt/kmj-codebridge-stable/current")
NODE = "/opt/kmj-codebridge-node/bin/node"
HELPER_RELATIVE = "scripts/production/owner_install_elite_dev_supervisor.py"
HELPER_BLOB = "d62ab1a0c2f03eb92268e2be9f415c5925f0ad52"
SOURCE_RE = re.compile(r"0\.3\.2-[a-f0-9]{12}\Z")
SHA_RE = re.compile(r"[a-f0-9]{40}\Z")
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
    # A root-controlled current symlink is an input, never signing proof.
    root = os.lstat(CURRENT)
    need(stat.S_ISLNK(root.st_mode) and root.st_uid == 0,
         "V3_SIGNED_CURRENT_LINK_NOT_ROOT_OWNED")
    raw_link = os.readlink(CURRENT)
    need(re.fullmatch(r"releases/0\.3\.2-[a-f0-9]{12}", raw_link)
         is not None, "V3_SIGNED_CURRENT_LINK_UNEXPECTED")
    source = CURRENT.resolve(strict=True)
    need(source.parent == RELEASES and
         SOURCE_RE.fullmatch(source.name) is not None,
         "V3_SIGNED_CURRENT_SOURCE_UNTRUSTED")
    marker = json.loads(root_read(source / ".codebridge-release.json", 4096))
    revision = marker.get("revision") if type(marker) is dict else None
    need(type(revision) is str and SHA_RE.fullmatch(revision) is not None
         and source.name == "0.3.2-" + revision[:12],
         "V3_SIGNED_CURRENT_REVISION_UNVERIFIED")
    helper_path = source / HELPER_RELATIVE
    raw = root_read(helper_path)
    need(git_blob(raw) == HELPER_BLOB, "V3_SIGNED_HELPER_BLOB_MISMATCH")
    helper = types.ModuleType("owner_signed_helper")
    helper.__file__ = str(helper_path)
    exec(compile(raw, str(helper_path), "exec"), helper.__dict__)
    signed_source, version = helper.signed_source(revision)
    need(signed_source == source and version == "0.3.2",
         "V3_SIGNED_RELEASE_UNVERIFIED")
    # The verified archive includes both executable source files.
    root_read(source / "src/cli.js")
    root_read(source / "src/supervisor.js", 300000)
    state = json.loads(root_read(STATE, 16384, private=True))
    need(state.get("phase") == "live"
         and isinstance(state.get("release"), dict)
         and state["release"].get("revision") == revision,
         "V3_CONTROLLER_NOT_ON_CURRENT_SIGNED_RELEASE")
    return source, revision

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

def content(source):
    return ("# Signed updater current V3 alignment; old drop-ins retained\n"
            "[Service]\nWorkingDirectory=" + str(source) + "\n"
            "ExecStart=\nExecStart=" + cmd(source) + "\n").encode()

def inventory(unit, expected_source, aligned=False):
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
        need(root_read(folder / DROP, 16384) == content(expected_source),
             "V3_NEW_DROPIN_CHANGED")
    else:
        need(DROP not in files and (not files or files[-1] < DROP),
             "V3_OLD_DROPIN_ORDER_NOT_SAFE")
    return folder

def unit_verify(role, service, sock, users, expected_source, aligned):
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
    need((source == str(expected_source)) is aligned,
         "V3_SUPERVISOR_WRONG_BASELINE")
    socket_fields = ("Id", "LoadState", "ActiveState")
    s = show(sock, socket_fields)
    need(s == {"Id": sock, "LoadState": "loaded",
               "ActiveState": "active"},
         "V3_SUPERVISOR_SOCKET_NOT_READY")
    folder = inventory(service, expected_source, aligned)
    if aligned:
        need(str(folder / DROP) in u["DropInPaths"].split(),
             "V3_SUPERVISOR_NEW_DROPIN_INACTIVE")
    return {"unit": u, "socket": s, "folder": folder, "source": expected_source}

def preflight(aligned=False, expected_revision=None):
    need(sys.platform == "linux" and os.geteuid() == 0
         and socket.gethostname().split(".")[0].lower() == "kmj-elite",
         "V3_EXACT_OWNER_HOST_REQUIRED")
    source, revision = attest_signed_source()
    if expected_revision is not None:
        need(revision == expected_revision,
             "V3_SIGNED_RELEASE_CHANGED_DURING_TRANSACTION")
    g = show(GW, ("Id", "LoadState", "ActiveState",
                  "WorkingDirectory", "Environment", "MainPID"))
    need(g["Id"] == GW and g["LoadState"] == "loaded"
         and g["ActiveState"] == "active" and int(g["MainPID"]) > 1
         and g["WorkingDirectory"] == str(source)
         and "CODEBRIDGE_SOURCE_COMMIT=" + revision in g["Environment"].split(),
         "V3_SIGNED_GATEWAY_NOT_ATTESTED")
    t = show(TIMER, ("Id", "LoadState", "ActiveState", "UnitFileState"))
    need(t == {"Id": TIMER, "LoadState": "loaded", "ActiveState": "active",
               "UnitFileState": "enabled"}, "V3_RELEASE_TIMER_NOT_ENROLLED")
    return {role: unit_verify(role, service, sock, users, source, aligned)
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
    if args == ["--rollback", UNDO]:
        prior = preflight(aligned=True)
        source = prior["PRODUCTION"]["source"]
        need(source == prior["DEVELOPMENT"]["source"],
             "V3_UNIT_EXPECTED_SOURCES_NOT_EQUAL")
        marker = json.loads(root_read(source / ".codebridge-release.json", 4096))
        expected_revision = marker["revision"]
        data = content(source)
        unchanged(prior, preflight(aligned=True,
                                   expected_revision=expected_revision))
        # Check both exact drop-ins before deleting either. A partial rollback
        # is never reported as success and must be reconciled by the owner.
        for role in prior:
            need(root_read(prior[role]["folder"] / DROP, 16384) == data,
                 "V3_DROPIN_ROLLBACK_UNCERTAIN")
        try:
            for role in reversed(list(prior)):
                remove_ours(prior[role]["folder"] / DROP, data)
            systemctl(["daemon-reload"])
            restored = preflight(expected_revision=expected_revision)
            unchanged(prior, restored)
        except BaseException:
            print("V3_SUPERVISOR_ROLLBACK=REVIEW_REQUIRED")
            raise
        print("V3_SUPERVISORS=KNOWN_CONFIG_ROLLBACK")
        print("V3_SUPERVISOR_ROLLBACK_READBACK=PASS")
        print("V3_SERVICES_RESTARTED=NO")
        print("V3_SUPERVISOR_PROCESS_RPC=NOT_ATTESTED")
        return 0
    before = preflight()
    source = before["PRODUCTION"]["source"]
    need(source == before["DEVELOPMENT"]["source"],
         "V3_UNIT_EXPECTED_SOURCES_NOT_EQUAL")
    marker = json.loads(root_read(source / ".codebridge-release.json", 4096))
    expected_revision = marker["revision"]
    data = content(source)
    print("V3_SIGNED_SOURCE_AND_EXISTING_SCOPE=PASS")
    print("V3_VERIFIED_CURRENT_REVISION=" + expected_revision)
    if not args:
        print("V3_SUPERVISORS=DRY_RUN_NO_CHANGES")
        return 0
    applied = []
    created_dirs = []
    try:
        unchanged(before, preflight(expected_revision=expected_revision))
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
        after = preflight(aligned=True, expected_revision=expected_revision)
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
                unchanged(before, preflight(expected_revision=expected_revision))
                recovered = True
            except Exception:
                pass
            print("V3_SUPERVISOR_ROLLBACK=" +
                  ("PASS" if recovered else "REVIEW_REQUIRED"))
        raise

if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv[1:]))
    except (Blocked, OSError, ValueError, subprocess.SubprocessError) as error:
        if isinstance(error, Blocked):
            print("V3_EXACT_BLOCKER=" + str(error))
        else:
            print("V3_EXACT_BLOCKER=GUARDED_HOST_INSPECTION_UNVERIFIED")
        print("V3_SUPERVISOR_ALIGNMENT=BLOCKED_NO_LIVE_CREDIT")
        raise SystemExit(2) from None
