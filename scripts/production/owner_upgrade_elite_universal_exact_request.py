#!/usr/bin/env python3
"""Owner-host, fixed three-file V3 exact-request migration.

Default is READ ONLY. A separate owner-confirmed apply uses the existing V3
flock, signer exclusion, timer quiescence, durable backups and a manifest-last
transaction. This is not a remotely callable release tool or approval grant.
"""
import hashlib
import json
import os
from pathlib import Path
import socket
import stat
import sys
import tempfile
import time
import types

SOURCE = Path(__file__).absolute().parents[2]
INSTALL = Path("/usr/local/lib/kmj-codebridge-release-v3")
CONTROLLER = "scripts/production/owner_elite_artifact_release_v3.py"
SIGNER = "scripts/production/elite-auto-sign-artifact-v3.mjs"
MANIFEST = "installed-sources.json"
TARGETS = (SIGNER, CONTROLLER, MANIFEST)
CONFIRM = "--confirm-owner-reviewed-v3-exact-request-upgrade"
SOURCE_BLOBS = {
    "scripts/production/owner_upgrade_elite_artifact_release_v3.py":
        "6888a9339be137f9a87ba2f8ae629bd4f4280b30",
    "scripts/production/owner_upgrade_elite_artifact_ancestry_v3.py":
        "52acb2d0322cde9b2ae61e5a47b79df6af6d967f",
    "scripts/production/elite_universal_exact_request_candidate.py":
        "4bcb3bcbc5275be4e2e041fb0743f2ce7f0ee579",
}

class Blocked(Exception):
    pass


def need(condition, code):
    if not condition:
        raise Blocked(code)


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def pinned_source(name):
    need(name in SOURCE_BLOBS, "V3_REQUEST_SOURCE_NOT_ALLOWLISTED")
    file = SOURCE / name
    for folder in reversed(file.parents):
        item = os.lstat(folder)
        need(stat.S_ISDIR(item.st_mode) and item.st_uid == 0
             and not item.st_mode & 0o022, "V3_REQUEST_SOURCE_PARENT_UNTRUSTED")
    fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    try:
        initial = os.fstat(fd)
        fields = lambda v: (v.st_dev, v.st_ino, v.st_uid, v.st_mode, v.st_nlink,
                            v.st_size, v.st_mtime_ns, v.st_ctime_ns)
        need(stat.S_ISREG(initial.st_mode) and initial.st_uid == 0
             and initial.st_nlink == 1 and not initial.st_mode & 0o6022
             and 1 <= initial.st_size <= 1048576,
             "V3_REQUEST_SOURCE_FILE_UNTRUSTED")
        contents = bytearray()
        while len(contents) < initial.st_size:
            part = os.read(fd, initial.st_size - len(contents))
            need(part, "V3_REQUEST_SOURCE_FILE_CHANGED")
            contents.extend(part)
        raw = bytes(contents)
        identity = hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\x00" + raw).hexdigest()
        need(fields(initial) == fields(os.fstat(fd)) == fields(os.lstat(file))
             and identity == SOURCE_BLOBS[name],
             "V3_REQUEST_SOURCE_HASH_MISMATCH")
        return raw
    finally:
        os.close(fd)


def pinned_module(name):
    raw = pinned_source(name)
    module = types.ModuleType("kmj_reviewed_" + name.rsplit("/", 1)[-1].removesuffix(".py"))
    module.__file__ = str(SOURCE / name)
    exec(compile(raw, module.__file__, "exec"), module.__dict__)
    return module


def encode(value):
    return (json.dumps(value, separators=(",", ":"), ensure_ascii=True) + "\n").encode()


