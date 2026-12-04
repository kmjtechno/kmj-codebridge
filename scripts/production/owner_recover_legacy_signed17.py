#!/usr/bin/env python3
"""One-time KMJ-elite recovery of the exact historical signed14/signed17 overrides.

Dry-run is the default. Apply requires --apply
--confirm-archive-known-signed14-and-signed17 --confirm-no-active-jobs.
The fixed environment guard preserves signed14's Render commit suppression.
This does not activate a runtime, change a helper or policy, clear another lock,
or restart a service. Run ordinary signed retention as a separate fresh operation.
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
PRODUCER14_SOURCE = RUNTIME / "scripts/production/owner_activate_signed15_gateway_20261103.py"
RELEASE_PIN = "4e82dadcc9ecb25a3cbf22f748d072735c49e381e876ce4d8e01a548c8e25c06"
PRODUCER_PIN = "25f7e7b912b852c2657c116d383e664fff035fba8f533874a4c789b98acee0a7"
PRODUCER14_PIN = "02fed844b0ced3783fe699cc2afa705619c83d1dcc618226fcebc42be98f7067"
DROPINS = PurePosixPath("/etc/systemd/system/kmj-codebridge-gateway-stage.service.d")
LOCK = PurePosixPath("/run/lock/kmj-codebridge-gateway-release.lock")
LEGACY_NAME = "zzzz-kmj-signed17.conf"
LEGACY_PIN = "7e543536a4708b383472104190721cd2b8b8893eb9b001eede361fe14adfebf7"
LEGACY_RUNTIME = PurePosixPath("/opt/kmj-codebridge-stable/releases/0.3.2-b192a2e57f3c")
LEGACY14_NAME = "zzzz-kmj-signed14.conf"
LEGACY14_PIN = "bce141328b15907eee701f2a821ed76b8f15fecfa1275ffbd893b77e0085cefb"
LEGACY14_RUNTIME = PurePosixPath("/opt/kmj-codebridge-stable/releases/0.3.2-2d713aa9aa9a")
CONFIG = "/etc/kmj-codebridge-stage/gateway.json"
LEGACY_BYTES = (
    "[Service]\n"
    "WorkingDirectory=/opt/kmj-codebridge-stable/releases/0.3.2-b192a2e57f3c\n"
    "Environment=CODEBRIDGE_SOURCE_COMMIT=1d216841f9b2a3aaa80fa42d6a24ab62fd23da2f\n"
    "ExecStart=\n"
    "ExecStart=/opt/kmj-codebridge-node/bin/node /opt/kmj-codebridge-stable/releases/"
    "0.3.2-b192a2e57f3c/src/cli.js gateway /etc/kmj-codebridge-stage/gateway.json\n"
).encode("ascii")
LEGACY14_BYTES = (
    "[Service]\n"
    "Environment=CODEBRIDGE_SOURCE_COMMIT=2d713aa9aa9a0641f0591ff6c881df62d68bfd22\n"
    "UnsetEnvironment=RENDER_GIT_COMMIT\n"
    "WorkingDirectory=/opt/kmj-codebridge-stable/releases/0.3.2-2d713aa9aa9a\n"
    "ExecStart=\n"
    "ExecStart=/opt/kmj-codebridge-node/bin/node /opt/kmj-codebridge-stable/releases/"
    "0.3.2-2d713aa9aa9a/src/cli.js gateway /etc/kmj-codebridge-stage/gateway.json\n"
).encode("ascii")
LEGACIES = {
    LEGACY14_NAME: {"data": LEGACY14_BYTES, "pin": LEGACY14_PIN, "runtime": LEGACY14_RUNTIME,
                    "producer": PRODUCER14_SOURCE, "producerPin": PRODUCER14_PIN, "backup": "legacy14.original"},
    LEGACY_NAME: {"data": LEGACY_BYTES, "pin": LEGACY_PIN, "runtime": LEGACY_RUNTIME,
                  "producer": PRODUCER_SOURCE, "producerPin": PRODUCER_PIN, "backup": "legacy17.original"},
}
GUARD_NAME = "zzzz-kmj-signed14-env.conf"
GUARD_BYTES = b"[Service]\nUnsetEnvironment=RENDER_GIT_COMMIT\n"
GUARD_PIN = "1fb464c8ebeacc357b6d7308fbba1c771abe3535abcff05debbf6a82a4f18ee6"
GUARD_PENDING = "environment-guard.pending"
GUARD_BACKUP = "environment-guard.original"
COMMIT_NAME = "zzzzz-kmj-source-commit.conf"
COMMIT_PIN = "a6765def2981eec965e3de72bf3ad20824b3f466ea99d1e99c4119cebdb54123"
ACTIVE_REVISION = "29564027c732af44c700b404a2f94a286375300b"
ACTIVE_MANIFEST = "749099678f1c32719cc8f762ec6af384a7468a05e3457ee8cbc363a9e792bae6"
# The host attestation is a whole-file SHA-256, not a replacement runtime identity.
ACTIVE_OVERRIDE = "1cc2af9b749d41e7a71fac9d5b948637b89b9c4a6f4bf95380f146c785f8abd6"
PREVIOUS_REVISION = "cd9530c2c3e46d8b429a1f3e818c335014d69003"
PREVIOUS_OVERRIDE = "e23fbb6ccde8b935151b4273e3e3a54371cb159de62bc542fe03acb67ebb21bd"
PROFILE = "KMJ_LEGACY_SIGNED14_SIGNED17_ARCHIVE_V2"
ARCHIVE_PREFIX = ".kmj-legacy-signed14-signed17-recovery-"
CONFIRM = ["--apply", "--confirm-archive-known-signed14-and-signed17", "--confirm-no-active-jobs"]
CODE_RE = re.compile(r"[A-Z][A-Z0-9_]{1,95}\Z")
FILE_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,199}\.conf\Z")


class Blocked(Exception):
    def __init__(self, code, file=None):
        self.code = code if isinstance(code, str) and CODE_RE.fullmatch(code) else "LEGACY_OVERRIDE_OPERATION_UNVERIFIED"
        self.file = file if isinstance(file, str) and FILE_RE.fullmatch(file) else None
        super().__init__(self.code)


def need(ok, code, file=None):
    if not ok:
        raise Blocked(code, file)


def known_reference_codes(data):
    return frozenset(node.value for node in ast.walk(ast.parse(data))
                     if isinstance(node, ast.Constant) and isinstance(node.value, str)
                     and CODE_RE.fullmatch(node.value))


def reference_call(host, function, *args, file=None, **kwargs):
    """Only the exact checked helper's exception class can expose its public codes."""
    try:
        return function(*args, **kwargs)
    except Exception as error:
        if type(error) is Blocked:
            raise Blocked(error.code, file or error.file) from None
        if type(error) is host.r.Blocked:
            code = str(error)
            raise Blocked(code if code in host.reference_codes else "LEGACY_OVERRIDE_REFERENCE_FAILURE", file) from None
        if isinstance(error, (OSError, UnicodeError)):
            raise Blocked("LEGACY_OVERRIDE_REFERENCE_UNAVAILABLE", file) from None
        raise


