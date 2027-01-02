#!/usr/bin/env python3
"""Owner-only recovery of one *attested*, dead-owner V3 gateway-cutover lock.

Dry-run by default. This does not sign, advance the release state, write a
systemd drop-in, restart a gateway, or perform a release. The apply mode
quiesces only the already-enabled V3 timer, preserves the original lock inode
under /run/lock and its evidence durably under the root-owned V3 state tree,
then re-enables exactly that timer. Any uncertainty fails closed.
"""

import ctypes
import fcntl
import hashlib
import types
import json
import os
from pathlib import Path
import re
import socket
import stat
import subprocess
import sys
import time
import uuid

HOST = "kmj-elite"
ROOT = Path("/usr/local/lib/kmj-codebridge-release-v3")
CONTROLLER = ROOT / "scripts/production/owner_elite_artifact_release_v3.py"
RELEASE = ROOT / "scripts/production/owner_elite_release.py"
# Exact reviewed Universal V3 controller successor (no trust-on-first-use or floating pin).
CONTROLLER_SHA = "7444025fb6b98b459d6d9aa3d6ef4963fb764a2b59a60d129b2f036c74597ec3"
COOLDOWN_SHA = "8b5872f8d518be7f6711bd99b9a435a4de1fb787940b100c2953438acce70246"
RELEASE_SHA = "33bcac569e0a39e13f04949fe1d0f9991c8022e07c939e9478427ac14e189136"
V3_STATE = Path("/var/lib/kmj-codebridge-release/artifact-v3-state.json")
V3_LOCK = Path("/var/lib/kmj-codebridge-release/artifact-v3.lock")
OWNER_LOCK = Path("/run/lock/kmj-codebridge-gateway-release.lock")
RECEIPT_DIR = V3_STATE.parent / "orphaned-gateway-lock-recovery"
TIMER = "kmj-codebridge-artifact-release-v3.timer"
SERVICE = "kmj-codebridge-artifact-release-v3.service"
CONFIRM = "--confirm-owner-attested-orphan-lock-recovery"
FIELDS = ("st_dev", "st_ino", "st_uid", "st_gid", "st_mode", "st_nlink", "st_size", "st_mtime_ns", "st_ctime_ns")


class Blocked(Exception):
    pass


def need(ok, reason):
    if not ok:
        raise Blocked(reason)


def fields(st):
    return tuple(getattr(st, k) for k in FIELDS)


def structural_fields(st):
    return tuple(getattr(st, k) for k in FIELDS if k != "st_ctime_ns")


def root_parents(file):
    for folder in reversed(file.parents):
        st = os.lstat(folder)
        need(stat.S_ISDIR(st.st_mode) and not stat.S_ISLNK(st.st_mode)
             and st.st_uid == 0 and not st.st_mode & 0o022,
             "RECOVERY_UNTRUSTED_ANCESTOR")


def stable_file(file, limit, *, private=False, empty=False):
    root_parents(file)
    fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    try:
        before = os.fstat(fd)
        need(stat.S_ISREG(before.st_mode) and before.st_uid == 0 and before.st_nlink == 1
             and not before.st_mode & (0o077 if private else 0o022)
             and (0 if empty else 1) <= before.st_size <= limit,
             "RECOVERY_UNTRUSTED_FILE")
        raw = os.read(fd, limit + 1)
        after = os.fstat(fd)
        again = os.lstat(file)
        need(len(raw) == before.st_size and fields(before) == fields(after) == fields(again),
             "RECOVERY_FILE_CHANGED")
        return raw, before
    finally:
        os.close(fd)


