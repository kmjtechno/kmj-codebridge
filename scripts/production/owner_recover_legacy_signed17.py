#!/usr/bin/env python3
"""One-time KMJ-elite archival of the exact, historically attested signed17 override.

Dry-run is the default. Apply requires --apply --confirm-archive-known-signed17
--confirm-no-active-jobs. This does not activate a runtime, change a helper or
policy, clear another lock, or restart a service. Run ordinary signed retention
as a separate fresh operation after successful completion.
"""
import ast
import ctypes
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import signal
import socket
import stat
import sys
import tempfile
import types
import uuid

RUNTIME = PurePosixPath("/opt/kmj-codebridge-stable/releases/0.3.2-5f9963eba3dd")
RELEASE_SOURCE = RUNTIME / "scripts/production/owner_elite_release.py"
PRODUCER_SOURCE = RUNTIME / "scripts/production/owner_activate_signed22_gateway_20261112.py"
RELEASE_PIN = "4e82dadcc9ecb25a3cbf22f748d072735c49e381e876ce4d8e01a548c8e25c06"
PRODUCER_PIN = "25f7e7b912b852c2657c116d383e664fff035fba8f533874a4c789b98acee0a7"
DROPINS = PurePosixPath("/etc/systemd/system/kmj-codebridge-gateway-stage.service.d")
LOCK = PurePosixPath("/run/lock/kmj-codebridge-gateway-release.lock")
LEGACY_NAME = "zzzz-kmj-signed17.conf"
LEGACY_PIN = "7e543536a4708b383472104190721cd2b8b8893eb9b001eede361fe14adfebf7"
LEGACY_RUNTIME = PurePosixPath("/opt/kmj-codebridge-stable/releases/0.3.2-b192a2e57f3c")
CONFIG = "/etc/kmj-codebridge-stage/gateway.json"
LEGACY_BYTES = (
    "[Service]\n"
    "WorkingDirectory=/opt/kmj-codebridge-stable/releases/0.3.2-b192a2e57f3c\n"
    "Environment=CODEBRIDGE_SOURCE_COMMIT=1d216841f9b2a3aaa80fa42d6a24ab62fd23da2f\n"
    "ExecStart=\n"
    "ExecStart=/opt/kmj-codebridge-node/bin/node /opt/kmj-codebridge-stable/releases/"
    "0.3.2-b192a2e57f3c/src/cli.js gateway /etc/kmj-codebridge-stage/gateway.json\n"
).encode("ascii")
ACTIVE_REVISION = "29564027c732af44c700b404a2f94a286375300b"
ACTIVE_MANIFEST = "749099678f1c32719cc8f762ec6af384a7468a05e3457ee8cbc363a9e792bae6"
# The host attestation is a whole-file SHA-256, not a replacement runtime identity.
ACTIVE_OVERRIDE = "1cc2af9b749d41e7a71fac9d5b948637b89b9c4a6f4bf95380f146c785f8abd6"
PREVIOUS_REVISION = "cd9530c2c3e46d8b429a1f3e818c335014d69003"
PREVIOUS_OVERRIDE = "e23fbb6ccde8b935151b4273e3e3a54371cb159de62bc542fe03acb67ebb21bd"
PROFILE = "KMJ_LEGACY_SIGNED17_ARCHIVE_V1"
ARCHIVE_PREFIX = ".kmj-legacy-signed17-recovery-"
CONFIRM = ["--apply", "--confirm-archive-known-signed17", "--confirm-no-active-jobs"]


class Blocked(Exception):
    pass


def need(ok, code):
    if not ok:
        raise Blocked(code)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encode(value):
    return (json.dumps(value, sort_keys=True, separators=(",", ":")) + "\n").encode()


def parse_args(argv):
    need(argv == [] or argv == CONFIRM, "LEGACY17_ARGUMENTS_NOT_ALLOWED")
    return bool(argv)