def report_failure(error):
    print("LEGACY_OVERRIDE_RECOVERY=BLOCKED")
    print("REASON=" + (error.code if type(error) is Blocked else "LEGACY_OVERRIDE_OPERATION_UNVERIFIED"))
    if type(error) is Blocked and error.file is not None:
        print("OVERRIDE_FILE=" + error.file)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encode(value):
    return (json.dumps(value, sort_keys=True, separators=(",", ":")) + "\n").encode()


def parse_args(argv):
    need(argv == [] or argv == CONFIRM, "LEGACY_OVERRIDE_ARGUMENTS_NOT_ALLOWED")
    return bool(argv)


def producer_authority(data, name=LEGACY_NAME):
    """Read already hash-authenticated constants; never execute the activator."""
    profile = LEGACIES[name]
    need(digest(data) == profile["producerPin"], "LEGACY_OVERRIDE_PRODUCER_PIN_MISMATCH")
    values = {}
    for node in ast.parse(data).body:
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            values[node.targets[0].id] = node.value
    conf, directory = values.get("OLD_CONF"), values.get("OLD_DIR")
    need(isinstance(values.get("OLD_CONF_SHA"), ast.Constant)
         and values["OLD_CONF_SHA"].value == profile["pin"]
         and isinstance(conf, ast.BinOp) and isinstance(conf.op, ast.Div)
         and isinstance(conf.left, ast.Name) and conf.left.id == "DIR"
         and isinstance(conf.right, ast.Constant) and conf.right.value == name
         and isinstance(directory, ast.Call) and len(directory.args) == 1
         and isinstance(directory.func, ast.Attribute) and directory.func.attr == "Path"
         and isinstance(directory.func.value, ast.Name) and directory.func.value.id == "pathlib"
         and isinstance(directory.args[0], ast.Constant)
         and directory.args[0].value == str(profile["runtime"]), "LEGACY_OVERRIDE_PRODUCER_AUTHORITY_MISMATCH")
    need(digest(profile["data"]) == profile["pin"],
         "LEGACY_OVERRIDE_TEMPLATE_PIN_MISMATCH")