def snapshot_host(helper, qualifier, signer_exclusion=None):
    """Independently attest fixed host guards, not arbitrary source paths."""
    guarded = {}
    def read(file, private=False, empty=False, limit=1048576):
        helper.strict_parents(file)
        record = helper.snapshot(file, private=private, empty=empty, limit=limit)
        need(record["mode"] == (0o600 if private else 0o644),
             "V3_REQUEST_INSTALLED_FILE_MODE_INVALID")
        guarded[file] = record
        return record["data"]

    controller_raw = read(INSTALL / CONTROLLER)
    manifest_raw = read(INSTALL / MANIFEST, limit=16384)
    known_manifest = (
        qualifier.encode_manifest(qualifier.OLD_PINS),
        qualifier.encode_manifest(qualifier.ANCESTRY_PINS),
    )
    successor_manifests = tuple(
        qualifier.encode_manifest({**pins, SIGNER: qualifier.SIGNER_NEW})
        for pins in (qualifier.OLD_PINS, qualifier.ANCESTRY_PINS)
    )
    need(manifest_raw in (*known_manifest, *successor_manifests),
         "V3_REQUEST_MANIFEST_NOT_ENROLLED")
    pins = (
        qualifier.OLD_PINS if manifest_raw in
        (known_manifest[0], successor_manifests[0])
        else qualifier.ANCESTRY_PINS
    )
    if manifest_raw in successor_manifests:
        pins = {**pins, SIGNER: qualifier.SIGNER_NEW}
    dependency_raw = {name: read(INSTALL / name) for name in pins}
    need(all(sha256(dependency_raw[name]) == pin for name, pin in pins.items()),
         "V3_REQUEST_DEPENDENCY_CHANGED")
    current_digest = sha256(controller_raw)
    need(current_digest in (qualifier.CONTROLLER_OLD, qualifier.CONTROLLER_NEW),
         "V3_REQUEST_CONTROLLER_NOT_ENROLLED")
    current = helper.loaded_module(
        controller_raw, INSTALL / CONTROLLER, "kmj_request_old_controller"
    )
    successor = controller_raw
    if current_digest == qualifier.CONTROLLER_OLD:
        # This builder never imports credentials or invokes the signer.
        signer_raw = dependency_raw[SIGNER]
        next_signer, successor = qualifier.build_exact_request_successor(
            signer_raw, controller_raw
        )
        need(sha256(next_signer) == qualifier.SIGNER_NEW
             and sha256(successor) == qualifier.CONTROLLER_NEW,
             "V3_REQUEST_SUCCESSOR_INVALID")
    candidate = helper.loaded_module(
        successor, INSTALL / CONTROLLER, "kmj_request_new_controller"
    )
    need(tuple(current.SOURCE_FILES) == tuple(candidate.SOURCE_FILES)
         and set(pins) == set(current.SOURCE_FILES),
         "V3_REQUEST_CONTROLLER_DEPENDENCIES_CHANGED")
    state_raw = read(helper.STATE, private=True, limit=4096)
    policy_raw = read(helper.POLICY, limit=8192)
    state = helper.validate_enrollment(
        (current, candidate), policy_raw, state_raw, int(time.time() * 1000)
    )
    need(state["phase"] in ("idle", "live"),
         "V3_REQUEST_EXISTING_TRANSACTION_UNSETTLED")
    for file in (current.DISABLED, current.LEGACY_DISABLED,
                 current.DRAIN_DIR, current.GATEWAY_LOCK):
        need(not os.path.lexists(file), "V3_REQUEST_RELEASE_FENCE_PRESENT")
    current.gateway_lock_parents(current.GATEWAY_LOCK)

    for unit, pinned in helper.UNIT_PINS.items():
        need(sha256(read(helper.UNITS / unit)) == pinned,
             "V3_REQUEST_UNIT_CHANGED")
    service, timer = helper.Host().unit(helper.SERVICE), helper.Host().unit(helper.TIMER)
    helper.validate_units(service, timer)
    lock_path = helper.LOCK
    read(lock_path, private=True, empty=True, limit=128)
    name = "scripts/production/owner_elite_release.py"
    release = helper.loaded_module(
        dependency_raw[name], INSTALL / name, "kmj_request_live_gateway"
    )
    live = release.verified_live_release()
    identity = (live["sequence"], live["revision"], live["pid"], str(live["runtime_dir"]))
    if state["phase"] == "live":
        need(identity[:2] == (state["release"]["sequence"],
                              state["release"]["revision"]),
             "V3_REQUEST_LIVE_STATE_MISMATCH")
    if signer_exclusion is not None:
        signer_exclusion.verify()
    return {
        "guards": guarded, "controller": controller_raw,
        "manifest": manifest_raw, "dependencies": dependency_raw,
        "current": current, "candidate": candidate, "state": state,
        "policy": policy_raw, "service": service, "timer": timer,
        "timerActive": timer["ActiveState"] == "active",
        "gateway": identity,
        "sourcePins": tuple((name, SOURCE_BLOBS[name]) for name in sorted(SOURCE_BLOBS)),
    }


