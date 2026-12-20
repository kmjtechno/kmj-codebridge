#!/usr/bin/env python3
"""Owner-only, exact predecessor-to-successor V3 gateway-lock repair.

Default is a read-only plan. The apply operation changes one controller file,
temporarily quiesces its timer, and preserves enrollment, durable release state,
the existing flock inode and the running gateway. It does not sign or deploy.
"""
import contextlib
import fcntl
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
import time
import types

INSTALL = Path("/usr/local/lib/kmj-codebridge-release-v3")
TARGET = INSTALL / "scripts/production/owner_elite_artifact_release_v3.py"
MANIFEST = INSTALL / "installed-sources.json"
POLICY = Path("/etc/kmj-codebridge-release/artifact-v3-policy.json")
STATE = Path("/var/lib/kmj-codebridge-release/artifact-v3-state.json")
LOCK = STATE.with_name("artifact-v3.lock")
UNITS = Path("/etc/systemd/system")
SERVICE = "kmj-codebridge-artifact-release-v3.service"
TIMER = "kmj-codebridge-artifact-release-v3.timer"
OLD = "1298310464df572ed71e05dc69193757a2a9efe8e4a0f364fd0a74f4193559dc"
NEW = "cb6c4e730264db3f3949836ff5e5de1897995295e1e6094f1982ee5b8faa3828"
MANIFEST_SHA256 = "c557cf94a2aa22818a38d13224da58fea977ece234db83a36c5f2ae5287b0e19"
UNIT_PINS = {
    SERVICE: "5e050c4996479aa56fd7121e5d3fe565e321fd15d799412685fd327c22d201f9",
    TIMER: "dc19b669c025a0b2b4b318beeb4e4195ba74b6354ad779bd7fdfbbd1e8d38390",
}
CONFIRM = "--confirm-owner-reviewed-v3-gateway-lock-upgrade"
VALIDATOR = b'''def gateway_lock_parents(file):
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


'''
PATCHES = (
    (b'LOCK = STATE_DIR / "artifact-v3.lock"\n',
     b'LOCK = STATE_DIR / "artifact-v3.lock"\n'
     b'GATEWAY_LOCK = pathlib.Path("/run/lock/kmj-codebridge-gateway-release.lock")\n'),
    (b'def regular_bytes(file, limit, *, uid=0, private=False):\n',
     VALIDATOR + b'def regular_bytes(file, limit, *, uid=0, private=False):\n'),
    (b'    def capture_fence(self):\n        root_parents(self.r.LOCK)\n',
     b'    def capture_fence(self):\n        gateway_lock_parents(self.r.LOCK)\n'),
    (b'        validate_cutover_fence(fence)\n        if not os.path.lexists(self.r.LOCK):\n',
     b'        validate_cutover_fence(fence)\n        gateway_lock_parents(self.r.LOCK)\n'
     b'        if not os.path.lexists(self.r.LOCK):\n'),
    (b'        def attest():\n            root_parents(self.r.LOCK)\n',
     b'        def attest():\n            gateway_lock_parents(self.r.LOCK)\n'),
)


class Blocked(Exception):
    pass


def need(ok, code):
    if not ok:
        raise Blocked(code)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def successor(raw):
    need(digest(raw) == OLD, "V3_UPGRADE_PREDECESSOR_MISMATCH")
    for before, after in PATCHES:
        need(raw.count(before) == 1, "V3_UPGRADE_PATCH_ANCHOR_MISMATCH")
        raw = raw.replace(before, after)
    need(digest(raw) == NEW, "V3_UPGRADE_SUCCESSOR_MISMATCH")
    return raw