def process_identity(pid):
    try:
        boot = Path("/proc/sys/kernel/random/boot_id").read_text("ascii").strip()
        value = Path(f"/proc/{pid}/stat").read_text("ascii")
        end = value.rfind(")")
        fields = value[end + 2:].split()
        need(str(uuid.UUID(boot)) == boot and end > 0 and len(fields) >= 20
             and fields[19].isdigit(), "LEGACY_OVERRIDE_PROCESS_IDENTITY_INVALID")
        return boot + ":" + fields[19]
    except (OSError, ValueError, IndexError):
        raise Blocked("LEGACY_OVERRIDE_PROCESS_IDENTITY_UNAVAILABLE") from None


class Host:
    """Fixed production authority. Tests replace this local object, never CLI paths."""
    owner_uid = 0
    commit_pin = COMMIT_PIN

    def __init__(self, temporary):
        self.dir = Path(DROPINS)
        self.lock = Path(LOCK)
        self.temporary = temporary
        self.sources = {}
        for file, pin in ((Path(RELEASE_SOURCE), RELEASE_PIN), (Path(PRODUCER_SOURCE), PRODUCER_PIN),
                          (Path(PRODUCER14_SOURCE), PRODUCER14_PIN)):
            record = self.read(file, 65536)
            need(digest(record["data"]) == pin, "LEGACY_OVERRIDE_REFERENCE_SOURCE_PIN_MISMATCH")
            self.sources[file] = record
        for name, profile in LEGACIES.items():
            producer_authority(self.sources[Path(profile["producer"])]["data"], name)
        self.reference_codes = known_reference_codes(self.sources[Path(RELEASE_SOURCE)]["data"])
        # Execute the exact checked bytes, without reopening a path or loading pyc.
        module = types.ModuleType("kmj_legacy_override_signed61_reference")
        module.__file__ = str(RELEASE_SOURCE)
        exec(compile(self.sources[Path(RELEASE_SOURCE)]["data"], str(RELEASE_SOURCE), "exec"), module.__dict__)
        self.r = module
        need(self.r.DIR == self.dir and self.r.LOCK == self.lock
             and self.r.COMMIT_CONF == self.dir / COMMIT_NAME and self.r.COMMIT_CONF_SHA == COMMIT_PIN,
             "LEGACY_OVERRIDE_REFERENCE_SCOPE_MISMATCH")

    def parents(self, file):
        result = []
        for directory in reversed(Path(file).parents):
            st = os.lstat(directory)
            sticky_lock = directory == self.lock.parent and st.st_uid == self.owner_uid and st.st_mode & stat.S_ISVTX
            need(stat.S_ISDIR(st.st_mode) and st.st_uid == self.owner_uid
                 and (not st.st_mode & 0o022 or sticky_lock), "LEGACY_OVERRIDE_PARENT_UNTRUSTED")
            result.append((str(directory), st.st_dev, st.st_ino, st.st_uid, st.st_mode))
        return tuple(result)

    def read(self, file, limit=16384, private=False):
        parents = self.parents(file)
        fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
        try:
            before = os.fstat(fd)
            need(stat.S_ISREG(before.st_mode) and before.st_uid == self.owner_uid
                 and before.st_nlink == 1 and 0 <= before.st_size <= limit
                 and not before.st_mode & (0o077 if private else 0o022), "LEGACY_OVERRIDE_FILE_UNTRUSTED")
            data = bytearray()
            while len(data) < before.st_size:
                part = os.read(fd, before.st_size - len(data))
                need(part, "LEGACY_OVERRIDE_FILE_CHANGED")
                data.extend(part)
            after = os.fstat(fd)
            fields = ("st_dev", "st_ino", "st_mode", "st_nlink", "st_uid", "st_gid", "st_size", "st_mtime_ns", "st_ctime_ns")
            metadata = tuple(getattr(before, key) for key in fields)
            need(metadata == tuple(getattr(after, key) for key in fields)
                 and self.parents(file) == parents, "LEGACY_OVERRIDE_FILE_CHANGED")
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
                need(written > 0, "LEGACY_OVERRIDE_SHORT_WRITE")
                offset += written
            os.fsync(fd)
        finally:
            os.close(fd)
        self.sync(Path(file).parent)
        record = self.read(file, len(data), private=True)
        need(record["data"] == data, "LEGACY_OVERRIDE_CREATED_FILE_CHANGED")
        return record

    def move(self, source, target):
        """Linux atomic no-replace move: never overwrite another owner's file."""
        libc = ctypes.CDLL(None, use_errno=True)
        rename = getattr(libc, "renameat2", None)
        need(rename is not None, "LEGACY_OVERRIDE_NOREPLACE_UNAVAILABLE")
        rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        rename.restype = ctypes.c_int
        result = rename(-100, os.fsencode(source), -100, os.fsencode(target), 1)
        if result != 0:
            raise OSError(ctypes.get_errno(), "legacy17 no-replace rename failed")

    def own_identity(self):
        return process_identity(os.getpid())

    def acquire_release(self):
        self.trust_record = self.read(Path(self.r.CFG), 65536, private=True)
        self.key = reference_call(self, self.r.trust_key)
        release, _ = reference_call(self, self.r.signed_release, ACTIVE_REVISION, ACTIVE_MANIFEST, self.key, self.temporary)
        need(release["sequence"] == 60, "LEGACY_OVERRIDE_ACTIVE_SIGNED_RELEASE_MISMATCH")
        self.release = release

    def signed_manifest(self, revision):
        file = self.r.STATIC_ROOT / revision / "release-manifest.json"
        manifest = self.read(file, 4096)
        signature = self.read(file.with_suffix(".sig"), 4096)
        reference_call(self, self.r.verify_signing, manifest["data"], signature["data"], self.key)
        info = reference_call(self, self.r.parse_manifest, manifest["data"], revision)
        return info, {file: manifest, file.with_suffix(".sig"): signature}

    def prove(self):
        before = reference_call(self, self.r.retention_snapshot, ACTIVE_REVISION, self.release)
        unset = reference_call(self, self.r.show, "UnsetEnvironment")
        need(isinstance(unset, str) and len(unset) <= 65536 and "RENDER_GIT_COMMIT" in unset.split(),
             "LEGACY_OVERRIDE_RENDER_ENVIRONMENT_NOT_SUPPRESSED")
        identity = process_identity(before["pid"])
        port = reference_call(self, self.r.gateway_port, CONFIG)
        direct = reference_call(self, self.r.origin_probe, "DIRECT", port)
        local = reference_call(self, self.r.origin_probe, "LOCAL_NGINX", port, baseline=direct["names"])
        need(direct["commit"] == local["commit"] == ACTIVE_REVISION, "LEGACY_OVERRIDE_LIVE_HEALTH_MISMATCH")
        after = reference_call(self, self.r.retention_snapshot, ACTIVE_REVISION, self.release)
        after_unset = reference_call(self, self.r.show, "UnsetEnvironment")
        need(before == after and identity == process_identity(after["pid"]) and unset == after_unset,
             "LEGACY_OVERRIDE_GATEWAY_CHANGED")
        return {**after, "identity": identity, "unsetEnvironment": unset}

    def reload(self):
        reference_call(self, self.r.cmd, "systemctl", "daemon-reload", timeout=40)


