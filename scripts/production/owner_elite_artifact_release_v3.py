#!/usr/bin/env python3
"""Fixed-host automatic artifact publication and verified gateway cutover.

The owner installs this adapter once with a bounded standing policy. Each tick
uses the separate nonroot signer, immutable signed bytes, public HTTPS readback,
the existing atomic feed roller and the existing rollback-capable cutover. No
per-release paths, SHAs, commands, approvals or private keys come from a request.
Publication receipts never count as proof that the gateway is running a release.
"""
import ctypes
import datetime
import fcntl
import hashlib
import importlib.util
import json
import os
import pathlib
import pwd
import re
import socket
import stat
import subprocess
import sys
import tempfile
import time
import uuid

INSTALL = pathlib.Path("/usr/local/lib/kmj-codebridge-release-v3")
POLICY = pathlib.Path("/etc/kmj-codebridge-release/artifact-v3-policy.json")
DISABLED = pathlib.Path("/etc/kmj-codebridge-release/artifact-v3.disabled")
LEGACY_DISABLED = pathlib.Path("/etc/kmj-codebridge-release/auto-release.disabled")
STATE_DIR = pathlib.Path("/var/lib/kmj-codebridge-release")
STATE = STATE_DIR / "artifact-v3-state.json"
ACKS = STATE_DIR / "v3-acknowledgments"
LOCK = STATE_DIR / "artifact-v3.lock"
GATEWAY_LOCK = pathlib.Path("/run/lock/kmj-codebridge-gateway-release.lock")
DRAIN_DIR = pathlib.Path("/run/kmj-codebridge-release/gateway-maintenance")
DRAIN_ACK = STATE_DIR / "gateway/gateway-drained.json"
SIGNER_HOME = pathlib.Path("/var/lib/kmj-codebridge-signer")
SPOOL = SIGNER_HOME / ".local/state/kmj-codebridge/auto-sign/v3-spool"
SIGNER = INSTALL / "scripts/production/elite-auto-sign-artifact-v3.mjs"
MAIN_API = "https://api.github.com/repos/kmjtechno/kmj-codebridge/git/ref/heads/main"
REPO = "kmjtechno/kmj-codebridge"
MAX_ARCHIVE = 300_000_000
COOLDOWN_SECONDS = 1800
SHA = re.compile(r"^[a-f0-9]{40}$")
HASH = re.compile(r"^[a-f0-9]{64}$")
LOGIN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9-]{0,38}$")
PHASES = {"idle", "prepared", "published", "feed_ready", "cutover_started", "live", "blocked"}
SOURCE_FILES = (
    "scripts/production/owner_elite_release.py",
    "scripts/production/owner_roll_signed_latest_feed_20261115.py",
    "scripts/production/elite-auto-sign-artifact-v3.mjs",
    "scripts/production/owner-auto-sign-stable-v2.mjs",
    "scripts/release-ci-gate.mjs",
    "scripts/production/elite-artifact-evidence-v3.mjs",
    "scripts/production/elite-artifact-publication-v3.mjs",
    "scripts/production/elite-artifact-local-ancestry-v3.mjs",
    "scripts/production/elite-artifact-spool-v3.mjs",
    "scripts/production/elite-v2-v3-shared-signer-fence.mjs",
    "scripts/production/elite-release-sequence-ledger-v3.mjs",
    "src/http.js",
    "src/errors.js",
)


class Blocked(Exception):
    pass


def need(value, code):
    if not value:
        raise Blocked(code)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encode(value):
    return (json.dumps(value, separators=(",", ":"), ensure_ascii=True) + "\n").encode()


def exact(value, fields):
    return type(value) is dict and set(value) == set(fields)


def validate_policy(policy, now):
    need(exact(policy, ("schema", "mode", "repository", "enabled", "approvedAt",
                        "expiresAt", "maxSequence", "reviewers")), "V3_POLICY_INVALID")
    need(policy["schema"] == 3 and policy["mode"] == "reviewed-source-artifact-only"
         and policy["repository"] == REPO and policy["enabled"] is True
         and type(now) is int and type(policy["approvedAt"]) is int
         and type(policy["expiresAt"]) is int
         and policy["approvedAt"] <= now < policy["expiresAt"]
         and 0 < policy["expiresAt"] - policy["approvedAt"] <= 30 * 86400000
         and type(policy["maxSequence"]) is int and 1 <= policy["maxSequence"] <= 99999
         and type(policy["reviewers"]) is list and 1 <= len(policy["reviewers"]) <= 20
         and all(type(v) is str and LOGIN.fullmatch(v) for v in policy["reviewers"])
         and len({v.lower() for v in policy["reviewers"]}) == len(policy["reviewers"]),
         "V3_POLICY_NOT_ACTIVE")
    return policy


def validate_release_id(value):
    need(exact(value, ("sequence", "revision", "manifestSha256", "archiveSha256"))
         and type(value["sequence"]) is int and 1 <= value["sequence"] <= 99999
         and type(value["revision"]) is str and SHA.fullmatch(value["revision"])
         and type(value["manifestSha256"]) is str and HASH.fullmatch(value["manifestSha256"])
         and type(value["archiveSha256"]) is str and HASH.fullmatch(value["archiveSha256"]),
         "V3_RELEASE_ID_INVALID")
    return value


def initial_state():
    return {"schemaVersion": 1, "phase": "idle", "release": None,
            "lastCutoverAt": 0, "errorCode": None, "policySha256": None, "cutoverFence": None}