def gateway_lock_snapshot(controller):
    controller.gateway_lock_parents(OWNER_LOCK)
    fd = os.open(OWNER_LOCK, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    try:
        before = os.fstat(fd)
        need(stat.S_ISREG(before.st_mode) and before.st_uid == 0 and before.st_nlink == 1
             and stat.S_IMODE(before.st_mode) == 0o600 and 1 <= before.st_size <= 128,
             "RECOVERY_GATEWAY_LOCK_UNTRUSTED")
        data = os.read(fd, 129)
        after = os.fstat(fd)
        at_path = os.lstat(OWNER_LOCK)
        need(len(data) == before.st_size and fields(before) == fields(after) == fields(at_path),
             "RECOVERY_GATEWAY_LOCK_CHANGED")
    finally:
        os.close(fd)
    matched = re.fullmatch(rb"([1-9][0-9]{0,9})\n", data)
    need(matched is not None, "RECOVERY_GATEWAY_LOCK_FORMAT_INVALID")
    pid = int(matched.group(1))
    need(pid <= 2 ** 31 - 1, "RECOVERY_GATEWAY_LOCK_PID_INVALID")
    return {"pid": pid, "bytes": data, "stat": before}


def require_dead_owner(pid):
    try:
        os.stat(f"/proc/{pid}")
    except FileNotFoundError:
        return
    except OSError:
        raise Blocked("RECOVERY_LOCK_OWNER_UNVERIFIED") from None
    raise Blocked("RECOVERY_LOCK_OWNER_STILL_EXISTS")


def units(*, timer_stopped=False):
    names = (SERVICE, TIMER)
    values = []
    for name in names:
        argv = ("/usr/bin/systemctl", "show", name, "--no-pager", "--property="
                "Id,LoadState,ActiveState,SubState,MainPID,UnitFileState,Job,FragmentPath,DropInPaths,NeedDaemonReload")
        proc = subprocess.run(argv, capture_output=True, text=True, timeout=15, check=False,
                              cwd="/", env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"})
        need(proc.returncode == 0 and len(proc.stdout) < 16384, "RECOVERY_SYSTEMD_STATUS_UNAVAILABLE")
        data = dict(line.split("=", 1) for line in proc.stdout.splitlines() if "=" in line)
        need(data.get("Id") == name and data.get("LoadState") == "loaded"
             and data.get("NeedDaemonReload") == "no" and data.get("DropInPaths") == ""
             and data.get("Job") in ("", "0", "0 /")
             and data.get("FragmentPath") == f"/etc/systemd/system/{name}",
             "RECOVERY_UNIT_DRIFT")
        values.append(data)
    service, timer = values
    need((service.get("ActiveState"), service.get("SubState"))
         in (("inactive", "dead"), ("failed", "failed"))
         and service.get("MainPID") == "0" and service.get("UnitFileState") == "static",
         "RECOVERY_RELEASE_SERVICE_BUSY")
    allowed_timer = (("inactive", "dead") if timer_stopped else ("active", "waiting"))
    need((timer.get("ActiveState"), timer.get("SubState")) == allowed_timer
         and timer.get("UnitFileState") == "enabled",
         "RECOVERY_RELEASE_TIMER_STATE_UNEXPECTED")
    return service, timer


def unit_action(action):
    need(action in ("stop", "start"), "RECOVERY_UNIT_ACTION_INVALID")
    proc = subprocess.run(("/usr/bin/systemctl", action, TIMER), capture_output=True,
                          timeout=30, check=False, cwd="/",
                          env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"})
    need(proc.returncode == 0, "RECOVERY_TIMER_ACTION_FAILED")


def assert_timer_resumed():
    proc = subprocess.run(("/usr/bin/systemctl", "show", TIMER, "--no-pager",
                           "--property=Id,LoadState,UnitFileState,ActiveState,SubState,Job"),
                          capture_output=True, text=True, timeout=15, check=False,
                          cwd="/", env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"})
    need(proc.returncode == 0, "RECOVERY_TIMER_RESUME_UNVERIFIED")
    value = dict(line.split("=", 1) for line in proc.stdout.splitlines() if "=" in line)
    need(value.get("Id") == TIMER and value.get("LoadState") == "loaded"
         and value.get("UnitFileState") == "enabled"
         and (value.get("ActiveState"), value.get("SubState")) == ("active", "waiting")
         and value.get("Job") in ("", "0", "0 /"),
         "RECOVERY_TIMER_RESUME_UNVERIFIED")


def module_from_pinned(file, digest):
    raw, _ = stable_file(file, 1048576)
    actual = hashlib.sha256(raw).hexdigest()
    need(actual == digest or (file == CONTROLLER and digest == CONTROLLER_SHA
                              and actual == COOLDOWN_SHA),
         "RECOVERY_INSTALLED_SOURCE_MISMATCH")
    module = types.ModuleType("v3_recovery_" + file.stem)
    module.__file__ = str(file)
    exec(compile(raw, str(file), "exec"), module.__dict__)
    return module


def signed_live_proof(release, observed):
    revision = observed["revision"]
    folder = release.STATIC_ROOT / revision
    root_parents(folder / "release-manifest.json")
    raw = release.regular_owner_file(folder / "release-manifest.json", private=False, max_size=4096)
    signature = release.regular_owner_file(folder / "release-manifest.sig", private=False, max_size=4096)
    parsed = release.parse_manifest(raw, revision)
    release.verify_signing(raw, signature, release.trust_key())
    need(parsed["sequence"] == observed["sequence"]
         and parsed["runtime_dir"] == observed["runtime_dir"],
         "RECOVERY_SIGNED_GATEWAY_IDENTITY_MISMATCH")
    return True


def preflight(controller, release, *, timer_stopped=False):
    # Every call is read-only, including the health probe's authenticated-free
    # MCP tool catalog and instance-commit checks at direct and local Nginx.
    controller.verified_sources()
    service, timer = units(timer_stopped=timer_stopped)
    need(not os.path.lexists(controller.DISABLED) and not os.path.lexists(controller.LEGACY_DISABLED)
         and not os.path.lexists(controller.DRAIN_DIR), "RECOVERY_RELEASE_FENCE_PRESENT")
    policy = controller.regular_bytes(controller.POLICY, 8192)
    controller.validate_policy(json.loads(policy), int(time.time() * 1000))
    state = controller.load_state()
    need(state["phase"] == "feed_ready" and state["errorCode"] is None
         and state["cutoverFence"] is None and state["release"] is not None
         and state["policySha256"] == hashlib.sha256(policy).hexdigest(),
         "RECOVERY_V3_TRANSACTION_NOT_SAFE")

    before = gateway_lock_snapshot(controller)
    require_dead_owner(before["pid"])

    def attest():
        found = gateway_lock_snapshot(controller)
        need(found["bytes"] == before["bytes"]
             and fields(found["stat"]) == fields(before["stat"]),
             "RECOVERY_LOCK_CHANGED_DURING_PROOF")
        require_dead_owner(before["pid"])
        return True

    try:
        observed = release.verified_live_release(attest_recovery_lock=attest)
    except release.Blocked:
        raise Blocked("RECOVERY_GATEWAY_HEALTH_NOT_ATTESTED") from None
    attest()
    signed_live_proof(release, observed)
    target = state["release"]
    need(observed["sequence"] + 1 == target["sequence"]
         and observed["revision"] != target["revision"],
         "RECOVERY_EXPECTED_PREDECESSOR_NOT_LIVE")
    need(controller.load_state() == state, "RECOVERY_STATE_CHANGED_DURING_PROOF")
    need(units(timer_stopped=timer_stopped) == (service, timer), "RECOVERY_UNIT_CHANGED_DURING_PROOF")
    return {"ownerLock": before, "gateway": observed, "state": state,
            "service": service, "timer": timer}


def resume_proof(controller, release, baseline):
    new = preflight(controller, release, timer_stopped=True)
    need(new["ownerLock"]["bytes"] == baseline["ownerLock"]["bytes"]
         and fields(new["ownerLock"]["stat"]) == fields(baseline["ownerLock"]["stat"]),
         "RECOVERY_LOCK_CHANGED_DURING_PROOF")
    need(new["gateway"] == baseline["gateway"] and new["state"] == baseline["state"]
         and new["service"] == baseline["service"]
         and {k: v for k, v in new["timer"].items() if k not in ("ActiveState", "SubState")}
             == {k: v for k, v in baseline["timer"].items() if k not in ("ActiveState", "SubState")},
         "RECOVERY_BASELINE_CHANGED")
    return new


def verified_flock():
    raw, st = stable_file(V3_LOCK, 128, private=True, empty=True)
    need(stat.S_IMODE(st.st_mode) == 0o600, "RECOVERY_CONTROLLER_LOCK_UNTRUSTED")
    fd = os.open(V3_LOCK, os.O_RDWR | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    try:
        need(fields(st) == fields(os.fstat(fd)), "RECOVERY_CONTROLLER_LOCK_CHANGED")
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Blocked("RECOVERY_CONTROLLER_TICK_ACTIVE") from None
        need(fields(st) == fields(os.fstat(fd)), "RECOVERY_CONTROLLER_LOCK_CHANGED")
        return fd
    except BaseException:
        os.close(fd)
        raise


def write_durable_receipt(path, data):
    root_parents(path)
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    try:
        os.fchmod(fd, 0o600)
        count = 0
        while count < len(data):
            wrote = os.write(fd, data[count:])
            need(wrote > 0, "RECOVERY_RECEIPT_SHORT_WRITE")
            count += wrote
        os.fsync(fd)
    finally:
        os.close(fd)
    dfd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        os.fsync(dfd)
    finally:
        os.close(dfd)


def rename_no_replace(source, destination):
    libc = ctypes.CDLL(None, use_errno=True)
    fn = getattr(libc, "renameat2", None)
    need(fn is not None, "RECOVERY_RENAME_NOREPLACE_UNAVAILABLE")
    fn.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    fn.restype = ctypes.c_int
    need(fn(-100, os.fsencode(source), -100, os.fsencode(destination), 1) == 0,
         "RECOVERY_ATOMIC_ARCHIVE_FAILED")


def archive_exact_lock(controller, before, observed):
    marker = str(uuid.uuid4())
    if not os.path.lexists(RECEIPT_DIR):
        os.mkdir(RECEIPT_DIR, 0o700)
        parent_fd = os.open(RECEIPT_DIR.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            os.fsync(parent_fd)
        finally:
            os.close(parent_fd)
    st = os.lstat(RECEIPT_DIR)
    need(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and stat.S_IMODE(st.st_mode) == 0o700,
         "RECOVERY_ARCHIVE_DIR_UNTRUSTED")
    saved = RECEIPT_DIR / ("orphan-" + marker + ".json")
    receipt = {"schema": 1, "source": str(OWNER_LOCK),
               "ownerPid": before["pid"], "lockRaw": before["bytes"].decode("ascii"),
               "lockInode": before["stat"].st_ino, "lockDevice": before["stat"].st_dev,
               "gatewaySequence": observed["sequence"], "gatewayRevision": observed["revision"],
               "archivedAt": int(time.time())}
    write_durable_receipt(saved, (json.dumps(receipt, separators=(",", ":")) + "\n").encode())
    archive = OWNER_LOCK.with_name(".kmj-codebridge-owner-lock-recovered-" + marker)
    current = gateway_lock_snapshot(controller)
    need(current["bytes"] == before["bytes"]
         and fields(current["stat"]) == fields(before["stat"]),
         "RECOVERY_GATEWAY_LOCK_CHANGED")
    require_dead_owner(before["pid"])
    rename_no_replace(OWNER_LOCK, archive)
    archived = os.lstat(archive)
    need(not os.path.lexists(OWNER_LOCK)
         and (archived.st_dev, archived.st_ino, archived.st_uid, archived.st_mode, archived.st_size)
         == tuple(getattr(before["stat"], k)
                  for k in ("st_dev", "st_ino", "st_uid", "st_mode", "st_size")),
         "RECOVERY_ARCHIVED_LOCK_UNVERIFIED")
    return saved, archive


def run(argv):
    need(argv in ([], ["--apply", CONFIRM]), "RECOVERY_ARGUMENTS_NOT_ALLOWED")
    need(os.geteuid() == 0 and sys.platform == "linux"
         and socket.gethostname().split(".")[0].lower() == HOST,
         "RECOVERY_OWNER_HOST_REQUIRED")
    controller = module_from_pinned(CONTROLLER, CONTROLLER_SHA)
    release = module_from_pinned(RELEASE, RELEASE_SHA)
    if not argv:
        proof = preflight(controller, release)
        print("V3_ORPHAN_GATEWAY_LOCK=OWNER_RECOVERY_CANDIDATE")
        print("LIVE_GATEWAY_SEQUENCE=" + str(proof["gateway"]["sequence"]))
        print("LIVE_GATEWAY_REVISION=" + proof["gateway"]["revision"])
        print("TARGET_SEQUENCE=" + str(proof["state"]["release"]["sequence"]))
        print("TARGET_PHASE=feed_ready")
        print("GATEWAY_RESTARTED=NO")
        print("RECOVERY=DRY_RUN_UNCHANGED")
        return 0

    held = verified_flock()
    timer_stopped = moved = False
    try:
        initial = preflight(controller, release)
        timer_stopped = True
        unit_action("stop")
        # The stopped timer is an expected difference. No service may have
        # started in the interval; preflight is independently rechecked below.
        service = units_after_stop()
        need(service["MainPID"] == "0" and service["ActiveState"] in ("inactive", "failed"),
             "RECOVERY_SERVICE_NOT_QUIESCENT")
        resume_proof(controller, release, initial)
        # An archive error may occur after the atomic move. Never restart the
        # timer on an uncertain post-mutation failure.
        moved = True
        saved, archive = archive_exact_lock(controller, initial["ownerLock"], initial["gateway"])
        unit_action("start")
        assert_timer_resumed()
        timer_stopped = False
        print("V3_ORPHAN_GATEWAY_LOCK=GUARDED_ARCHIVED")
        print("ARCHIVE_RECEIPT=" + str(saved))
        print("ARCHIVED_LOCK=" + str(archive))
        print("GATEWAY_RESTARTED=NO")
        print("V3_PHASE=UNCHANGED_TIMER_RESUMED")
        print("SIGNED_DEPLOYMENT=NOT_CLAIMED")
        return 0
    finally:
        os.close(held)
        if timer_stopped:
            # Uncertain state after a move intentionally requires a human review.
            # Pre-mutation failures return the original timer to its prior state.
            if not moved:
                try:
                    unit_action("start")
                except Exception:
                    pass
            else:
                print("RECOVERY_TIMER=STOPPED_REVIEW_REQUIRED")


def units_after_stop():
    name = SERVICE
    proc = subprocess.run(("/usr/bin/systemctl", "show", name, "--no-pager",
                           "--property=Id,ActiveState,SubState,MainPID,Job"),
                          capture_output=True, text=True, timeout=15, check=False)
    need(proc.returncode == 0, "RECOVERY_SERVICE_STATUS_UNAVAILABLE")
    result = dict(x.split("=", 1) for x in proc.stdout.splitlines() if "=" in x)
    need(result.get("Id") == SERVICE and result.get("Job") in ("", "0", "0 /"),
         "RECOVERY_SERVICE_NOT_QUIESCENT")
    return result


if __name__ == "__main__":
    try:
        raise SystemExit(run(sys.argv[1:]))
    except Exception as exc:
        print("V3_ORPHAN_GATEWAY_LOCK=BLOCKED")
        reason = str(exc) if type(exc) is Blocked and re.fullmatch(r"[A-Z][A-Z0-9_]{2,95}", str(exc)) else "RECOVERY_OPERATION_UNVERIFIED"
        print("REASON=" + reason)
        raise SystemExit(2) from None