def snapshots_equal(host, records):
    for file, expected in records.items():
        need(host.read(file, max(65536, len(expected["data"]))) == expected,
             "LEGACY_OVERRIDE_ATTESTED_FILE_CHANGED")


def read_override(host, path, *, private=False):
    try:
        return host.read(path, 65536, private=private)
    except OSError:
        raise Blocked("LEGACY_OVERRIDE_FILE_UNAVAILABLE", path.name) from None
    except Blocked as error:
        raise Blocked(error.code, path.name) from None


def make_plan(host):
    host.acquire_release()
    baseline = host.prove()
    paths = [Path(p) for p in baseline["paths"]]
    need(len(paths) == 31 and len(set(paths)) == 31, "LEGACY_OVERRIDE_LOADED_SCOPE_CHANGED")
    names = sorted(name for name in os.listdir(host.dir) if host.r.CONF_RE.fullmatch(name))
    conf_names = sorted(name for name in os.listdir(host.dir) if name.endswith(".conf"))
    need(len(names) == 28 and set(LEGACIES).issubset(names), "LEGACY_OVERRIDE_SIGNED_SCOPE_CHANGED")
    need(all(p.parent == host.dir for p in paths if host.r.CONF_RE.fullmatch(p.name)),
         "LEGACY_OVERRIDE_FOREIGN_SIGNED_OVERRIDE")
    need(all(host.dir / name in paths for name in names), "LEGACY_OVERRIDE_SIGNED_OVERRIDE_NOT_LOADED")
    need(set(conf_names) == {p.name for p in paths if p.parent == host.dir},
         "LEGACY_OVERRIDE_UNLOADED_DROPIN_PRESENT")
    all_names = set(conf_names) | {p.name for p in paths}
    need(GUARD_NAME not in all_names and not os.path.lexists(host.dir / GUARD_NAME),
         "LEGACY_OVERRIDE_ENVIRONMENT_GUARD_ALREADY_EXISTS", GUARD_NAME)
    need(GUARD_NAME < LEGACY14_NAME and not host.r.CONF_RE.fullmatch(GUARD_NAME)
         and not any(GUARD_NAME < name < LEGACY14_NAME for name in all_names),
         "LEGACY_OVERRIDE_ENVIRONMENT_GUARD_POSITION_CHANGED", GUARD_NAME)
    need(len(GUARD_BYTES) == 45 and digest(GUARD_BYTES) == GUARD_PIN,
         "LEGACY_OVERRIDE_ENVIRONMENT_GUARD_PIN_MISMATCH")
    files = {p: read_override(host, p, private=p.parent == host.dir and p.name in names) for p in paths}
    legacy = {name: files[host.dir / name] for name in LEGACIES}
    for name, profile in LEGACIES.items():
        need(legacy[name]["data"] == profile["data"] and digest(legacy[name]["data"]) == profile["pin"],
             "LEGACY_OVERRIDE_EXACT_BYTES_REQUIRED", name)
    commit = files.get(host.dir / COMMIT_NAME)
    need(commit is not None and digest(commit["data"]) == host.commit_pin,
         "LEGACY_OVERRIDE_SURVIVING_CONFIG_PIN_MISMATCH", COMMIT_NAME)
    need(re.search(rb"(?m)^[ \t]*UnsetEnvironment[ \t]*=", commit["data"]) is None
         and "RENDER_GIT_COMMIT" in baseline["unsetEnvironment"].split(),
         "LEGACY_OVERRIDE_SURVIVING_ENVIRONMENT_PROOF_CHANGED", COMMIT_NAME)
    records, authority, identities = {}, dict(host.sources), {}
    if hasattr(host, "trust_record"):
        authority[Path(host.r.CFG)] = host.trust_record
    for name in names:
        if name in LEGACIES:
            continue
        raw = files[host.dir / name]["data"]
        directory, revision, config = reference_call(host, lambda: host.r.parse_override(raw.decode("utf8")), file=name)
        need(config == CONFIG, "LEGACY_OVERRIDE_CONFIG_SCOPE_MISMATCH", name)
        info, proofs = reference_call(host, host.signed_manifest, revision, file=name)
        sequence = int(host.r.CONF_RE.fullmatch(name).group(2))
        need(info["sequence"] == sequence and info["runtime_dir"] == directory,
             "LEGACY_OVERRIDE_SIGNED_IDENTITY_MISMATCH", name)
        authority.update(proofs)
        records[name] = raw
        identities[sequence] = (revision, digest(raw), name)
    need(identities.get(60, ())[:2] == (ACTIVE_REVISION, ACTIVE_OVERRIDE)
         and identities.get(59, ())[:2] == (PREVIOUS_REVISION, PREVIOUS_OVERRIDE),
         "LEGACY_OVERRIDE_ACTIVE_OR_PREVIOUS_CHANGED")
    later = reference_call(host, host.r.retention_plan, records,
                           [p.name for p in paths if p.parent == host.dir], 60, ACTIVE_REVISION)
    need(len(identities) == 26 and len(later) == 24 and identities[60][2] not in later and identities[59][2] not in later,
         "LEGACY_OVERRIDE_STRICT_RETENTION_PLAN_UNEXPECTED")
    remaining = []
    for path in paths:
        if path == host.dir / LEGACY14_NAME:
            remaining.append(str(host.dir / GUARD_NAME))
        if path.parent != host.dir or path.name not in LEGACIES:
            remaining.append(str(path))
    plan = {"baseline": baseline, "files": files, "authority": authority, "names": names, "confNames": conf_names,
            "legacy": legacy, "remaining": remaining, "futureRetentionCount": len(later)}
    plan["receipt"] = digest(encode({"profile": PROFILE, "active": ACTIVE_REVISION,
        "previous": PREVIOUS_REVISION, "identity": baseline["identity"], "pid": baseline["pid"],
        "guardSha256": GUARD_PIN, "unsetEnvironmentSha256": digest(baseline["unsetEnvironment"].encode()),
        "files": {str(p): {"sha256": digest(v["data"]), "metadata": v["metadata"]}
                  for p, v in files.items()}}))
    return plan