def producer_authority(data):
    """Read already hash-authenticated constants; never execute the activator."""
    need(digest(data) == PRODUCER_PIN, "LEGACY17_PRODUCER_PIN_MISMATCH")
    values = {}
    for node in ast.parse(data).body:
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            values[node.targets[0].id] = node.value
    conf, directory = values.get("OLD_CONF"), values.get("OLD_DIR")
    need(isinstance(values.get("OLD_CONF_SHA"), ast.Constant)
         and values["OLD_CONF_SHA"].value == LEGACY_PIN
         and isinstance(conf, ast.BinOp) and isinstance(conf.op, ast.Div)
         and isinstance(conf.left, ast.Name) and conf.left.id == "DIR"
         and isinstance(conf.right, ast.Constant) and conf.right.value == LEGACY_NAME
         and isinstance(directory, ast.Call) and len(directory.args) == 1
         and isinstance(directory.func, ast.Attribute) and directory.func.attr == "Path"
         and isinstance(directory.func.value, ast.Name) and directory.func.value.id == "pathlib"
         and isinstance(directory.args[0], ast.Constant)
         and directory.args[0].value == str(LEGACY_RUNTIME), "LEGACY17_PRODUCER_AUTHORITY_MISMATCH")
    need(len(LEGACY_BYTES) == 328 and digest(LEGACY_BYTES) == LEGACY_PIN,
         "LEGACY17_TEMPLATE_PIN_MISMATCH")


def process_identity(pid):
    try:
        boot = Path("/proc/sys/kernel/random/boot_id").read_text("ascii").strip()
        value = Path(f"/proc/{pid}/stat").read_text("ascii")
        end = value.rfind(")")
        fields = value[end + 2:].split()
        need(str(uuid.UUID(boot)) == boot and end > 0 and len(fields) >= 20
             and fields[19].isdigit(), "LEGACY17_PROCESS_IDENTITY_INVALID")
        return boot + ":" + fields[19]
    except (OSError, ValueError, IndexError):
        raise Blocked("LEGACY17_PROCESS_IDENTITY_UNAVAILABLE") from None