def plan(helper, qualifier):
    base = snapshot_host(helper, qualifier)
    if sha256(base["controller"]) == qualifier.CONTROLLER_NEW:
        need(base["manifest"] in (
            qualifier.encode_manifest({**pins, SIGNER: qualifier.SIGNER_NEW})
            for pins in (qualifier.OLD_PINS, qualifier.ANCESTRY_PINS)
        ), "V3_REQUEST_PARTIAL_INSTALL")
        return {"state": "ALREADY_CURRENT", "base": base, "replacements": {}}
    need(base["manifest"] in (
        qualifier.encode_manifest(qualifier.OLD_PINS),
        qualifier.encode_manifest(qualifier.ANCESTRY_PINS)
    ), "V3_REQUEST_PARTIAL_INSTALL")
    receipt = qualifier.plan_exact_request_migration(
        base["controller"], base["dependencies"], base["manifest"]
    )
    need(tuple(receipt["replacements"]) == TARGETS
         and receipt["state"] == "EXACT_PREDECESSOR",
         "V3_REQUEST_FILE_SET_CHANGED")
    return {"state": "EXACT_PREDECESSOR", "base": base,
            "replacements": receipt["replacements"]}


def verify_host(helper, qualifier, baseline, expected, timer_paused, signer_exclusion):
    for name in SOURCE_BLOBS:
        pinned_source(name)
    signer_exclusion.verify()
    actual = snapshot_host_transition(helper, qualifier, baseline, expected)
    for file, record in actual["guards"].items():
        if file in expected:
            need(record == expected[file],
                 "V3_REQUEST_TRANSACTION_TARGET_CHANGED")
        else:
            need(record == baseline["guards"][file],
                 "V3_REQUEST_UNRELATED_HOST_CHANGE")
    need(actual["gateway"] == baseline["gateway"]
         and actual["state"] == baseline["state"]
         and actual["policy"] == baseline["policy"],
         "V3_REQUEST_GATEWAY_OR_STATE_CHANGED")
    stable = lambda unit: {key: value for key, value in unit.items()
                          if key not in ("ActiveState", "SubState")}
    need(stable(actual["service"]) == stable(baseline["service"]),
         "V3_REQUEST_SERVICE_CHANGED")
    expected_timer = dict(baseline["timer"])
    if timer_paused:
        expected_timer.update(ActiveState="inactive", SubState="dead")
    need(actual["timer"] == expected_timer, "V3_REQUEST_TIMER_CHANGED")


def snapshot_host_transition(helper, qualifier, baseline, expected):
    """Do not require an intact manifest while the timer is fenced."""
    guarded = {}
    for file in baseline["guards"]:
        helper.strict_parents(file)
        initial = baseline["guards"][file]
        current = helper.snapshot(file, private=initial["mode"] == 0o600,
                                  empty=file == helper.LOCK,
                                  limit=16384 if file == INSTALL / MANIFEST else 1048576)
        guarded[file] = current
    # Do not deserialize a half-installed signer/map; independent expected-byte
    # checks plus a stopped timer and signer fence protect the transaction.
    state = json.loads(guarded[helper.STATE]["data"])
    policy = guarded[helper.POLICY]["data"]
    name = "scripts/production/owner_elite_release.py"
    release = helper.loaded_module(
        guarded[INSTALL / name]["data"], INSTALL / name,
        "kmj_request_transition_live"
    )
    live = release.verified_live_release()
    identity = (live["sequence"], live["revision"], live["pid"], str(live["runtime_dir"]))
    return {
        "guards": guarded, "state": state, "policy": policy,
        "service": helper.Host().unit(helper.SERVICE),
        "timer": helper.Host().unit(helper.TIMER), "gateway": identity,
    }