def verify_files(host, plan, *, archived=(), guard_record=None):
    snapshots_equal(host, plan["authority"])
    expected_names = [n for n in plan["names"] if n not in archived]
    expected_conf_names = sorted([n for n in plan["confNames"] if n not in archived]
                                 + ([GUARD_NAME] if guard_record is not None else []))
    need(sorted(n for n in os.listdir(host.dir) if host.r.CONF_RE.fullmatch(n)) == expected_names,
         "LEGACY_OVERRIDE_DIRECTORY_CHANGED")
    need(sorted(n for n in os.listdir(host.dir) if n.endswith(".conf")) == expected_conf_names,
         "LEGACY_OVERRIDE_DIRECTORY_CHANGED")
    snapshots_equal(host, {p: v for p, v in plan["files"].items() if p.parent != host.dir or p.name not in archived})
    if guard_record is not None:
        moved_file_matches(host, host.dir / GUARD_NAME, guard_record)


def verify_plan(host, plan, *, archived=(), guard_record=None):
    need((not archived and guard_record is None)
         or (set(archived) == set(LEGACIES) and guard_record is not None), "LEGACY_OVERRIDE_INCOMPLETE_LIVE_PROOF")
    verify_files(host, plan, archived=archived, guard_record=guard_record)
    actual = host.prove()
    expected = {**plan["baseline"], "paths": plan["remaining"]} if archived else plan["baseline"]
    need(actual == expected, "LEGACY_OVERRIDE_GATEWAY_CHANGED")
    # Network health probes can take time. Revalidate custody after they settle.
    verify_files(host, plan, archived=archived, guard_record=guard_record)


