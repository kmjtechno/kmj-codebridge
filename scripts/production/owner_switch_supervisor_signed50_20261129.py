#!/usr/bin/env python3
"""Bind existing Elite root Supervisor to owner-signed sequence 50.
Dry run by default, explicit owner confirmation for apply/rollback. Only one
later ExecStart drop-in; retain seq27 rollback. No service restart, socket ACL,
approval, gateway, agent, stable/current or production change. Verify signed
archive and installed source before allowing the fixed operations.
"""
import base64
import hashlib
import io
import json
import os
import pathlib
import re
import socket
import stat
import subprocess
import sys
import tarfile
import time

UNIT = "kmj-codebridge-supervisor.service"
UNIT_PATH = pathlib.Path("/etc/systemd/system/kmj-codebridge-supervisor.service")
DIR = pathlib.Path("/etc/systemd/system/kmj-codebridge-supervisor.service.d")
OLD_CONF = DIR / "zzzzzz-kmj-signed27-supervisor.conf"
NEW_CONF = DIR / "zzzzzzz-kmj-signed50-supervisor.conf"
OLD_DIR = pathlib.Path("/opt/kmj-codebridge-stable/releases/0.3.2-40655678db7f")
NEW_DIR = pathlib.Path("/opt/kmj-codebridge-stable/releases/0.3.2-31539261b67f")
STABLE_CURRENT = pathlib.Path("/opt/kmj-codebridge-stable/current")
NODE = "/opt/kmj-codebridge-node/bin/node"
LOCK = pathlib.Path("/run/lock/kmj-codebridge-supervisor-signed50.lock")
NEW_OPERATIONS = (
    "main_platform_local_backup_evidence",
    "main_platform_backup_inventory",
    "main_platform_health_unit_receipt",
    "main_platform_mail_health",
)
NEW_MODULES = (
    "src/cli.js",
    "src/supervisor.js",
    "src/main-platform-local-backup-evidence.js",
    "src/main-platform-backup-inventory.js",
)
MAX_TREE_ENTRIES = 200000
REV = "31539261b67f06d3f6d3782e33428601c9e78cfd"
ARCHIVE_SHA = "d70f73c2fa23979d39814d68bfecf60ede75e6b857b4c90c5aedafe680e3e606"
ARCHIVE_SIZE = 2828666
PREFIX = "kmj-codebridge-0.3.2-31539261b67f"
PUBLISHED = pathlib.Path("/var/lib/kmj-codebridge-releases/stable") / REV
TRUST = pathlib.Path("/etc/kmj-codebridge-update/stable-update.json")
SPKI = "2c49c1cea01c662416fd6b6bb4f1eb1d666165c5fcb58bebc436c7e6416c51f8"
CONFIRM = "--confirm-owner-signed50-supervisor"


class Blocked(Exception):
    pass


def need(condition, code):
    if not condition:
        raise Blocked(code)