class Host:
    """Fixed production authority. Tests replace this local object, never CLI paths."""
    owner_uid = 0

    def __init__(self, temporary):
        self.dir = Path(DROPINS)
        self.lock = Path(LOCK)
        self.temporary = temporary
        self.sources = {}
        for file, pin in ((Path(RELEASE_SOURCE), RELEASE_PIN), (Path(PRODUCER_SOURCE), PRODUCER_PIN)):
            record = self.read(file, 65536)
            need(digest(record["data"]) == pin, "LEGACY17_REFERENCE_SOURCE_PIN_MISMATCH")
            self.sources[file] = record
        producer_authority(self.sources[Path(PRODUCER_SOURCE)]["data"])
        # Execute the exact checked bytes, without reopening a path or loading pyc.
        module = types.ModuleType("kmj_legacy17_signed61_reference")
        module.__file__ = str(RELEASE_SOURCE)
        exec(compile(self.sources[Path(RELEASE_SOURCE)]["data"], str(RELEASE_SOURCE), "exec"), module.__dict__)
        self.r = module
        need(self.r.DIR == self.dir and self.r.LOCK == self.lock, "LEGACY17_REFERENCE_SCOPE_MISMATCH")

    def parents(self, file):
        result = []
        for directory in reversed(Path(file).parents):
            st = os.lstat(directory)
            sticky_lock = directory == self.lock.parent and st.st_uid == self.owner_uid and st.st_mode & stat.S_ISVTX
            need(stat.S_ISDIR(st.st_mode) and st.st_uid == self.owner_uid
                 and (not st.st_mode & 0o022 or sticky_lock), "LEGACY17_PARENT_UNTRUSTED")
            result.append((str(directory), st.st_dev, st.st_ino, st.st_uid, st.st_mode))
        return tuple(result)

    def read(self, file, limit=16384, private=False):
        parents = self.parents(file)
        fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
        try:
            before = os.fstat(fd)
            need(stat.S_ISREG(before.st_mode) and before.st_uid == self.owner_uid
                 and before.st_nlink == 1 and 0 <= before.st_size <= limit
                 and not before.st_mode & (0o077 if private else 0o022), "LEGACY17_FILE_UNTRUSTED")
            data = bytearray()
            while len(data) < before.st_size:
                part = os.read(fd, before.st_size - len(data))
                need(part, "LEGACY17_FILE_CHANGED")
                data.extend(part)
            after = os.fstat(fd)
            fields = ("st_dev", "st_ino", "st_mode", "st_nlink", "st_uid", "st_gid", "st_size", "st_mtime_ns", "st_ctime_ns")
            metadata = tuple(getattr(before, key) for key in fields)
            need(metadata == tuple(getattr(after, key) for key in fields)
                 and self.parents(file) == parents, "LEGACY17_FILE_CHANGED")
            return {"data": bytes(data), "metadata": metadata, "parents": parents,
                    "identity": metadata[:6], "mtime": before.st_mtime_ns}
        finally:
            os.close(fd)

    def sync(self, directory):
        fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)

    def create(self, file, data):
        self.parents(file)
        fd = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
        try:
            os.fchmod(fd, 0o600)
            offset = 0
            while offset < len(data):
                written = os.write(fd, data[offset:])
                need(written > 0, "LEGACY17_SHORT_WRITE")
                offset += written
            os.fsync(fd)
        finally:
            os.close(fd)
        self.sync(Path(file).parent)
        record = self.read(file, len(data), private=True)
        need(record["data"] == data, "LEGACY17_CREATED_FILE_CHANGED")
        return record

    def move(self, source, target):
        """Linux atomic no-replace move: never overwrite another owner's file."""
        libc = ctypes.CDLL(None, use_errno=True)
        rename = getattr(libc, "renameat2", None)
        need(rename is not None, "LEGACY17_NOREPLACE_UNAVAILABLE")
        rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        rename.restype = ctypes.c_int
        result = rename(-100, os.fsencode(source), -100, os.fsencode(target), 1)
        if result != 0:
            raise OSError(ctypes.get_errno(), "legacy17 no-replace rename failed")

    def own_identity(self):
        return process_identity(os.getpid())

    def acquire_release(self):
        self.trust_record = self.read(Path(self.r.CFG), 65536, private=True)
        self.key = self.r.trust_key()
        release, _ = self.r.signed_release(ACTIVE_REVISION, ACTIVE_MANIFEST, self.key, self.temporary)
        need(release["sequence"] == 60, "LEGACY17_ACTIVE_SIGNED_RELEASE_MISMATCH")
        self.release = release

    def signed_manifest(self, revision):
        file = self.r.STATIC_ROOT / revision / "release-manifest.json"
        manifest = self.read(file, 4096)
        signature = self.read(file.with_suffix(".sig"), 4096)
        self.r.verify_signing(manifest["data"], signature["data"], self.key)
        info = self.r.parse_manifest(manifest["data"], revision)
        return info, {file: manifest, file.with_suffix(".sig"): signature}

    def prove(self):
        before = self.r.retention_snapshot(ACTIVE_REVISION, self.release)
        identity = process_identity(before["pid"])
        port = self.r.gateway_port(CONFIG)
        direct = self.r.origin_probe("DIRECT", port)
        local = self.r.origin_probe("LOCAL_NGINX", port, baseline=direct["names"])
        need(direct["commit"] == local["commit"] == ACTIVE_REVISION, "LEGACY17_LIVE_HEALTH_MISMATCH")
        after = self.r.retention_snapshot(ACTIVE_REVISION, self.release)
        need(before == after and identity == process_identity(after["pid"]), "LEGACY17_GATEWAY_CHANGED")
        return {**after, "identity": identity}

    def reload(self):
        self.r.cmd("systemctl", "daemon-reload", timeout=40)


def snapshots_equal(host, records):
    for file, expected in records.items():
        need(host.read(file, max(65536, len(expected["data"]))) == expected,
             "LEGACY17_ATTESTED_FILE_CHANGED")