def replace_three(helper, baseline, replacements, check):
    """Durable manifest-last migration with conservative known-state rollback."""
    names = TARGETS
    paths = {name: INSTALL / name for name in names}
    originals = {name: baseline["guards"][paths[name]] for name in names}
    need(tuple(replacements) == names and set(originals) == set(names),
         "V3_REQUEST_TRANSACTION_SET_INVALID")
    for name in names:
        need(sha256(replacements[name]) != sha256(originals[name]["data"])
             and originals[name]["mode"] == 0o644,
             "V3_REQUEST_TRANSACTION_BYTE_IDENTITY_INVALID")
    expected = {paths[name]: originals[name] for name in names}
    check(expected)
    stage = Path(tempfile.mkdtemp(prefix=".v3-exact-request-transaction-", dir=INSTALL))
    os.chmod(stage, 0o700)
    helper.sync_directory(INSTALL)
    staged = {}
    backups = {}
    for index, name in enumerate(names):
        original = originals[name]
        saved = helper.exclusive(stage / (str(index) + ".original"), original["data"], 0o600)
        pending = helper.exclusive(stage / (str(index) + ".pending"),
                                   replacements[name], original["mode"])
        need(saved["data"] == original["data"]
             and pending["data"] == replacements[name]
             and pending["identity"][0] == original["identity"][0],
             "V3_REQUEST_STAGE_INTEGRITY_FAILED")
        backups[name] = saved
        staged[name] = pending
    helper.exclusive(stage / "prepared.json", encode({
        "schema": 1, "state": "PREPARED", "files": list(names),
        "originals": {name: sha256(originals[name]["data"]) for name in names},
        "replacements": {name: sha256(replacements[name]) for name in names},
    }), 0o600)
    check(expected)
    try:
        for index, name in enumerate(names):
            check(expected)
            dest = paths[name]
            candidate = stage / (str(index) + ".pending")
            need(helper.snapshot(dest) == expected[dest]
                 and helper.snapshot(candidate) == staged[name],
                 "V3_REQUEST_INSTALL_CHANGED_BEFORE_RENAME")
            os.replace(candidate, dest)
            helper.sync_directory(dest.parent)
            helper.sync_directory(stage)
            after = helper.snapshot(dest)
            need(helper.same_replacement(after, staged[name]),
                 "V3_REQUEST_INSTALLED_BYTES_UNVERIFIED")
            expected[dest] = after
        check(expected)
    except BaseException:
        current = {}
        for index, name in enumerate(names):
            dest = paths[name]
            actual = helper.snapshot(dest)
            need(actual == originals[name]
                 or helper.same_replacement(actual, staged[name]),
                 "V3_REQUEST_UNCERTAIN_TARGET_PRESERVED")
            saved = helper.snapshot(stage / (str(index) + ".original"), private=True)
            need(saved == backups[name] and saved["data"] == originals[name]["data"],
                 "V3_REQUEST_BACKUP_UNCERTAIN_PRESERVED")
            current[dest] = actual
        check(current)
        for index, name in enumerate(names):
            dest = paths[name]
            if current[dest] == originals[name]:
                continue
            check(current)
            pending = stage / (str(index) + ".rollback")
            made = helper.exclusive(pending, originals[name]["data"], 0o644)
            helper.exclusive(stage / (str(index) + ".rollback-prepared.json"),
                             encode({"schema": 1, "pathIndex": index,
                                     "sha256": sha256(originals[name]["data"])}), 0o600)
            need(helper.snapshot(dest) == current[dest]
                 and helper.snapshot(pending) == made,
                 "V3_REQUEST_RECOVERY_TARGET_CHANGED")
            os.replace(pending, dest)
            helper.sync_directory(dest.parent)
            helper.sync_directory(stage)
            new_snapshot = helper.snapshot(dest)
            need(helper.same_replacement(new_snapshot, made),
                 "V3_REQUEST_ROLLBACK_UNVERIFIED")
            current[dest] = new_snapshot
        check(current)
        helper.exclusive(stage / "rolled-back.json",
                         encode({"schema": 1, "state": "ROLLED_BACK"}), 0o600)
        return {"state": "ROLLED_BACK", "backup": stage, "expected": current}
    helper.exclusive(stage / "committed.json",
                     encode({"schema": 1, "state": "REPLACEMENTS_VERIFIED"}), 0o600)
    return {"state": "REPLACEMENTS_VERIFIED", "backup": stage, "expected": expected}