def validate_cutover_fence(value):
    need(exact(value, ("pid", "identity", "device", "inode", "lockSha256"))
         and type(value["pid"]) is int and 1 <= value["pid"] <= 2 ** 31
         and type(value["identity"]) is str and re.fullmatch(r"[a-f0-9-]{36}:[0-9]{1,20}", value["identity"])
         and all(type(value[k]) is int and 0 <= value[k] < 2 ** 64 for k in ("device", "inode"))
         and type(value["lockSha256"]) is str and HASH.fullmatch(value["lockSha256"]),
         "V3_CUTOVER_FENCE_INVALID")
    return value


def validate_state(value):
    need(exact(value, ("schemaVersion", "phase", "release", "lastCutoverAt", "errorCode", "policySha256", "cutoverFence"))
         and type(value["schemaVersion"]) is int and value["schemaVersion"] == 1
         and type(value["phase"]) is str and value["phase"] in PHASES
         and type(value["lastCutoverAt"]) is int and value["lastCutoverAt"] >= 0
         and (value["errorCode"] is None or (type(value["errorCode"]) is str
              and re.fullmatch(r"[A-Z][A-Z0-9_]{0,79}", value["errorCode"]))),
         "V3_STATE_INVALID")
    if value["phase"] == "idle":
        need(value["release"] is None and value["errorCode"] is None
             and value["policySha256"] is None, "V3_STATE_INVALID")
    else:
        validate_release_id(value["release"])
        need(type(value["policySha256"]) is str and HASH.fullmatch(value["policySha256"]),
             "V3_STATE_POLICY_INVALID")
        need((value["phase"] == "blocked") == (value["errorCode"] is not None),
             "V3_STATE_INVALID")
    if value["phase"] == "cutover_started" or value["cutoverFence"] is not None:
        need(value["phase"] in ("cutover_started", "blocked"), "V3_STATE_INVALID")
        validate_cutover_fence(value["cutoverFence"])
    return value


def trusted_directory(folder, uid=0, private=False):
    st = os.lstat(folder)
    need(stat.S_ISDIR(st.st_mode) and not stat.S_ISLNK(st.st_mode)
         and st.st_uid == uid and not st.st_mode & (0o077 if private else 0o022),
         "V3_DIRECTORY_UNTRUSTED")
    return st


def root_parents(file):
    for folder in reversed(pathlib.Path(file).parents):
        trusted_directory(folder)


def gateway_lock_parents(file):
    need(file == GATEWAY_LOCK, "V3_GATEWAY_LOCK_PATH_UNEXPECTED")
    root_parents(file.parent)
    st = os.lstat(file.parent)
    # The legacy cutover owns a private, exclusive root file in /run/lock.
    # Only this fixed parent may use the root-owned sticky shared mode;
    # / and /run, all other paths, and the lock file keep strict custody.
    need(stat.S_ISDIR(st.st_mode) and not stat.S_ISLNK(st.st_mode)
         and st.st_uid == 0
         and (not st.st_mode & 0o022 or stat.S_IMODE(st.st_mode) == 0o1777),
         "V3_DIRECTORY_UNTRUSTED")


def regular_bytes(file, limit, *, uid=0, private=False):
    fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    try:
        before = os.fstat(fd)
        need(stat.S_ISREG(before.st_mode) and before.st_uid == uid and before.st_nlink == 1
             and 1 <= before.st_size <= limit
             and not before.st_mode & (0o077 if private else 0o022), "V3_FILE_UNTRUSTED")
        data = bytearray()
        while len(data) < before.st_size:
            chunk = os.read(fd, min(1048576, before.st_size - len(data)))
            need(chunk, "V3_FILE_CHANGED")
            data.extend(chunk)
        after = os.fstat(fd)
        need((before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns, before.st_ctime_ns)
             == (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns),
             "V3_FILE_CHANGED")
        return bytes(data)
    finally:
        os.close(fd)


def sync_directory(folder):
    fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def write_exclusive(file, data, mode=0o600):
    fd = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, mode)
    try:
        os.fchmod(fd, mode)
        offset = 0
        while offset < len(data):
            wrote = os.write(fd, data[offset:])
            need(wrote > 0, "V3_SHORT_WRITE")
            offset += wrote
        os.fsync(fd)
    finally:
        os.close(fd)