def make_plan(host):
    host.acquire_release()
    baseline = host.prove()
    paths = [Path(p) for p in baseline["paths"]]
    need(len(paths) == 31 and len(set(paths)) == 31, "LEGACY17_LOADED_SCOPE_CHANGED")
    names = sorted(name for name in os.listdir(host.dir) if host.r.CONF_RE.fullmatch(name))
    conf_names = sorted(name for name in os.listdir(host.dir) if name.endswith(".conf"))
    need(len(names) == 28 and LEGACY_NAME in names, "LEGACY17_SIGNED_SCOPE_CHANGED")
    need(all(p.parent == host.dir for p in paths if host.r.CONF_RE.fullmatch(p.name)),
         "LEGACY17_FOREIGN_SIGNED_OVERRIDE")
    need(all(host.dir / name in paths for name in names), "LEGACY17_SIGNED_OVERRIDE_NOT_LOADED")
    need(set(conf_names) == {p.name for p in paths if p.parent == host.dir},
         "LEGACY17_UNLOADED_DROPIN_PRESENT")
    files = {p: host.read(p, 65536, private=p.parent == host.dir and p.name in names) for p in paths}
    legacy = files[host.dir / LEGACY_NAME]
    need(legacy["data"] == LEGACY_BYTES and digest(legacy["data"]) == LEGACY_PIN,
         "LEGACY17_EXACT_BYTES_REQUIRED")
    records, authority, identities = {}, dict(host.sources), {}
    if hasattr(host, "trust_record"):
        authority[Path(host.r.CFG)] = host.trust_record
    for name in names:
        if name == LEGACY_NAME:
            continue
        raw = files[host.dir / name]["data"]
        directory, revision, config = host.r.parse_override(raw.decode("utf8"))
        need(config == CONFIG, "LEGACY17_CONFIG_SCOPE_MISMATCH")
        info, proofs = host.signed_manifest(revision)
        sequence = int(host.r.CONF_RE.fullmatch(name).group(2))
        need(info["sequence"] == sequence and info["runtime_dir"] == directory,
             "LEGACY17_SIGNED_IDENTITY_MISMATCH")
        authority.update(proofs)
        records[name] = raw
        identities[sequence] = (revision, digest(raw), name)
    need(identities.get(60, ())[:2] == (ACTIVE_REVISION, ACTIVE_OVERRIDE)
         and identities.get(59, ())[:2] == (PREVIOUS_REVISION, PREVIOUS_OVERRIDE),
         "LEGACY17_ACTIVE_OR_PREVIOUS_CHANGED")
    later = host.r.retention_plan(records, [p.name for p in paths if p.parent == host.dir], 60, ACTIVE_REVISION)
    need(len(later) == 25 and identities[60][2] not in later and identities[59][2] not in later,
         "LEGACY17_STRICT_RETENTION_PLAN_UNEXPECTED")
    remaining = [str(p) for p in paths if p != host.dir / LEGACY_NAME]
    plan = {"baseline": baseline, "files": files, "authority": authority, "names": names, "confNames": conf_names,
            "legacy": legacy, "remaining": remaining, "futureRetentionCount": len(later)}
    plan["receipt"] = digest(encode({"profile": PROFILE, "active": ACTIVE_REVISION,
        "previous": PREVIOUS_REVISION, "identity": baseline["identity"], "pid": baseline["pid"],
        "files": {str(p): {"sha256": digest(v["data"]), "metadata": v["metadata"]}
                  for p, v in files.items()}}))
    return plan


def verify_plan(host, plan, *, moved=False):
    snapshots_equal(host, plan["authority"])
    expected_names = [n for n in plan["names"] if not moved or n != LEGACY_NAME]
    expected_conf_names = [n for n in plan["confNames"] if not moved or n != LEGACY_NAME]
    need(sorted(n for n in os.listdir(host.dir) if host.r.CONF_RE.fullmatch(n)) == expected_names,
         "LEGACY17_DIRECTORY_CHANGED")
    need(sorted(n for n in os.listdir(host.dir) if n.endswith(".conf")) == expected_conf_names,
         "LEGACY17_DIRECTORY_CHANGED")
    snapshots_equal(host, {p: v for p, v in plan["files"].items() if not moved or p.name != LEGACY_NAME})
    actual = host.prove()
    expected = {**plan["baseline"], "paths": plan["remaining"]} if moved else plan["baseline"]
    need(actual == expected, "LEGACY17_GATEWAY_CHANGED")
    # Network health probes can take time. Revalidate custody after they settle.
    snapshots_equal(host, plan["authority"])
    snapshots_equal(host, {p: v for p, v in plan["files"].items() if not moved or p.name != LEGACY_NAME})
    need(sorted(n for n in os.listdir(host.dir) if host.r.CONF_RE.fullmatch(n)) == expected_names,
         "LEGACY17_DIRECTORY_CHANGED")
    need(sorted(n for n in os.listdir(host.dir) if n.endswith(".conf")) == expected_conf_names,
         "LEGACY17_DIRECTORY_CHANGED")


def moved_file_matches(host, path, original):
    record = host.read(path, len(LEGACY_BYTES), private=True)
    need(record["data"] == original["data"] and record["identity"] == original["identity"]
         and record["mtime"] == original["mtime"], "LEGACY17_ARCHIVE_CHANGED")