def validate_enrollment(modules, policy_raw, state_raw, now):
    policy, state = json.loads(policy_raw), json.loads(state_raw)
    for module in modules:
        try:
            module.validate_policy(policy, now)
            module.validate_state(state)
        except module.Blocked:
            raise Blocked("V3_UPGRADE_ENROLLMENT_UNVERIFIED") from None
    need(state["phase"] not in ("blocked", "cutover_started") and state["cutoverFence"] is None,
         "V3_UPGRADE_UNCERTAIN_TRANSACTION")
    if state["phase"] not in ("idle", "live"):
        need(state["policySha256"] == digest(policy_raw), "V3_UPGRADE_POLICY_BINDING_CHANGED")
    if state["release"] is not None:
        need(state["release"]["sequence"] <= policy["maxSequence"], "V3_UPGRADE_POLICY_LIMIT_EXCEEDED")
    return state


def validate_units(service, timer):
    for value, name in ((service, SERVICE), (timer, TIMER)):
        need(value.get("Id") == name and value.get("LoadState") == "loaded"
             and value.get("FragmentPath") == str(UNITS / name)
             and value.get("DropInPaths") == "" and value.get("NeedDaemonReload") == "no",
             "V3_UPGRADE_UNIT_UNVERIFIED")
        need(value.get("Job") in ("", "0", "0 /"), "V3_UPGRADE_SERVICE_BUSY")
    need((service.get("ActiveState"), service.get("SubState"))
         in (("inactive", "dead"), ("failed", "failed"))
         and service.get("MainPID") == "0" and service.get("UnitFileState") == "static",
         "V3_UPGRADE_SERVICE_BUSY")
    need((timer.get("ActiveState"), timer.get("SubState"))
         in (("active", "waiting"), ("inactive", "dead"))
         and timer.get("UnitFileState") in ("enabled", "disabled"),
         "V3_UPGRADE_TIMER_UNVERIFIED")
    return True


def strict_parents(path):
    for folder in reversed(Path(path).parents):
        s = os.lstat(folder)
        need(stat.S_ISDIR(s.st_mode) and s.st_uid == os.geteuid()
             and not s.st_mode & 0o022, "V3_UPGRADE_PARENT_UNTRUSTED")


def file_fields(s):
    return tuple(getattr(s, name) for name in ("st_dev", "st_ino", "st_uid", "st_gid",
                 "st_mode", "st_nlink", "st_size", "st_mtime_ns", "st_ctime_ns"))


def snapshot(path, *, private=False, empty=False, limit=1048576):
    """Stable no-follow leaf read; callers first establish trusted parents."""
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    try:
        s = os.fstat(fd)
        need(stat.S_ISREG(s.st_mode) and s.st_uid == os.geteuid() and s.st_nlink == 1
             and not s.st_mode & (0o6077 if private else 0o6022)
             and (0 if empty else 1) <= s.st_size <= limit, "V3_UPGRADE_FILE_UNTRUSTED")
        raw = bytearray()
        while len(raw) < s.st_size:
            piece = os.read(fd, min(s.st_size - len(raw), 1048576))
            need(piece, "V3_UPGRADE_FILE_CHANGED")
            raw.extend(piece)
        need(file_fields(s) == file_fields(os.fstat(fd)) == file_fields(os.lstat(path)),
             "V3_UPGRADE_FILE_CHANGED")
        return {"data": bytes(raw), "fields": file_fields(s),
                "identity": (s.st_dev, s.st_ino, s.st_uid), "mode": stat.S_IMODE(s.st_mode)}
    finally:
        os.close(fd)


def sync_directory(folder):
    fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def exclusive(path, raw, mode):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, mode)
    try:
        s = os.fstat(fd)
        need(stat.S_ISREG(s.st_mode) and s.st_uid == os.geteuid() and s.st_nlink == 1,
             "V3_UPGRADE_CREATED_FILE_UNTRUSTED")
        identity = (s.st_dev, s.st_ino, s.st_uid)
        os.fchmod(fd, mode)
        offset = 0
        while offset < len(raw):
            count = os.write(fd, raw[offset:])
            need(count > 0, "V3_UPGRADE_SHORT_WRITE")
            offset += count
        os.fsync(fd)
    finally:
        os.close(fd)
    sync_directory(path.parent)
    result = snapshot(path, private=mode == 0o600)
    need(result["identity"] == identity and result["data"] == raw and result["mode"] == mode,
         "V3_UPGRADE_WRITE_READBACK_FAILED")
    return result