def run(argv):
    need(argv in ([], ["--apply", CONFIRM]),
         "V3_REQUEST_EXPLICIT_LOCAL_OWNER_CONFIRM_REQUIRED")
    need(sys.platform == "linux" and os.geteuid() == 0
         and socket.gethostname().split(".")[0].lower() == "kmj-elite",
         "V3_REQUEST_OWNER_HOST_REQUIRED")
    helper = pinned_module("scripts/production/owner_upgrade_elite_artifact_release_v3.py")
    ancestry = pinned_module("scripts/production/owner_upgrade_elite_artifact_ancestry_v3.py")
    qualifier = pinned_module("scripts/production/elite_universal_exact_request_candidate.py")
    receipt = plan(helper, qualifier)
    baseline = receipt["base"]
    result = {
        "state": receipt["state"], "changesApplied": False,
        "signingInvoked": False, "deploymentInvoked": False,
        "fleetLiveVerified": False,
    }
    if not argv or receipt["state"] == "ALREADY_CURRENT":
        return result
    exclusion = ancestry.OwnerSignerExclusion(helper)
    exclusion.directory_identity()
    need(not os.path.lexists(ancestry.SIGNER_LOCK)
         and not os.path.lexists(ancestry.SIGNER_RECOVERY),
         "V3_REQUEST_SIGNER_FENCE_PRESENT")
    # A previous failed or completed transaction requires its own explicit
    # review. Never delete retained backups or restore unknown foreign files.
    need(not any(INSTALL.glob(".v3-exact-request-transaction-*")),
         "V3_REQUEST_RETAINED_TRANSACTION_REVIEW_REQUIRED")
    with helper.existing_lock(helper.LOCK) as held:
        held()
        frozen = snapshot_host(helper, qualifier)
        need(frozen["guards"] == baseline["guards"]
             and frozen["gateway"] == baseline["gateway"]
             and frozen["timer"] == baseline["timer"],
             "V3_REQUEST_PREFLIGHT_DRIFT")
        exclusion.acquire()

        def check(expected, paused=True):
            held()
            exclusion.verify()
            verify_host(helper, qualifier, baseline, expected, paused, exclusion)
            held()
            exclusion.verify()

        initial = {INSTALL / name: baseline["guards"][INSTALL / name]
                   for name in TARGETS}
        check(initial, paused=False)
        if baseline["timerActive"]:
            helper.Host().stop_timer()
        check(initial)
        outcome = replace_three(helper, baseline, receipt["replacements"], check)
        pins = (receipt["replacements"] if outcome["state"] == "REPLACEMENTS_VERIFIED"
                else {name: baseline["guards"][INSTALL / name]["data"] for name in TARGETS})
        need(all(sha256(outcome["expected"][INSTALL / name]["data"]) == sha256(pins[name])
                 for name in TARGETS), "V3_REQUEST_TERMINAL_MAP_UNVERIFIED")
        check(outcome["expected"])
        helper.Host().restore_timer(baseline)
        check(outcome["expected"], paused=False)
        exclusion.release()
        result.update(state=outcome["state"],
                      changesApplied=outcome["state"] == "REPLACEMENTS_VERIFIED",
                      backup=outcome["backup"].name)
    return result


if __name__ == "__main__":
    try:
        result = run(sys.argv[1:])
        print(json.dumps(result, separators=(",", ":")))
        if result["state"] == "ROLLED_BACK":
            raise SystemExit(2)
    except Exception as exc:
        print(json.dumps({
            "state": "BLOCKED",
            "reason": str(exc) if isinstance(exc, Blocked) else "V3_REQUEST_OPERATION_UNVERIFIED",
            "changesApplied": "UNVERIFIED" if sys.argv[1:] else False,
            "signingInvoked": False, "deploymentInvoked": False,
            "fleetLiveVerified": False,
        }, separators=(",", ":")))
        raise SystemExit(2) from None