def write_manifest(host, archive, value, previous=None):
    target, pending = archive / "manifest.json", archive / ".manifest-next"
    if previous is not None:
        need(host.read(target, 65536, private=True) == previous, "LEGACY17_JOURNAL_CHANGED")
    else:
        need(not os.path.lexists(target), "LEGACY17_JOURNAL_ALREADY_EXISTS")
    data = encode(value)
    need(len(data) <= 65536, "LEGACY17_JOURNAL_UNBOUNDED")
    next_record = host.create(pending, data)
    if previous is not None:
        need(host.read(target, 65536, private=True) == previous, "LEGACY17_JOURNAL_CHANGED")
    need(host.read(pending, 65536, private=True) == next_record, "LEGACY17_JOURNAL_CHANGED")
    if previous is None:
        host.move(pending, target)
    else:
        os.replace(pending, target)
    host.sync(archive)
    result = host.read(target, 65536, private=True)
    need(result["data"] == data and result["identity"] == next_record["identity"], "LEGACY17_JOURNAL_CHANGED")
    return result


class Fence:
    def __init__(self, host):
        self.host, self.fd, self.initial = host, None, None
        self.data = encode({"schema": 1, "profile": PROFILE, "token": str(uuid.uuid4()),
                            "pid": os.getpid(), "identity": host.own_identity()})

    def acquire(self):
        self.host.parents(self.host.lock)
        self.fd = os.open(self.host.lock, os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
        st = os.fstat(self.fd)
        self.initial = (st.st_dev, st.st_ino, st.st_uid)
        os.fchmod(self.fd, 0o600)
        offset = 0
        while offset < len(self.data):
            written = os.write(self.fd, self.data[offset:])
            need(written > 0, "LEGACY17_LOCK_SHORT_WRITE")
            offset += written
        os.fsync(self.fd)
        self.host.sync(self.host.lock.parent)
        self.verify()

    def verify(self, *, partial=False):
        need(self.fd is not None and self.initial is not None, "LEGACY17_LOCK_NOT_OWNED")
        current = self.host.read(self.host.lock, len(self.data), private=True)
        st = os.fstat(self.fd)
        need((st.st_dev, st.st_ino, st.st_uid) == self.initial
             and (current["metadata"][0], current["metadata"][1], current["metadata"][4]) == self.initial
             and (self.data.startswith(current["data"]) if partial else current["data"] == self.data),
             "LEGACY17_LOCK_CHANGED")

    def release(self, *, partial=False):
        self.verify(partial=partial)
        os.unlink(self.host.lock)
        self.host.sync(self.host.lock.parent)

    def close(self):
        if self.fd is not None:
            os.close(self.fd)
            self.fd = None


def recover(host, *, apply=False):
    plan = make_plan(host)
    print("LEGACY17_RECOVERY_PLAN_SHA256=" + plan["receipt"])
    print("LEGACY17_RECOVERY_ARCHIVE_COUNT=1")
    print("LEGACY17_NEXT_STRICT_RETENTION_COUNT=" + str(plan["futureRetentionCount"]))
    if not apply:
        print("LEGACY17_RECOVERY=DRY_RUN")
        return plan
    fence = Fence(host)
    archive = journal = None
    moved = reload_attempted = completed = False
    try:
        fence.acquire()
        verify_plan(host, plan)
        archive = Path(tempfile.mkdtemp(prefix=ARCHIVE_PREFIX, dir=host.dir))
        os.chmod(archive, 0o700)
        host.sync(host.dir)
        backup = host.create(archive / "legacy17.original", LEGACY_BYTES)
        manifest = {"schema": 1, "profile": PROFILE, "state": "PLANNED", "planSha256": plan["receipt"],
                    "activeRevision": ACTIVE_REVISION, "previousRevision": PREVIOUS_REVISION,
                    "file": LEGACY_NAME, "sha256": LEGACY_PIN,
                    "originalIdentity": plan["legacy"]["identity"], "originalMetadata": plan["legacy"]["metadata"],
                    "preserved": {str(p): digest(v["data"]) for p, v in plan["files"].items() if p.name != LEGACY_NAME},
                    "fenceSha256": digest(fence.data)}
        journal = write_manifest(host, archive, manifest)
        host.sync(host.dir)
        fence.verify()
        verify_plan(host, plan)
        need(host.read(archive / "legacy17.original", 328, private=True) == backup,
             "LEGACY17_BACKUP_CHANGED")
        need(host.read(archive / "manifest.json", 65536, private=True) == journal,
             "LEGACY17_JOURNAL_CHANGED")
        fence.verify()
        host.move(host.dir / LEGACY_NAME, archive / LEGACY_NAME)
        moved = True  # Track the completed rename before any subsequent I/O can fail.
        moved_file_matches(host, archive / LEGACY_NAME, plan["legacy"])
        host.sync(archive)
        host.sync(host.dir)
        reload_attempted = True
        host.reload()
        verify_plan(host, plan, moved=True)
        moved_file_matches(host, archive / LEGACY_NAME, plan["legacy"])
        need(not os.path.lexists(host.dir / LEGACY_NAME), "LEGACY17_SOURCE_REAPPEARED")
        need(host.read(archive / "legacy17.original", 328, private=True) == backup,
             "LEGACY17_BACKUP_CHANGED")
        fence.verify()
        journal = write_manifest(host, archive, {**manifest, "state": "COMPLETE"}, journal)
        verify_plan(host, plan, moved=True)
        moved_file_matches(host, archive / LEGACY_NAME, plan["legacy"])
        need(host.read(archive / "manifest.json", 65536, private=True) == journal
             and host.read(archive / "legacy17.original", 328, private=True) == backup,
             "LEGACY17_COMPLETION_EVIDENCE_CHANGED")
        fence.verify()
        completed = True
        fence.release()
        print("LEGACY17_RECOVERY=PASS")
        print("LEGACY17_RECOVERY_ARCHIVE=" + str(archive))
        print("GATEWAY_PID_EFFECTIVE_CONFIG_AND_HEALTH=PRESERVED")
        print("GATEWAY_RESTARTED=NO")
        print("NEXT_ACTION=FRESH_SIGNED61_RETENTION_FOR_CURRENT_RUNTIME")
        return plan
    except BaseException:
        if fence.initial is not None and not completed:
            try:
                fence.verify(partial=archive is None)
                if moved:
                    need(not os.path.lexists(host.dir / LEGACY_NAME), "LEGACY17_ROLLBACK_TARGET_EXISTS")
                    moved_file_matches(host, archive / LEGACY_NAME, plan["legacy"])
                    host.move(archive / LEGACY_NAME, host.dir / LEGACY_NAME)
                    host.sync(host.dir)
                    host.sync(archive)
                if moved or reload_attempted:
                    host.reload()
                # Rename changes ctime, but rollback must preserve original inode and bytes.
                if moved:
                    moved_file_matches(host, host.dir / LEGACY_NAME, plan["legacy"])
                    plan["files"][host.dir / LEGACY_NAME] = host.read(host.dir / LEGACY_NAME, 328, private=True)
                verify_plan(host, plan)
                if journal is not None:
                    write_manifest(host, archive, {**manifest, "state": "ROLLED_BACK"}, journal)
                fence.release(partial=archive is None)
                print("LEGACY17_RECOVERY_ROLLBACK=PASS")
            except BaseException:
                print("LEGACY17_RECOVERY_FENCE=RETAINED_OWNER_RECONCILIATION_REQUIRED")
        elif completed:
            print("LEGACY17_RECOVERY_FENCE=COMPLETION_RELEASE_UNVERIFIED")
        raise
    finally:
        fence.close()


def main(argv):
    apply = parse_args(argv)
    need(sys.platform == "linux" and hasattr(os, "geteuid") and os.geteuid() == 0
         and socket.gethostname().split(".")[0].lower() == "kmj-elite", "LEGACY17_OWNER_HOST_REQUIRED")
    # Child processes never inherit shell/tool injection variables or credentials.
    os.environ.clear()
    os.environ.update({"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"})
    def interrupted(_number, _frame):
        raise Blocked("LEGACY17_INTERRUPTED")
    prior = {number: signal.signal(number, interrupted) for number in (signal.SIGINT, signal.SIGTERM)}
    try:
        with tempfile.TemporaryDirectory(prefix="kmj-legacy17-verify-", dir="/root") as directory:
            recover(Host(Path(directory)), apply=apply)
    finally:
        for number, handler in prior.items():
            signal.signal(number, handler)


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except BaseException as error:
        print("LEGACY17_RECOVERY=BLOCKED")
        print("REASON=" + (str(error) if isinstance(error, Blocked) else "LEGACY17_OPERATION_UNVERIFIED"))
        sys.exit(2)