def moved_file_matches(host, path, original):
    record = host.read(path, len(original["data"]), private=True)
    need(record["data"] == original["data"] and record["identity"] == original["identity"]
         and record["mtime"] == original["mtime"], "LEGACY_OVERRIDE_ARCHIVE_CHANGED")


def write_manifest(host, archive, value, previous=None):
    target, pending = archive / "manifest.json", archive / ".manifest-next"
    if previous is not None:
        need(host.read(target, 65536, private=True) == previous, "LEGACY_OVERRIDE_JOURNAL_CHANGED")
    else:
        need(not os.path.lexists(target), "LEGACY_OVERRIDE_JOURNAL_ALREADY_EXISTS")
    data = encode(value)
    need(len(data) <= 65536, "LEGACY_OVERRIDE_JOURNAL_UNBOUNDED")
    next_record = host.create(pending, data)
    if previous is not None:
        need(host.read(target, 65536, private=True) == previous, "LEGACY_OVERRIDE_JOURNAL_CHANGED")
    need(host.read(pending, 65536, private=True) == next_record, "LEGACY_OVERRIDE_JOURNAL_CHANGED")
    if previous is None:
        host.move(pending, target)
    else:
        os.replace(pending, target)
    host.sync(archive)
    result = host.read(target, 65536, private=True)
    need(result["data"] == data and result["identity"] == next_record["identity"], "LEGACY_OVERRIDE_JOURNAL_CHANGED")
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
            need(written > 0, "LEGACY_OVERRIDE_LOCK_SHORT_WRITE")
            offset += written
        os.fsync(self.fd)
        self.host.sync(self.host.lock.parent)
        self.verify()

    def verify(self, *, partial=False):
        need(self.fd is not None and self.initial is not None, "LEGACY_OVERRIDE_LOCK_NOT_OWNED")
        current = self.host.read(self.host.lock, len(self.data), private=True)
        st = os.fstat(self.fd)
        need((st.st_dev, st.st_ino, st.st_uid) == self.initial
             and (current["metadata"][0], current["metadata"][1], current["metadata"][4]) == self.initial
             and (self.data.startswith(current["data"]) if partial else current["data"] == self.data),
             "LEGACY_OVERRIDE_LOCK_CHANGED")

    def release(self, *, partial=False):
        self.verify(partial=partial)
        os.unlink(self.host.lock)
        self.host.sync(self.host.lock.parent)

    def close(self):
        if self.fd is not None:
            os.close(self.fd)
            self.fd = None


def verify_material(host, archive, journal, backups):
    for name, record in backups.items():
        need(host.read(archive / name, len(record["data"]), private=True) == record,
             "LEGACY_OVERRIDE_BACKUP_CHANGED")
    need(host.read(archive / "manifest.json", 65536, private=True) == journal,
         "LEGACY_OVERRIDE_JOURNAL_CHANGED")