@contextlib.contextmanager
def existing_lock(path):
    # No O_CREAT, unlink or rename: every tick must use the same lock domain.
    expected = snapshot(path, private=True, empty=True, limit=128)
    need(expected["mode"] == 0o600, "V3_UPGRADE_LOCK_UNTRUSTED")
    fd = os.open(path, os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Blocked("V3_UPGRADE_ANOTHER_TICK_ACTIVE") from None

        def held():
            need(file_fields(os.fstat(fd)) == expected["fields"]
                 and snapshot(path, private=True, empty=True, limit=128) == expected,
                 "V3_UPGRADE_LOCK_CHANGED")
        held()
        yield held
        held()
    finally:
        os.close(fd)


def same_replacement(current, created):
    return (current["identity"] == created["identity"] and current["data"] == created["data"]
            and current["mode"] == created["mode"])


def upgrade_transaction(host, apply=False):
    plan = host.plan()
    before = plan["target"]
    if before["data"] == plan["new"]:
        host.verify(plan, before, paused=False)
        return {"status": "ALREADY_INSTALLED", "timerActive": plan["timerActive"]}
    if not apply:
        host.verify(plan, before, paused=False)
        return {"status": "DRY_RUN", "timerActive": plan["timerActive"]}

    with existing_lock(host.lock) as held:
        host.verify(plan, before, paused=False)
        stage, created = None, None
        try:
            if plan["timerActive"]:
                host.stop_timer()
            held()
            host.verify(plan, before, paused=True)
            # Stage beneath the target's parent, including on bind-mounted installs.
            stage = Path(tempfile.mkdtemp(prefix=".v3-gateway-lock-upgrade-", dir=host.target.parent))
            os.chmod(stage, 0o700)
            sync_directory(stage.parent)
            backup = stage / "controller.original.py"
            exclusive(backup, before["data"], 0o600)
            host.backup = str(backup)
            pending = stage / "controller.pending.py"
            created = exclusive(pending, plan["new"], before["mode"])
            need(created["identity"][0] == before["identity"][0], "V3_UPGRADE_FILESYSTEM_CHANGED")
            held()
            host.verify(plan, before, paused=True)
            os.replace(pending, host.target)
            sync_directory(host.target.parent)
            sync_directory(stage)
            after = snapshot(host.target)
            need(same_replacement(after, created), "V3_UPGRADE_REPLACEMENT_CHANGED")
            held()
            host.verify(plan, after, paused=True)
        except BaseException:
            # Never overwrite an independent owner change, even with equal bytes.
            held()
            current = snapshot(host.target)
            if current != before:
                need(created is not None and same_replacement(current, created),
                     "V3_UPGRADE_RECOVERY_TARGET_CHANGED")
                need(snapshot(stage / "controller.original.py", private=True)["data"] == before["data"],
                     "V3_UPGRADE_BACKUP_CHANGED")
                restore = stage / "controller.rollback.py"
                restored = exclusive(restore, before["data"], before["mode"])
                held()
                need(snapshot(host.target) == current, "V3_UPGRADE_RECOVERY_TARGET_CHANGED")
                os.replace(restore, host.target)
                sync_directory(host.target.parent)
                sync_directory(stage)
                current = snapshot(host.target)
                need(same_replacement(current, restored), "V3_UPGRADE_ROLLBACK_UNVERIFIED")
            # Unknown guards or lock ownership leave the timer stopped for reconciliation.
            host.verify(plan, current, paused=True)
            held()
            host.restore_timer(plan)
            host.verify(plan, current, paused=False)
            raise
        # A timer restart failure does not authorize another file replacement.
        held()
        host.restore_timer(plan)
        host.verify(plan, after, paused=False)
        return {"status": "APPLIED", "backup": str(backup), "timerActive": plan["timerActive"]}


def loaded_module(raw, filename, name):
    module = types.ModuleType(name)
    module.__file__ = str(filename)
    exec(compile(raw, str(filename), "exec"), module.__dict__)
    return module


class Host:
    """Only fixed reviewed paths and bounded systemd observations reach this adapter."""
    target, lock = TARGET, LOCK
    backup = None

    def command(self, *argv):
        result = subprocess.run(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, timeout=30, check=False, cwd="/",
                                env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"})
        need(result.returncode == 0 and len(result.stdout) <= 16384, "V3_UPGRADE_SYSTEMD_COMMAND_FAILED")
        return result.stdout.decode("utf8", "strict")

    def unit(self, name):
        need(name in (SERVICE, TIMER), "V3_UPGRADE_UNIT_UNEXPECTED")
        fields = "Id,LoadState,ActiveState,SubState,MainPID,UnitFileState,Job,FragmentPath,DropInPaths,NeedDaemonReload"
        raw = self.command("/usr/bin/systemctl", "show", name, "--no-pager", "--property=" + fields)
        pairs = [line.split("=", 1) for line in raw.splitlines() if line]
        need(all(len(row) == 2 and row[0] in fields.split(",") for row in pairs)
             and len({row[0] for row in pairs}) == len(pairs), "V3_UPGRADE_UNIT_OUTPUT_UNVERIFIED")
        return dict(pairs)

    def plan(self):
        guards = {}

        def read(file, *, private=False, limit=1048576):
            strict_parents(file)
            observed = snapshot(file, private=private, limit=limit)
            need(observed["mode"] == (0o600 if private else 0o644), "V3_UPGRADE_FILE_MODE_UNEXPECTED")
            guards[file] = observed
            return observed["data"]

        raw = read(self.target)
        before = guards.pop(self.target)
        need(digest(raw) in (OLD, NEW), "V3_UPGRADE_CONTROLLER_UNEXPECTED")
        new = successor(raw) if digest(raw) == OLD else raw
        current = loaded_module(raw, self.target, "v3_upgrade_installed_controller")
        candidate = loaded_module(new, self.target, "v3_upgrade_candidate_controller")
        pins_raw = read(MANIFEST, limit=16384)
        need(digest(pins_raw) == MANIFEST_SHA256, "V3_UPGRADE_DEPENDENCY_MAP_CHANGED")
        pins = json.loads(pins_raw)
        need(type(pins) is dict and set(pins) == set(current.SOURCE_FILES) == set(candidate.SOURCE_FILES),
             "V3_UPGRADE_DEPENDENCY_MAP_CHANGED")
        for name, expected in pins.items():
            need(digest(read(INSTALL / name)) == expected, "V3_UPGRADE_DEPENDENCY_CHANGED")
        policy_raw = read(POLICY, limit=8192)
        state_raw = read(STATE, private=True, limit=4096)
        state = validate_enrollment((current, candidate), policy_raw, state_raw, int(time.time() * 1000))
        for file in (current.DISABLED, current.LEGACY_DISABLED, current.DRAIN_DIR, candidate.GATEWAY_LOCK):
            need(not os.path.lexists(file), "V3_UPGRADE_RELEASE_FENCE_PRESENT")
        try:
            candidate.gateway_lock_parents(candidate.GATEWAY_LOCK)
        except candidate.Blocked:
            raise Blocked("V3_UPGRADE_GATEWAY_LOCK_PARENT_UNVERIFIED") from None
        strict_parents(self.lock)
        guards[self.lock] = snapshot(self.lock, private=True, empty=True, limit=128)
        need(guards[self.lock]["mode"] == 0o600,
             "V3_UPGRADE_LOCK_UNTRUSTED")
        for name, expected in UNIT_PINS.items():
            need(digest(read(UNITS / name)) == expected, "V3_UPGRADE_UNIT_BYTES_CHANGED")
        service, timer = self.unit(SERVICE), self.unit(TIMER)
        validate_units(service, timer)
        # Dependency bytes were already pinned and captured; never import a second path read.
        name = "scripts/production/owner_elite_release.py"
        release = loaded_module(guards[INSTALL / name]["data"], INSTALL / name, "v3_upgrade_release_reference")
        try:
            live = release.verified_live_release()
        except release.Blocked:
            raise Blocked("V3_UPGRADE_GATEWAY_BASELINE_UNVERIFIED") from None
        gateway = (live["sequence"], live["revision"], live["pid"], str(live["runtime_dir"]))
        if state["phase"] == "live":
            need(gateway[:2] == (state["release"]["sequence"], state["release"]["revision"]),
                 "V3_UPGRADE_LIVE_STATE_DRIFT")
        need(not os.path.lexists(current.DRAIN_DIR) and not os.path.lexists(candidate.GATEWAY_LOCK),
             "V3_UPGRADE_RELEASE_FENCE_PRESENT")
        return {"target": before, "new": new, "guards": guards, "gateway": gateway,
                "service": service, "timer": timer, "timerActive": timer["ActiveState"] == "active",
                "timerEnabled": timer["UnitFileState"], "state": state}

    def verify(self, plan, target, paused):
        fresh = self.plan()
        expected_timer = dict(plan["timer"])
        if paused:
            expected_timer.update(ActiveState="inactive", SubState="dead")
        need(fresh["target"] == target, "V3_UPGRADE_TARGET_CHANGED")
        # A tick excluded by our flock can turn a prior failed oneshot into an
        # inactive successful one. Both observations must independently be idle;
        # their loaded unit identity and all other fields must stay unchanged.
        service_identity = lambda value: {k: v for k, v in value.items()
                                          if k not in ("ActiveState", "SubState")}
        need(fresh["guards"] == plan["guards"] and fresh["gateway"] == plan["gateway"]
             and service_identity(fresh["service"]) == service_identity(plan["service"]),
             "V3_UPGRADE_GUARDS_CHANGED")
        need(fresh["timer"] == expected_timer, "V3_UPGRADE_TIMER_CHANGED")

    def stop_timer(self):
        self.command("/usr/bin/systemctl", "stop", TIMER)

    def restore_timer(self, plan):
        if plan["timerActive"]:
            self.command("/usr/bin/systemctl", "start", TIMER)


def main(argv):
    need(argv in ([], ["--apply", CONFIRM]), "V3_UPGRADE_ARGUMENTS_NOT_ALLOWED")
    need(os.geteuid() == 0 and sys.platform == "linux"
         and socket.gethostname().split(".")[0].lower() == "kmj-elite", "V3_UPGRADE_OWNER_HOST_REQUIRED")
    host = Host()
    try:
        result = upgrade_transaction(host, apply=bool(argv))
    except BaseException:
        if host.backup is not None:
            print("V3_GATEWAY_LOCK_UPGRADE_BACKUP=" + host.backup)
        raise
    print("V3_GATEWAY_LOCK_UPGRADE=" + result["status"])
    print("CONTROLLER_SHA256=" + (NEW if result["status"] != "DRY_RUN" else OLD))
    print("ENROLLMENT_POLICY_AND_RELEASE_STATE=PRESERVED")
    print("GATEWAY_PID_AND_RUNTIME=PRESERVED")
    print("GATEWAY_RESTARTED=NO")
    print("SIGNING_AND_DEPLOYMENT=NOT_STARTED")
    print("V3_TIMER_ACTIVE=" + ("YES" if result["timerActive"] else "NO"))
    if result.get("backup"):
        print("V3_GATEWAY_LOCK_UPGRADE_BACKUP=" + result["backup"])
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv[1:]))
    except Exception as error:
        print("V3_GATEWAY_LOCK_UPGRADE=BLOCKED")
        print("REASON=" + (str(error) if type(error) is Blocked and re.fullmatch(r"[A-Z][A-Z0-9_]{1,95}", str(error))
                           else "V3_UPGRADE_OPERATION_UNVERIFIED"))
        raise SystemExit(2) from None