def save_state(value, file=STATE):
    data = encode(validate_state(value))
    root_parents(file)
    trusted_directory(file.parent)
    fd, name = tempfile.mkstemp(prefix=".v3-state-", dir=file.parent)
    os.close(fd)
    temp = pathlib.Path(name)
    try:
        # mkstemp created this private file exclusively; reopen without following links.
        out = os.open(temp, os.O_WRONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
        try:
            with os.fdopen(out, "wb", closefd=False) as stream:
                stream.write(data)
                stream.flush()
                os.fsync(out)
        finally:
            os.close(out)
        if os.path.lexists(file):
            regular_bytes(file, 4096, private=True)
        os.replace(temp, file)
        sync_directory(file.parent)
    finally:
        if os.path.lexists(temp):
            os.unlink(temp)


def load_state(file=STATE):
    root_parents(file)
    if not os.path.lexists(file):
        return initial_state()
    return validate_state(json.loads(regular_bytes(file, 4096, private=True)))


def acknowledge(release, directory=ACKS):
    validate_release_id(release)
    root_parents(directory / "x")
    value = {"schemaVersion": 1, "channel": "v3", **release, "publicationVerified": True}
    data = encode(value)
    file = directory / f"seq-{release['sequence']}-{release['revision']}.json"
    if os.path.lexists(file):
        need(regular_bytes(file, 2048) == data, "V3_ACK_CONFLICT")
    else:
        write_exclusive(file, data, 0o644)
        sync_directory(directory)
    return value


def rename_no_replace(source, destination):
    libc = ctypes.CDLL(None, use_errno=True)
    fn = getattr(libc, "renameat2", None)
    need(fn is not None, "V3_ATOMIC_PUBLICATION_UNAVAILABLE")
    fn.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    fn.restype = ctypes.c_int
    need(fn(-100, os.fsencode(source), -100, os.fsencode(destination), 1) == 0,
         "V3_ATOMIC_PUBLICATION_CONFLICT")


def publish_files(root, release, blobs):
    """Resume only byte-identical private staging; expose the complete directory atomically."""
    validate_release_id(release)
    root_parents(root / "x")
    need(type(blobs) is dict and len(blobs) == 3
         and {"release-manifest.json", "release-manifest.sig"} < set(blobs)
         and all(type(name) is str and re.fullmatch(
             r"release-manifest\.(?:json|sig)|kmj-codebridge-[0-9.]+-[a-f0-9]{12}\.tar\.gz", name)
                 and type(data) is bytes and 0 < len(data) <= MAX_ARCHIVE
                 for name, data in blobs.items()), "V3_PUBLICATION_BYTES_INVALID")
    target = root / release["revision"]
    stage = root / f".v3-publish-{release['sequence']}-{release['revision']}"

    def same(folder, complete):
        trusted_directory(folder)
        present = set(os.listdir(folder))
        need(present <= set(blobs) and (not complete or present == set(blobs)),
             "V3_IMMUTABLE_CONFLICT")
        if complete:
            for name in present:
                need(regular_bytes(folder / name, len(blobs[name])) == blobs[name],
                     "V3_IMMUTABLE_CONFLICT")

    if os.path.lexists(target):
        same(target, True)
        return "ALREADY_PUBLISHED"
    if os.path.lexists(stage):
        same(stage, False)
        if stat.S_IMODE(os.lstat(stage).st_mode) != 0o700:
            same(stage, True)
    else:
        os.mkdir(stage, 0o700)
        sync_directory(root)
    for name, data in blobs.items():
        file = stage / name
        if not os.path.lexists(file):
            write_exclusive(file, data, 0o644)
            continue
        # A power loss can leave our private file after O_EXCL but before its
        # last write. Resume only an exact prefix of the newly verified signed
        # candidate. Conflicting bytes, aliases and public targets never change.
        fd = os.open(file, os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
        try:
            st = os.fstat(fd)
            need(stat.S_ISREG(st.st_mode) and st.st_uid == os.geteuid() and st.st_nlink == 1
                 and not st.st_mode & 0o022 and 0 <= st.st_size <= len(data), "V3_IMMUTABLE_CONFLICT")
            if st.st_size < len(data):
                need(stat.S_IMODE(os.lstat(stage).st_mode) == 0o700, "V3_IMMUTABLE_CONFLICT")
            offset = 0
            while offset < st.st_size:
                chunk = os.read(fd, min(1048576, st.st_size - offset))
                need(chunk and chunk == data[offset:offset + len(chunk)], "V3_IMMUTABLE_CONFLICT")
                offset += len(chunk)
            current = os.fstat(fd)
            need((st.st_size, st.st_mtime_ns, st.st_ctime_ns)
                 == (current.st_size, current.st_mtime_ns, current.st_ctime_ns), "V3_IMMUTABLE_CONFLICT")
            while offset < len(data):
                count = os.write(fd, data[offset:offset + 1048576])
                need(count > 0, "V3_SHORT_WRITE")
                offset += count
            os.fsync(fd)
        finally:
            os.close(fd)
    same(stage, True)
    os.chmod(stage, 0o755)
    sync_directory(stage)
    rename_no_replace(stage, target)
    sync_directory(root)
    same(target, True)
    return "PUBLISHED"


def cycle(adapter, state, now, persist):
    """One non-waiting tick; adapters are local objects, never request-provided code."""
    state = dict(validate_state(state))

    def commit(**change):
        nonlocal state
        state = validate_state({**state, **change})
        persist(state)

    def admit():
        adapter.admit()
        if state["phase"] not in ("idle", "live"):
            need(adapter.policy_fingerprint() == state["policySha256"],
                 "V3_POLICY_CHANGED_DURING_TRANSACTION")

    admit()
    if state["phase"] == "blocked":
        return "BLOCKED_PREVIOUS_CUTOVER", state
    if state["phase"] == "cutover_started":
        # A crash may have happened after the restart. Only a live observation
        # reconciles it; never repeat a possibly failed restart automatically.
        if adapter.recover_live(state["release"], state["cutoverFence"]):
            commit(phase="live", lastCutoverAt=now, cutoverFence=None)
            return "LIVE_RECOVERED", state
        commit(phase="blocked", errorCode="V3_CUTOVER_RESULT_UNCERTAIN")
        return "BLOCKED_PREVIOUS_CUTOVER", state
    if state["phase"] in ("idle", "live"):
        if state["phase"] == "live":
            need(adapter.is_live(state["release"]), "V3_LIVE_RUNTIME_DRIFT")
        if state["lastCutoverAt"] and now - state["lastCutoverAt"] < COOLDOWN_SECONDS:
            return "COOLDOWN", state
        release = adapter.next_release()
        if release is None:
            return "NO_READY_RELEASE", state
        validate_release_id(release)
        if state["phase"] == "live" and release == state["release"]:
            need(adapter.is_live(release), "V3_LIVE_RUNTIME_DRIFT")
            return "ALREADY_LIVE", state
        commit(phase="prepared", release=release, errorCode=None,
               policySha256=adapter.policy_fingerprint())
    release = state["release"]
    if state["phase"] == "prepared":
        admit()
        adapter.publish(release)
        adapter.acknowledge(release)
        commit(phase="published")
    if state["phase"] == "published":
        admit()
        adapter.feed(release)
        commit(phase="feed_ready")
    if state["phase"] == "feed_ready":
        admit()
        if not adapter.runtime_ready(release):
            return "WAITING_FOR_SIGNED_UPDATER", state

        def before_mutation():
            admit()
            commit(phase="cutover_started", cutoverFence=adapter.capture_fence())

        try:
            if adapter.cutover(release, before_mutation) is False:
                need(state["phase"] == "feed_ready", "V3_MUTATION_WITHOUT_CUTOVER_RESULT")
                return "WAITING_FOR_GATEWAY_DRAIN", state
            need(adapter.is_live(release), "V3_CUTOVER_HEALTH_UNVERIFIED")
        except Exception:
            if state["phase"] == "cutover_started":
                commit(phase="blocked", errorCode="V3_CUTOVER_FAILED_OR_ROLLED_BACK")
            raise
        commit(phase="live", lastCutoverAt=now, cutoverFence=None)
        return "LIVE_VERIFIED", state
    raise Blocked("V3_STATE_UNEXPECTED")


def verified_sources():
    file = INSTALL / "installed-sources.json"
    root_parents(file)
    pins = json.loads(regular_bytes(file, 16384))
    need(type(pins) is dict and set(pins) == set(SOURCE_FILES), "V3_SOURCE_PINS_INVALID")
    for name in SOURCE_FILES:
        need(type(pins[name]) is str and HASH.fullmatch(pins[name]), "V3_SOURCE_PINS_INVALID")
        target = INSTALL / name
        root_parents(target)
        need(digest(regular_bytes(target, 1048576)) == pins[name], "V3_INSTALLED_SOURCE_CHANGED")


def load_module(name, relative):
    spec = importlib.util.spec_from_file_location(name, INSTALL / relative)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def process_identity(pid):
    need(type(pid) is int and pid > 0, "V3_PROCESS_ID_INVALID")
    file = pathlib.Path(f"/proc/{pid}/stat")
    try:
        text = file.read_text("ascii")
        boot = pathlib.Path("/proc/sys/kernel/random/boot_id").read_text("ascii").strip()
        fields = text[text.rindex(")") + 2:].split()
        need(int(text.split(" ", 1)[0]) == pid and fields[0] not in ("Z", "X")
             and re.fullmatch(r"[0-9]+", fields[19]) and re.fullmatch(r"[a-f0-9-]{36}", boot),
             "V3_PROCESS_ID_UNVERIFIED")
        return {"identity": boot + ":" + fields[19], "uid": file.parent.stat().st_uid}
    except (OSError, ValueError, IndexError):
        raise Blocked("V3_PROCESS_ID_UNVERIFIED") from None


class GatewayMaintenance:
    """Process-bound root intent; an old or forged receipt cannot admit a restart."""
    def __init__(self, release):
        self.r = release
        self.owned = False
        owner = process_identity(os.getpid())
        need(owner["uid"] == 0, "V3_DRAIN_ROOT_REQUIRED")
        self.request = {"schema": 1, "token": str(uuid.uuid4()), "pid": os.getpid(),
                        "identity": owner["identity"], "phase": "drain"}
        self.bytes = encode(self.request)

    def held(self):
        root_parents(DRAIN_DIR / "request.json")
        need(self.owned and regular_bytes(DRAIN_DIR / "request.json", 4096) == self.bytes
             and process_identity(os.getpid())["identity"] == self.request["identity"],
             "V3_GATEWAY_DRAIN_LOST")

    def assert_drained(self):
        self.held()
        uid = pwd.getpwnam("kmjcode").pw_uid
        root_parents(DRAIN_ACK.parent)
        trusted_directory(DRAIN_ACK.parent, uid=uid, private=True)
        ack = json.loads(regular_bytes(DRAIN_ACK, 4096, uid=uid, private=True))
        need(exact(ack, ("schema", "token", "pid", "identity", "revision", "activeRequests", "pendingRequests"))
             and type(ack["schema"]) is int and ack["schema"] == 1
             and ack["token"] == self.request["token"]
             and type(ack["pid"]) is int and ack["pid"] == self.baseline["pid"]
             and ack["revision"] == self.baseline["revision"]
             and type(ack["activeRequests"]) is int and ack["activeRequests"] == 0
             and type(ack["pendingRequests"]) is int and ack["pendingRequests"] == 0,
             "V3_GATEWAY_DRAIN_UNVERIFIED")
        identity = process_identity(ack["pid"])
        need(identity["uid"] == uid and identity["identity"] == ack["identity"]
             and int(self.r.show("MainPID")) == ack["pid"]
             and self.r.show("ActiveState") == "active", "V3_GATEWAY_DRAIN_PROCESS_CHANGED")
        self.held()

    def drain(self):
        root_parents(DRAIN_DIR)
        if os.path.lexists(DRAIN_DIR):
            if not self.reconcile_stale():
                return False
        self.baseline = self.r.verified_live_release()
        stage = pathlib.Path(tempfile.mkdtemp(prefix=".gateway-drain-", dir=DRAIN_DIR.parent))
        try:
            write_exclusive(stage / "request.json", self.bytes, 0o644)
            os.chmod(stage, 0o755)
            sync_directory(stage)
            rename_no_replace(stage, DRAIN_DIR)
            self.owned = True
            sync_directory(DRAIN_DIR.parent)
        finally:
            if os.path.lexists(stage):
                # Remove only our own staging file; never a foreign intent.
                need(regular_bytes(stage / "request.json", 4096) == self.bytes,
                     "V3_GATEWAY_DRAIN_STAGE_CHANGED")
                os.unlink(stage / "request.json")
                os.rmdir(stage)
        deadline = time.monotonic() + 10
        while True:
            self.held()
            try:
                self.assert_drained()
                return True
            except (Blocked, OSError, ValueError):
                if time.monotonic() >= deadline:
                    return False
                time.sleep(0.25)

    def reconcile_stale(self):
        """Archive only a valid root intent whose exact owning process is gone."""
        root_parents(DRAIN_DIR / "request.json")
        before = (os.lstat(DRAIN_DIR), os.lstat(DRAIN_DIR / "request.json"))
        need(set(os.listdir(DRAIN_DIR)) == {"request.json"}, "V3_GATEWAY_DRAIN_ENTRIES_CHANGED")
        raw = regular_bytes(DRAIN_DIR / "request.json", 4096)
        old = json.loads(raw)
        need(exact(old, ("schema", "token", "pid", "identity", "phase"))
             and raw == encode(old)
             and type(old["schema"]) is int and old["schema"] == 1 and old["phase"] == "drain"
             and type(old["token"]) is str and re.fullmatch(r"[a-f0-9-]{36}", old["token"])
             and type(old["pid"]) is int and old["pid"] > 0
             and type(old["identity"]) is str
             and re.fullmatch(r"[a-f0-9-]{36}:[0-9]+", old["identity"]),
             "V3_GATEWAY_STALE_INTENT_UNVERIFIED")
        try:
            os.stat(f"/proc/{old['pid']}")
        except FileNotFoundError:
            gone = True
        else:
            current = process_identity(old["pid"])
            gone = current["identity"] != old["identity"]
            if not gone:
                need(current["uid"] == 0, "V3_GATEWAY_STALE_INTENT_UNVERIFIED")
        if not gone:
            return False
        archive = DRAIN_DIR.parent / (".gateway-drain-recovered-" + old["token"])
        after = (os.lstat(DRAIN_DIR), os.lstat(DRAIN_DIR / "request.json"))
        need(all((left.st_dev, left.st_ino, left.st_mtime_ns, left.st_ctime_ns)
                 == (right.st_dev, right.st_ino, right.st_mtime_ns, right.st_ctime_ns)
                 for left, right in zip(before, after)), "V3_GATEWAY_DRAIN_CHANGED_DURING_RECOVERY")
        need(regular_bytes(DRAIN_DIR / "request.json", 4096) == raw,
             "V3_GATEWAY_DRAIN_CHANGED_DURING_RECOVERY")
        rename_no_replace(DRAIN_DIR, archive)
        sync_directory(archive.parent)
        return True

    def close(self):
        if self.owned:
            self.held()
            need(set(os.listdir(DRAIN_DIR)) == {"request.json"}, "V3_GATEWAY_DRAIN_ENTRIES_CHANGED")
            os.unlink(DRAIN_DIR / "request.json")
            os.rmdir(DRAIN_DIR)
            sync_directory(DRAIN_DIR.parent)
            self.owned = False


class HostAdapter:
    def __init__(self, release, roller, temporary):
        self.r, self.roller, self.tmp = release, roller, temporary
        owner = pwd.getpwnam("kmjsigner")
        need(owner.pw_uid > 0 and owner.pw_dir == str(SIGNER_HOME), "V3_SIGNER_IDENTITY_UNVERIFIED")
        self.uid = owner.pw_uid
        self.key = self.r.trust_key()

    def admit(self):
        need(not os.path.lexists(DISABLED) and not os.path.lexists(LEGACY_DISABLED),
             "V3_DISABLED_BY_OWNER")
        root_parents(POLICY)
        self.policy_bytes = regular_bytes(POLICY, 8192)
        self.policy = validate_policy(json.loads(self.policy_bytes), int(time.time() * 1000))

    def policy_fingerprint(self):
        return digest(self.policy_bytes)

    def preflight_candidate(self, identity):
        expected_policy = self.policy_bytes
        verified_sources()
        result = subprocess.run(["/usr/sbin/runuser", "-u", "kmjsigner", "--", self.r.NODE,
                                 str(SIGNER), "--preflight"], stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, timeout=180, check=False, cwd="/",
                                env={"PATH": "/usr/bin:/bin", "HOME": str(SIGNER_HOME), "LC_ALL": "C"})
        need(result.returncode == 0 and len(result.stdout) <= 4096, "V3_PUBLICATION_PREFLIGHT_REQUIRED")
        receipt = json.loads(result.stdout)
        need(receipt.get("state") == "PRIVATE_BUNDLE_STAGED_NOT_PUBLISHED"
             and receipt.get("revision") == identity["revision"]
             and type(receipt.get("sequence")) is int and receipt["sequence"] == identity["sequence"]
             and receipt.get("publicationAttempted") is False
             and receipt.get("deploymentAttempted") is False, "V3_PUBLICATION_PREFLIGHT_REQUIRED")
        self.admit()
        need(self.policy_bytes == expected_policy, "V3_POLICY_CHANGED_DURING_TRANSACTION")

    def verify_pair(self, raw, signature, archive, revision):
        info = json.loads(raw)
        need(exact(info, ("schema", "product", "channel", "sequence", "version", "revision",
                          "archive", "sha256", "bytes", "nodeMajor", "publishedAt", "keyId"))
             and type(info["schema"]) is int and info["schema"] == 1 and info["nodeMajor"] == 24
             and raw == (json.dumps(info, indent=2, ensure_ascii=False) + "\n").encode()
             and type(info["publishedAt"]) is str
             and re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z", info["publishedAt"])
             and re.fullmatch(rb"[A-Za-z0-9_-]{86}\n", signature), "V3_SIGNED_BYTES_INVALID")
        published = int(datetime.datetime.fromisoformat(info["publishedAt"].replace("Z", "+00:00")).timestamp() * 1000)
        need(published <= int(time.time() * 1000) and type(info["sequence"]) is int
             and info["sequence"] <= self.policy["maxSequence"],
             "V3_POLICY_SEQUENCE_EXHAUSTED")
        parsed = self.r.parse_manifest(raw, revision)
        self.r.verify_signing(raw, signature, self.key)
        need(len(archive) == parsed["bytes"] and digest(archive) == parsed["sha256"],
             "V3_ARCHIVE_INTEGRITY_FAILED")
        identity = {"sequence": parsed["sequence"], "revision": revision,
                    "manifestSha256": digest(raw), "archiveSha256": parsed["sha256"]}
        return validate_release_id(identity), parsed, {"release-manifest.json": raw,
                "release-manifest.sig": signature, parsed["archive"]: archive}

    def bundle(self, identity=None):
        for parent in (pathlib.Path("/"), pathlib.Path("/var"), pathlib.Path("/var/lib")):
            trusted_directory(parent)
        for folder in (SIGNER_HOME, SIGNER_HOME / ".local", SIGNER_HOME / ".local/state",
                       SIGNER_HOME / ".local/state/kmj-codebridge", SPOOL.parent, SPOOL):
            trusted_directory(folder, self.uid, private=folder != SIGNER_HOME)
        names = os.listdir(SPOOL)
        need(len(names) <= 256 and "publication.lock" not in names, "V3_SPOOL_UNCERTAIN")
        candidates = [name for name in names if re.fullmatch(r"seq-[1-9][0-9]{0,4}-[a-f0-9]{40}", name)]
        if identity is not None:
            name = f"seq-{identity['sequence']}-{identity['revision']}"
            need(name in candidates, "V3_STAGED_BUNDLE_MISSING")
        else:
            need(len(candidates) <= 1, "V3_MULTIPLE_UNCONSUMED_BUNDLES")
            if not candidates:
                return None
            name = candidates[0]
        folder = SPOOL / name
        trusted_directory(folder, self.uid, private=True)
        need(set(os.listdir(folder)) == {"release-manifest.json", "release-manifest.sig", "runtime.tar.gz"},
             "V3_BUNDLE_ENTRIES_UNEXPECTED")
        raw = regular_bytes(folder / "release-manifest.json", 4096, uid=self.uid, private=True)
        signature = regular_bytes(folder / "release-manifest.sig", 128, uid=self.uid, private=True)
        archive = regular_bytes(folder / "runtime.tar.gz", MAX_ARCHIVE, uid=self.uid, private=True)
        result = self.verify_pair(raw, signature, archive, name.rsplit("-", 1)[1])
        need(name == f"seq-{result[0]['sequence']}-{result[0]['revision']}"
             and (identity is None or result[0] == identity), "V3_BUNDLE_IDENTITY_CHANGED")
        return result

    def current_main(self):
        p = subprocess.run(["/usr/bin/curl", "-fsS", "--proto", "=https", "--max-time", "15",
                            "--max-filesize", "65536", "-H", "Accept: application/vnd.github+json",
                            MAIN_API], capture_output=True, timeout=20, check=False,
                           env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"})
        need(p.returncode == 0 and len(p.stdout) <= 65536, "V3_MAIN_RECHECK_UNAVAILABLE")
        obj = json.loads(p.stdout)
        value = obj.get("object", {}).get("sha")
        need(obj.get("ref") == "refs/heads/main" and type(value) is str and SHA.fullmatch(value),
             "V3_MAIN_RECHECK_INVALID")
        return value

    def next_release(self):
        # Full exact-SHA evidence is acquired by the installed nonroot signer.
        # Its stdout is never authorization or copied into this process's output.
        verified_sources()
        self.r.verified_live_release()
        p = subprocess.run(["/usr/sbin/runuser", "-u", "kmjsigner", "--", self.r.NODE,
                            str(SIGNER), "--once"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           timeout=600, check=False, cwd="/",
                           env={"PATH": "/usr/bin:/bin", "HOME": str(SIGNER_HOME), "LC_ALL": "C"})
        need(p.returncode in (0, 3), "V3_SIGNER_NOT_READY")
        candidate = self.bundle()
        return candidate[0] if candidate is not None else None

    def public_release(self, identity):
        folder = self.r.STATIC_ROOT / identity["revision"]
        root_parents(folder / "x")
        raw = regular_bytes(folder / "release-manifest.json", 4096)
        signature = regular_bytes(folder / "release-manifest.sig", 128)
        parsed = self.r.parse_manifest(raw, identity["revision"])
        archive = regular_bytes(folder / parsed["archive"], MAX_ARCHIVE)
        result = self.verify_pair(raw, signature, archive, identity["revision"])
        need(result[0] == identity and set(os.listdir(folder)) == set(result[2]),
             "V3_PUBLIC_IDENTITY_CHANGED")
        return result

    def publish(self, identity):
        target = self.r.STATIC_ROOT / identity["revision"]
        if os.path.lexists(target):
            verified = self.public_release(identity)
        else:
            verified = self.bundle(identity)
            current = self.roller.latest_current(self.key)
            need(identity["sequence"] == current[0]["sequence"] + 1, "V3_SEQUENCE_NOT_NEXT")
            self.roller.rollback_ready(current, self.key)
            self.preflight_candidate(identity)
            # This fresh fixed-origin check is adjacent to the first public write.
            need(self.current_main() == identity["revision"], "V3_SOURCE_MOVED_BEFORE_PUBLICATION")
            expected_policy = self.policy_bytes
            self.admit()
            need(self.policy_bytes == expected_policy, "V3_POLICY_CHANGED_DURING_TRANSACTION")
            publish_files(self.r.STATIC_ROOT, identity, verified[2])
        for name, data in verified[2].items():
            self.roller.https_bytes(identity["revision"] + "/" + name, data)

    def acknowledge(self, identity):
        acknowledge(identity)

    def feed(self, identity):
        self.public_release(identity)
        current = self.roller.latest_current(self.key)
        info, archive, blobs = self.roller.validated_release(identity["revision"], self.key)
        candidate = (info["sequence"], identity["revision"], info, archive, blobs)
        need(candidate[0] == identity["sequence"], "V3_PUBLIC_HISTORY_CONFLICT")
        # The enrolled single writer and durable signer ledger select one exact
        # successor. Do not scan or choose the newest of an ever-growing origin.
        need(digest(candidate[4]["release-manifest.json"]) == identity["manifestSha256"],
             "V3_FEED_BYTES_CHANGED")
        if current[0]["sequence"] == identity["sequence"]:
            need(current[0]["revision"] == identity["revision"] and current[2] == candidate[4],
                 "V3_FEED_SEQUENCE_CONFLICT")
            for name, data in current[2].items():
                self.roller.https_bytes("latest/" + name, data)
            return
        need(current[0]["sequence"] + 1 == identity["sequence"], "V3_SEQUENCE_NOT_NEXT")
        self.roller.rollback_ready(current, self.key)
        self.roller.public_archive(candidate[2], candidate[3])
        self.roller.roll_once(self.key, current, candidate)

    def runtime_ready(self, identity):
        _, parsed, _ = self.public_release(identity)
        return self.r.wait_for_runtime(parsed, False)

    def retain_overrides_if_needed(self):
        if len(self.r.show("DropInPaths").split()) < 25:
            return
        live = self.r.verified_live_release()
        folder = self.r.STATIC_ROOT / live["revision"]
        root_parents(folder / "release-manifest.json")
        raw = regular_bytes(folder / "release-manifest.json", 4096)
        parsed = self.r.parse_manifest(raw, live["revision"])
        identity = {"sequence": parsed["sequence"], "revision": live["revision"],
                    "manifestSha256": digest(raw), "archiveSha256": parsed["sha256"]}
        need(identity["sequence"] == live["sequence"], "V3_RETENTION_CURRENT_CHANGED")
        expected_policy = self.policy_fingerprint()

        def acquire(revision, approved_sha256, key, tmp):
            need(revision == identity["revision"] and approved_sha256 == identity["manifestSha256"]
                 and key == self.key, "V3_RETENTION_SOURCE_CHANGED")
            _, metadata, blobs = self.public_release(identity)
            return metadata, blobs

        def before_mutation():
            self.admit()
            need(self.policy_fingerprint() == expected_policy, "V3_POLICY_CHANGED_DURING_TRANSACTION")

        self.r.step_retention({"rev": identity["revision"], "manifest_sha256": identity["manifestSha256"],
                               "step": "retention", "apply": True}, self.key, self.tmp,
                              acquire_release=acquire, before_mutation=before_mutation)

    def cutover(self, identity, before_mutation):
        def acquire(revision, approved_sha256, key, tmp):
            need(revision == identity["revision"] and approved_sha256 == identity["manifestSha256"]
                 and key == self.key, "V3_CUTOVER_SOURCE_CHANGED")
            _, parsed, blobs = self.public_release(identity)
            return parsed, blobs
        self.retain_overrides_if_needed()
        lease = GatewayMaintenance(self.r)
        try:
            if not lease.drain():
                return False

            def begin():
                lease.assert_drained()
                before_mutation()

            self.r.UPDATER_WAIT_SECONDS = 0
            self.r.step_cutover({"rev": identity["revision"], "manifest_sha256": identity["manifestSha256"],
                                 "apply": True, "step": "cutover"}, self.tmp,
                                acquire_release=acquire, before_mutation=begin)
            return True
        finally:
            lease.close()

    def is_live(self, identity):
        observed = self.r.verified_live_release()
        matched = observed["sequence"] == identity["sequence"] and observed["revision"] == identity["revision"]
        self.last_verified_gateway = observed if matched else None
        return matched

    def capture_fence(self):
        gateway_lock_parents(self.r.LOCK)
        raw = regular_bytes(self.r.LOCK, 128, private=True)
        st = os.lstat(self.r.LOCK)
        current = process_identity(os.getpid())
        need(current["uid"] == 0 and raw == str(os.getpid()).encode() + b"\n",
             "V3_CUTOVER_FENCE_UNVERIFIED")
        return validate_cutover_fence({"pid": os.getpid(), "identity": current["identity"],
                "device": st.st_dev, "inode": st.st_ino, "lockSha256": digest(raw)})

    def recover_live(self, identity, fence):
        validate_cutover_fence(fence)
        gateway_lock_parents(self.r.LOCK)
        if not os.path.lexists(self.r.LOCK):
            return self.is_live(identity)

        def attest():
            gateway_lock_parents(self.r.LOCK)
            raw = regular_bytes(self.r.LOCK, 128, private=True)
            st = os.lstat(self.r.LOCK)
            need(st.st_dev == fence["device"] and st.st_ino == fence["inode"]
                 and raw == str(fence["pid"]).encode() + b"\n"
                 and digest(raw) == fence["lockSha256"], "V3_CUTOVER_LOCK_CHANGED")
            try:
                os.stat(f"/proc/{fence['pid']}")
            except FileNotFoundError:
                return True
            current = process_identity(fence["pid"])
            need(current["identity"] != fence["identity"], "V3_CUTOVER_OWNER_STILL_ACTIVE")
            return True

        attest()
        observed = self.r.verified_live_release(attest_recovery_lock=attest)
        healthy = observed["sequence"] == identity["sequence"] and observed["revision"] == identity["revision"]
        self.last_verified_gateway = observed if healthy else None
        if not healthy:
            return False
        attest()
        os.unlink(self.r.LOCK)
        sync_directory(self.r.LOCK.parent)
        return True



# Gateway LIVE does not attest the independently pinned Supervisor services.
# Inspect only these two fixed units. No shell, service mutations or release
# authorization is derived from this observation.
SUPERVISOR_UNITS = (
    ("PRODUCTION", "kmj-codebridge-supervisor.service"),
    ("DEVELOPMENT", "kmj-codebridge-dev-supervisor.service"),
)
SUPERVISOR_PROPERTIES = (
    "LoadState", "NeedDaemonReload", "WorkingDirectory", "ExecStart",
    "ActiveState", "MainPID",
)
SUPERVISOR_RUNTIME = re.compile(
    r"/opt/kmj-codebridge-stable/releases/[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}-[a-f0-9]{12}"
)


def supervisor_binding_status(raw, expected):
    """Classify fixed effective bindings, not signed process or RPC health."""
    if type(raw) is not str or len(raw) > 16384 or type(expected) is not str:
        return "UNVERIFIED"
    if SUPERVISOR_RUNTIME.fullmatch(expected) is None:
        return "UNVERIFIED"
    fields = {}
    for line in raw.splitlines():
        name, sep, value = line.partition("=")
        if not sep or name not in SUPERVISOR_PROPERTIES or name in fields:
            return "UNVERIFIED"
        fields[name] = value
    if set(fields) != set(SUPERVISOR_PROPERTIES):
        return "UNVERIFIED"
    if fields["LoadState"] != "loaded" or fields["NeedDaemonReload"] != "no":
        return "UNVERIFIED"
    cwd = fields["WorkingDirectory"]
    if SUPERVISOR_RUNTIME.fullmatch(cwd) is None:
        return "UNVERIFIED"
    argv = re.findall(r"(?:^|[;{])\s*argv\[\]=([^;{}]+);", fields["ExecStart"])
    if len(argv) != 1:
        return "UNVERIFIED"
    words = argv[0].split()
    if (len(words) < 3 or words[0] not in
            ("/opt/kmj-codebridge-node/bin/node", "/usr/bin/node")
            or words[1] != cwd + "/src/cli.js" or words[2] != "supervisor"):
        return "UNVERIFIED"
    if cwd != expected:
        return "PINNED_OTHER_RELEASE"
    if fields["ActiveState"] == "inactive" and fields["MainPID"] == "0":
        return "CONFIG_MATCH_SOCKET_ACTIVATION_UNVERIFIED"
    if (fields["ActiveState"] == "active"
            and re.fullmatch(r"[1-9][0-9]{0,9}", fields["MainPID"])
            and int(fields["MainPID"]) > 1):
        return "CONFIG_MATCH_PROCESS_RPC_UNVERIFIED"
    return "UNVERIFIED"


def report_supervisor_bindings(adapter, identity):
    # The cycle has already verified the gateway's running release. Use its
    # independently observed immutable directory, not the mutable current link.
    observed = getattr(adapter, "last_verified_gateway", None)
    expected = (str(observed["runtime_dir"]) if type(observed) is dict
                and observed.get("revision") == identity["revision"]
                and observed.get("sequence") == identity["sequence"]
                and "runtime_dir" in observed else "")
    for role, unit in SUPERVISOR_UNITS:
        status = "UNVERIFIED"
        try:
            result = subprocess.run(
                ["/usr/bin/systemctl", "show", "--no-pager", unit,
                 *[f"--property={name}" for name in SUPERVISOR_PROPERTIES]],
                capture_output=True, timeout=8, check=False,
                env={"PATH": "/usr/bin:/bin", "LC_ALL": "C", "SYSTEMD_PAGER": "cat"})
            if result.returncode == 0 and len(result.stdout) <= 16384:
                status = supervisor_binding_status(result.stdout.decode("utf-8"), expected)
        except (OSError, subprocess.SubprocessError, UnicodeError):
            pass
        print(f"V3_{role}_SUPERVISOR_BINDING={status}")
    # Config alignment alone cannot attest the signed Supervisor process,
    # authenticated reconnect, update authority or Windows fleet state.
    print("V3_SUPERVISOR_AUTO_UPDATE=NOT_ATTESTED")
    print("V3_FLEET_LIVE=NOT_ATTESTED")


def run(argv):
    need(argv == [], "V3_ARGUMENTS_NOT_ALLOWED")
    need(os.geteuid() == 0 and sys.platform == "linux"
         and socket.gethostname().split(".")[0].lower() == "kmj-elite", "V3_OWNER_HOST_REQUIRED")
    root_parents(LOCK)
    trusted_directory(STATE_DIR)
    fd = os.open(LOCK, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    try:
        st = os.fstat(fd)
        need(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and st.st_nlink == 1
             and stat.S_IMODE(st.st_mode) == 0o600, "V3_LOCK_UNTRUSTED")
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("ARTIFACT_RELEASE_V3=ANOTHER_TICK_ACTIVE")
            return 0
        verified_sources()
        r = load_module("v3_release", "scripts/production/owner_elite_release.py")
        roller = load_module("v3_roller", "scripts/production/owner_roll_signed_latest_feed_20261115.py")
        state = load_state()
        with tempfile.TemporaryDirectory(prefix="v3-tick-", dir=STATE_DIR) as directory:
            adapter = HostAdapter(r, roller, pathlib.Path(directory))
            outcome, observed_state = cycle(adapter, state, int(time.time()), save_state)
            if observed_state["phase"] == "live":
                report_supervisor_bindings(adapter, observed_state["release"])
        print("ARTIFACT_RELEASE_V3=" + outcome)
        return 2 if outcome.startswith("BLOCKED_") else 0
    finally:
        os.close(fd)


if __name__ == "__main__":
    try:
        raise SystemExit(run(sys.argv[1:]))
    except Exception as error:
        print("ARTIFACT_RELEASE_V3=BLOCKED")
        print("REASON=" + (str(error) if isinstance(error, Blocked) else "V3_OPERATION_UNVERIFIED"))
        raise SystemExit(2) from None