def verify_transaction(host, plan, archive, journal, backups, guard, fence, archived, published):
    verify_files(host, plan, archived=archived, guard_record=guard if published else None)
    verify_material(host, archive, journal, backups)
    for name in LEGACIES:
        if name in archived:
            moved_file_matches(host, archive / name, plan["legacy"][name])
        else:
            need(not os.path.lexists(archive / name), "LEGACY_OVERRIDE_ARCHIVE_TARGET_OCCUPIED", name)
    if published:
        need(not os.path.lexists(archive / GUARD_PENDING), "LEGACY_OVERRIDE_GUARD_STAGING_CHANGED")
    else:
        need(host.read(archive / GUARD_PENDING, 45, private=True) == guard,
             "LEGACY_OVERRIDE_GUARD_STAGING_CHANGED")
    fence.verify()


def rollback_mutations(host, plan, archive, journal, backups, guard, fence, reload_attempted):
    """Reconcile actual inode locations: a signal may arrive just after a rename."""
    verify_material(host, archive, journal, backups)
    snapshots_equal(host, plan["authority"])
    snapshots_equal(host, {p: v for p, v in plan["files"].items()
                           if p.parent != host.dir or p.name not in LEGACIES})
    fence.verify()
    changed, errors = False, []
    for name in reversed(LEGACIES):
        source, saved = host.dir / name, archive / name
        try:
            fence.verify()
            if os.path.lexists(source):
                need(not os.path.lexists(saved) and host.read(source, len(LEGACIES[name]["data"]), private=True)
                     == plan["legacy"][name], "LEGACY_OVERRIDE_ROLLBACK_TARGET_EXISTS", name)
            else:
                moved_file_matches(host, saved, plan["legacy"][name])
                fence.verify()
                host.move(saved, source)
                changed = True
                host.sync(host.dir)
                host.sync(archive)
                moved_file_matches(host, source, plan["legacy"][name])
                # Only a proven restored inode receives its expected new rename ctime.
                plan["files"][source] = host.read(source, len(LEGACIES[name]["data"]), private=True)
        except BaseException as error:
            errors.append(error)
    need(not errors, "LEGACY_OVERRIDE_ROLLBACK_UNCERTAIN")
    # Restore original14 before removing the redundant guard, even on partial rollback.
    fence.verify()
    if os.path.lexists(host.dir / GUARD_NAME):
        need(not os.path.lexists(archive / GUARD_PENDING), "LEGACY_OVERRIDE_GUARD_STAGING_CHANGED")
        moved_file_matches(host, host.dir / GUARD_NAME, guard)
        fence.verify()
        host.move(host.dir / GUARD_NAME, archive / GUARD_PENDING)
        changed = True
        host.sync(host.dir)
        host.sync(archive)
        moved_file_matches(host, archive / GUARD_PENDING, guard)
    else:
        need(host.read(archive / GUARD_PENDING, 45, private=True) == guard,
             "LEGACY_OVERRIDE_GUARD_STAGING_CHANGED")
    if changed or reload_attempted:
        host.reload()
    verify_plan(host, plan)
    verify_material(host, archive, journal, backups)
    fence.verify()