def cmd(*argv, timeout=25):
    try:
        p = subprocess.run(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                           stderr=subprocess.DEVNULL, timeout=timeout, check=False,
                           env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"})
    except (OSError, subprocess.TimeoutExpired):
        raise Blocked("COMMAND_UNAVAILABLE") from None
    need(p.returncode == 0, "COMMAND_FAILED")
    need(len(p.stdout) <= 1024 * 1024, "COMMAND_OUTPUT_TOO_LARGE")
    return p.stdout.decode("utf-8", "replace").strip()


def show(prop):
    return cmd("systemctl", "show", UNIT, "-P", prop, timeout=12)


def content(release_dir):
    return ("[Service]\n"
            "ExecStart=\n"
            f"ExecStart={NODE} {release_dir}/src/cli.js supervisor\n").encode()


def effective_argv():
    # systemd prints: { path=... ; argv[]=<argv> ; ignore_errors=no ; ... }
    found = re.findall(r"argv\[\]=(.*?) ;", show("ExecStart"))
    need(len(found) == 1, "SUPERVISOR_EXECSTART_NOT_SINGLE")
    return found[0]


def expected_argv(release_dir):
    return f"{NODE} {release_dir}/src/cli.js supervisor"


def require_root_parent(path):
    for ancestor in [pathlib.Path("/"), *reversed(path.parent.parents), path.parent]:
        try:
            st = os.lstat(ancestor)
        except OSError:
            raise Blocked("OWNER_PARENT_MISSING") from None
        need(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and (st.st_mode & 0o022) == 0,
             "OWNER_PARENT_UNTRUSTED")


def root_file(path, max_size=16384, allow_empty=False):
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    except OSError:
        raise Blocked("OWNER_FILE_UNAVAILABLE") from None
    try:
        st = os.fstat(fd)
        need(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and st.st_nlink == 1
             and (0 if allow_empty else 1) <= st.st_size <= max_size
             and (st.st_mode & 0o022) == 0,
             "UNTRUSTED_OWNER_FILE")
        with os.fdopen(os.dup(fd), "rb") as reader:
            data = reader.read(max_size + 1)
        after = os.fstat(fd)
        need(len(data) == st.st_size and
             (st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns) ==
             (after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns),
             "OWNER_FILE_RACE")
        return data
    finally:
        os.close(fd)


def verify_signed_source():
    for file in (PUBLISHED / "release-manifest.json", PUBLISHED / "release-manifest.sig",
                 PUBLISHED / (PREFIX + ".tar.gz"), TRUST, pathlib.Path(NODE)):
        require_root_parent(file)
    manifest = root_file(PUBLISHED / "release-manifest.json", 65536)
    signature = root_file(PUBLISHED / "release-manifest.sig", 1024)
    archive = root_file(PUBLISHED / (PREFIX + ".tar.gz"), ARCHIVE_SIZE)
    need(len(archive) == ARCHIVE_SIZE and hashlib.sha256(archive).hexdigest() == ARCHIVE_SHA,
         "SIGNED50_ARCHIVE_PIN_MISMATCH")
    info = json.loads(manifest)
    need(info.get("revision") == REV and info.get("sequence") == 50
         and info.get("channel") == "stable" and info.get("version") == "0.3.2"
         and info.get("product") == "KMJ CodeBridge" and info.get("nodeMajor") == 24
         and info.get("keyId") == "kmj-release-2026"
         and info.get("sha256") == ARCHIVE_SHA and info.get("bytes") == ARCHIVE_SIZE,
         "SIGNED50_MANIFEST_IDENTITY")
    trust = json.loads(root_file(TRUST, 65536))
    need(trust.get("channel") == "stable", "SIGNED50_TRUST_CHANNEL")
    key = trust.get("trustedKeys", {}).get("kmj-release-2026")
    need(isinstance(key, str) and 32 <= len(key) <= 8192, "SIGNED50_TRUST_KEY")
    node = os.lstat(NODE)
    need(stat.S_ISREG(node.st_mode) and node.st_uid == 0
         and not node.st_mode & 0o022, "NODE24_UNTRUSTED")
    js = """
const fs=require('node:fs'),c=require('node:crypto');
const x=JSON.parse(fs.readFileSync(0,'utf8')),k=c.createPublicKey(x.key);
const s=Buffer.from(x.signature.trim(),'base64url');
const fp=c.createHash('sha256').update(k.export({type:'spki',format:'der'})).digest('hex');
if(k.asymmetricKeyType!=='ed25519'||fp!==x.pin||s.length!==64||
!c.verify(null,Buffer.from(x.manifest,'base64'),k,s))process.exit(2);
"""
    payload = json.dumps({"key": key, "pin": SPKI, "signature": signature.decode("ascii"),
                          "manifest": base64.b64encode(manifest).decode("ascii")})
    proc = subprocess.run([NODE, "-e", js], input=payload, text=True,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                          timeout=30, env={"PATH":"/usr/bin:/bin","LC_ALL":"C"})
    need(proc.returncode == 0, "SIGNED50_SIGNATURE_INVALID")
    seen = set()
    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as tar:
        for member in tar:
            parts = pathlib.PurePosixPath(member.name).parts
            need(parts and parts[0] == PREFIX and ".." not in parts, "SIGNED50_ARCHIVE_PATH")
            rel = pathlib.PurePosixPath(*parts[1:])
            if not (rel.parts and (rel.parts[0] == "src" or
                                   str(rel) in ("package.json", "package-lock.json"))):
                continue
            if member.isdir():
                continue
            need(member.isfile() and str(rel) not in seen and member.size <= 16*1024*1024,
                 "SIGNED50_ARCHIVE_SOURCE_INVALID")
            seen.add(str(rel))
            require_root_parent(NEW_DIR / str(rel))
            with tar.extractfile(member) as source:
                need(root_file(NEW_DIR / str(rel), 16*1024*1024, allow_empty=True) == source.read(),
                     "SIGNED50_INSTALLED_SOURCE_DRIFT")
    need(set(NEW_MODULES) | {"package.json","package-lock.json"} <= seen,
         "SIGNED50_REQUIRED_SOURCE_MISSING")
    actual = set()
    for root, dirs, files in os.walk(NEW_DIR / "src", followlinks=False):
        for name in dirs:
            need(not pathlib.Path(root, name).is_symlink(), "SIGNED50_SOURCE_LINK")
        for name in files:
            actual.add(str(pathlib.Path(root,name).relative_to(NEW_DIR)))
    need(actual == {name for name in seen if name.startswith("src/")}, "SIGNED50_EXTRA_SOURCE")
    print("SIGNED50_SIGNATURE_AND_INSTALLED_SOURCE=PASS")


def validate_release_tree():
    """Root will execute this tree: nothing in it may be writable by non-root."""
    need(STABLE_CURRENT.is_symlink()
         and STABLE_CURRENT.resolve(strict=True) == NEW_DIR,
         "SIGNED50_CURRENT_POINTER_MISMATCH")
    require_root_parent(NEW_DIR / "x")
    count = 0
    for root, dirs, files in os.walk(NEW_DIR, followlinks=False):
        for name in [".", *dirs, *files]:
            count += 1
            need(count <= MAX_TREE_ENTRIES, "SIGNED50_TREE_TOO_LARGE")
            st = os.lstat(os.path.join(root, name))
            need(st.st_uid == 0, "SIGNED50_TREE_NOT_ROOT_OWNED")
            if stat.S_ISLNK(st.st_mode):
                target = os.path.realpath(os.path.join(root, name))
                need(target == str(NEW_DIR) or target.startswith(str(NEW_DIR) + "/"),
                     "SIGNED50_TREE_SYMLINK_ESCAPES")
                continue
            need(stat.S_ISDIR(st.st_mode) or stat.S_ISREG(st.st_mode),
                 "SIGNED50_TREE_SPECIAL_FILE")
            need((st.st_mode & 0o022) == 0, "SIGNED50_TREE_WRITABLE_BY_NON_ROOT")
    verify_signed_source()
    for relative in NEW_MODULES:
        file = NEW_DIR / relative
        need(file.is_file() and not file.is_symlink() and file.stat().st_size > 0,
             "SIGNED50_RUNTIME_FILE_MISSING")
        cmd(NODE, "--check", str(file), timeout=30)
    source = (NEW_DIR / "src/supervisor.js").read_text("utf-8")
    for operation in NEW_OPERATIONS:
        need(f'request.op === "{operation}"' in source,
             "SIGNED50_SUPERVISOR_OPERATION_MISSING")
    st = os.stat(NODE)
    need(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and (st.st_mode & 0o022) == 0
         and os.access(NODE, os.X_OK), "NODE24_UNAVAILABLE")


def validate_unit():
    need(show("LoadState") == "loaded" and show("FragmentPath") == str(UNIT_PATH),
         "UNEXPECTED_SYSTEMD_UNIT")
    need(show("NeedDaemonReload") == "no", "DAEMON_RELOAD_PENDING")
    need(show("ActiveState") in ("active", "inactive"), "SUPERVISOR_UNIT_NOT_HEALTHY")
    require_root_parent(NEW_CONF)
    st = os.lstat(DIR)
    need(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and (st.st_mode & 0o022) == 0,
         "DROPIN_DIR_UNTRUSTED")
    names = sorted(n for n in os.listdir(DIR) if n.endswith(".conf"))
    return names


def wait_idle():
    """Never stop the unit; just report whether the old process has gone."""
    deadline = time.monotonic() + 100
    while time.monotonic() < deadline:
        if show("ActiveState") == "inactive":
            return True
        time.sleep(3)
    return False


def daemon_reload():
    cmd("systemctl", "daemon-reload", timeout=60)


def remove_only_ours():
    try:
        if root_file(NEW_CONF) == content(NEW_DIR):
            os.unlink(NEW_CONF)
            return True
    except (Blocked, OSError):
        pass
    return False


def apply():
    names = validate_unit()
    need(NEW_CONF.name not in names, "SIGNED50_SUPERVISOR_OVERRIDE_ALREADY_PRESENT")
    need(names and names[-1] == OLD_CONF.name and NEW_CONF.name > names[-1],
         "DROPIN_ORDER_UNEXPECTED")
    need(root_file(OLD_CONF) == content(OLD_DIR), "SEQ27_SUPERVISOR_OVERRIDE_DRIFT")
    need(effective_argv() == expected_argv(OLD_DIR), "SUPERVISOR_NOT_ON_SEQ27")
    validate_release_tree()
    print("SIGNED50_SUPERVISOR_PREFLIGHT=PASS")
    if sys.argv[1:] != ["--apply", CONFIRM]:
        print("SIGNED50_SUPERVISOR=DRY_RUN_UNCHANGED")
        return
    data = content(NEW_DIR)
    temp = DIR / (".kmj-signed50-supervisor.%d.tmp" % os.getpid())
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    try:
        os.write(fd, data)
        os.fchmod(fd, 0o644)
        os.fsync(fd)
    finally:
        os.close(fd)
    try:
        os.link(temp, NEW_CONF)  # fails if the name appeared meanwhile
    finally:
        os.unlink(temp)
    try:
        daemon_reload()
        need(effective_argv() == expected_argv(NEW_DIR),
             "SIGNED50_SUPERVISOR_NOT_EFFECTIVE")
    except BaseException as reason:
        removed = remove_only_ours()
        try:
            daemon_reload()
            restored = effective_argv() == expected_argv(OLD_DIR)
        except (Blocked, OSError):
            restored = False
        print("SIGNED50_SUPERVISOR=BLOCKED:" + (str(reason) if isinstance(reason, Blocked) else "INTERRUPTED_OR_SYSTEM_ERROR"))
        print("SUPERVISOR_AUTO_ROLLBACK="
              + ("PASS" if removed and restored else "FAILED_OWNER_REVIEW_REQUIRED"))
        raise
    print("SIGNED50_SUPERVISOR=APPLIED")
    print("SUPERVISOR_RESTARTED=NO")
    print("SUPERVISOR_OLD_PROCESS_EXITED="
          + ("YES" if wait_idle() else "NOT_YET_WAIT_FOR_60S_IDLE"))
    print("NEXT=VERIFY_EXISTING_BACKUP_HEALTH_AND_MAIL_MCP_TOOLS")


def rollback():
    validate_unit()
    need(os.path.lexists(NEW_CONF), "SIGNED50_SUPERVISOR_OVERRIDE_ABSENT")
    need(effective_argv() == expected_argv(NEW_DIR), "SUPERVISOR_NOT_ON_SEQ50")
    need(root_file(NEW_CONF) == content(NEW_DIR), "SIGNED50_SUPERVISOR_OVERRIDE_DRIFT")
    need(root_file(OLD_CONF) == content(OLD_DIR), "SEQ27_SUPERVISOR_OVERRIDE_DRIFT")
    os.unlink(NEW_CONF)
    daemon_reload()
    need(effective_argv() == expected_argv(OLD_DIR), "SUPERVISOR_ROLLBACK_NOT_EFFECTIVE")
    print("SIGNED50_SUPERVISOR=ROLLED_BACK")
    print("SUPERVISOR_RESTARTED=NO")
    print("SUPERVISOR_OLD_PROCESS_EXITED="
          + ("YES" if wait_idle() else "NOT_YET_WAIT_FOR_60S_IDLE"))


def run():
    need(sys.platform.startswith("linux") and os.geteuid() == 0
         and socket.gethostname().split(".")[0].lower() == "kmj-elite", "ROOT_REQUIRED")
    need(sys.argv[1:] in ([], ["--apply", CONFIRM], ["--rollback", CONFIRM]), "USAGE")
    if not sys.argv[1:]:
        apply()
        return
    try:
        fd = os.open(LOCK, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    except OSError:
        raise Blocked("SUPERVISOR_OWNER_LOCK_PRESENT") from None
    os.close(fd)
    try:
        if sys.argv[1:] == ["--rollback", CONFIRM]:
            rollback()
        else:
            apply()
    finally:
        try:
            os.unlink(LOCK)
        except OSError:
            pass


if __name__ == "__main__":
    try:
        run()
    except (Blocked, OSError, ValueError, TypeError, subprocess.SubprocessError, tarfile.TarError) as reason:
        safe = str(reason) if isinstance(reason, Blocked) else "PREFLIGHT_SYSTEM_ERROR"
        print("SIGNED50_SUPERVISOR_RESULT=BLOCKED:" + safe)
        sys.exit(1)