def recover(host, *, apply=False):
    plan = make_plan(host)
    print("LEGACY_OVERRIDE_RECOVERY_PROFILE=" + PROFILE)
    print("LEGACY_OVERRIDE_RECOVERY_PLAN_SHA256=" + plan["receipt"])
    print("LEGACY_OVERRIDE_RECOVERY_ARCHIVE_COUNT=2")
    print("LEGACY_OVERRIDE_RECOVERY_ENVIRONMENT_GUARD=" + GUARD_NAME)
    print("LEGACY_OVERRIDE_NEXT_STRICT_RETENTION_COUNT=" + str(plan["futureRetentionCount"]))
    if not apply:
        print("LEGACY_OVERRIDE_RECOVERY=DRY_RUN")
        return plan
    fence = Fence(host)
    archive = journal = guard = None
    backups = {}
    mutation_attempted = reload_attempted = completed = False
    try:
        fence.acquire()
        verify_plan(host, plan)
        archive = Path(tempfile.mkdtemp(prefix=ARCHIVE_PREFIX, dir=host.dir))
        os.chmod(archive, 0o700)
        host.sync(host.dir)
        for profile in LEGACIES.values():
            backups[profile["backup"]] = host.create(archive / profile["backup"], profile["data"])
        backups[GUARD_BACKUP] = host.create(archive / GUARD_BACKUP, GUARD_BYTES)
        guard = host.create(archive / GUARD_PENDING, GUARD_BYTES)
        manifest = {"schema": 2, "profile": PROFILE, "state": "PLANNED", "planSha256": plan["receipt"],
                    "activeRevision": ACTIVE_REVISION, "previousRevision": PREVIOUS_REVISION,
                    "files": {name: {"sha256": profile["pin"], "backup": profile["backup"],
                                     "originalIdentity": plan["legacy"][name]["identity"],
                                     "originalMetadata": plan["legacy"][name]["metadata"]}
                              for name, profile in LEGACIES.items()},
                    "guard": {"file": GUARD_NAME, "sha256": GUARD_PIN, "backup": GUARD_BACKUP,
                              "pending": GUARD_PENDING, "identity": guard["identity"], "metadata": guard["metadata"]},
                    "unsetEnvironmentSha256": digest(plan["baseline"]["unsetEnvironment"].encode()),
                    "preserved": {str(p): digest(v["data"]) for p, v in plan["files"].items()
                                  if p.parent != host.dir or p.name not in LEGACIES},
                    "fenceSha256": digest(fence.data)}
        journal = write_manifest(host, archive, manifest)
        host.sync(host.dir)
        verify_plan(host, plan)
        verify_transaction(host, plan, archive, journal, backups, guard, fence, (), False)
        mutation_attempted = True
        host.move(archive / GUARD_PENDING, host.dir / GUARD_NAME)
        host.sync(archive)
        host.sync(host.dir)
        archived = []
        for name in LEGACIES:
            verify_transaction(host, plan, archive, journal, backups, guard, fence, archived, True)
            host.move(host.dir / name, archive / name)
            archived.append(name)
            host.sync(archive)
            host.sync(host.dir)
        verify_transaction(host, plan, archive, journal, backups, guard, fence, archived, True)
        reload_attempted = True
        host.reload()
        verify_plan(host, plan, archived=archived, guard_record=guard)
        verify_transaction(host, plan, archive, journal, backups, guard, fence, archived, True)
        journal = write_manifest(host, archive, {**manifest, "state": "COMPLETE"}, journal)
        verify_plan(host, plan, archived=archived, guard_record=guard)
        verify_transaction(host, plan, archive, journal, backups, guard, fence, archived, True)
        completed = True
        fence.release()
        print("LEGACY_OVERRIDE_RECOVERY=PASS")
        print("LEGACY_OVERRIDE_RECOVERY_ARCHIVE=" + str(archive))
        print("GATEWAY_PID_EFFECTIVE_CONFIG_UNSET_ENVIRONMENT_AND_HEALTH=PRESERVED")
        print("GATEWAY_RESTARTED=NO")
        print("NEXT_ACTION=FRESH_SIGNED61_RETENTION_FOR_CURRENT_RUNTIME")
        return plan
    except BaseException:
        if fence.initial is not None and not completed:
            try:
                fence.verify(partial=archive is None)
                if mutation_attempted:
                    rollback_mutations(host, plan, archive, journal, backups, guard, fence, reload_attempted)
                else:
                    verify_plan(host, plan)
                if journal is not None:
                    journal = write_manifest(host, archive, {**manifest, "state": "ROLLED_BACK"}, journal)
                    verify_plan(host, plan)
                    verify_material(host, archive, journal, backups)
                fence.release(partial=archive is None)
                print("LEGACY_OVERRIDE_RECOVERY_ROLLBACK=PASS")
            except BaseException:
                print("LEGACY_OVERRIDE_RECOVERY_FENCE=RETAINED_OWNER_RECONCILIATION_REQUIRED")
        elif completed:
            print("LEGACY_OVERRIDE_RECOVERY_FENCE=COMPLETION_RELEASE_UNVERIFIED")
        raise
    finally:
        fence.close()


def main(argv):
    apply = parse_args(argv)
    need(sys.platform == "linux" and hasattr(os, "geteuid") and os.geteuid() == 0
         and socket.gethostname().split(".")[0].lower() == "kmj-elite", "LEGACY_OVERRIDE_OWNER_HOST_REQUIRED")
    # Child processes never inherit shell/tool injection variables or credentials.
    os.environ.clear()
    os.environ.update({"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"})
    def interrupted(_number, _frame):
        raise Blocked("LEGACY_OVERRIDE_INTERRUPTED")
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
        report_failure(error)
        sys.exit(2)
