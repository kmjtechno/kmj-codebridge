#!/usr/bin/env python3
"""Reviewed-source candidate for an enrolled V3 dependency migration.

The default operation is read-only. The transaction core stages durable
backups, applies the manifest last, and restores only known replacement
identities. The explicit local owner apply interface is a source candidate
requiring independent review and exact-head CI before host installation.
No remote operation, signing keys, policy edits or release dispatch.
"""
import hashlib
import json
import os
from pathlib import Path
import time
import socket
import stat
import sys
import tempfile
import types

SOURCE = Path(__file__).resolve().parents[2]
INSTALL = Path("/usr/local/lib/kmj-codebridge-release-v3")
HELPER = "scripts/production/owner_upgrade_elite_artifact_release_v3.py"
HELPER_SHA256 = "16deaf026e9ecfc20f1fb26fc377e53c331aea55163e48e893e479e24cea6749"
CONTROLLER = "scripts/production/owner_elite_artifact_release_v3.py"
CONTROLLER_SHA256 = "cb6c4e730264db3f3949836ff5e5de1897995295e1e6094f1982ee5b8faa3828"
MANIFEST = "installed-sources.json"
OLD_MANIFEST_SHA256 = "c557cf94a2aa22818a38d13224da58fea977ece234db83a36c5f2ae5287b0e19"
NEW_MANIFEST_SHA256 = "edb4b62f95a699ae30764a9a9e1df77232b23243bc40953c28578efe23304e83"
OLD_PINS = {
    "scripts/production/owner_elite_release.py": "33bcac569e0a39e13f04949fe1d0f9991c8022e07c939e9478427ac14e189136",
    "scripts/production/owner_roll_signed_latest_feed_20261115.py": "3e0613f8826589c6b718e97cd227899f0fbc65cb97cd0a5aa5afe5de727aa509",
    "scripts/production/elite-auto-sign-artifact-v3.mjs": "f2ddf9c7aaa2f87e2a75a86d4c4f146b0cc006caaf26867909f1b55b7c14459f",
    "scripts/production/owner-auto-sign-stable-v2.mjs": "179ede9ecb483ad802fd962d212ced71648b3e3421b7fbc8984148ad77e8aa41",
    "scripts/release-ci-gate.mjs": "74014d9ca667d73997f0286cabf294679906317916892784ce9d9e7da1338bea",
    "scripts/production/elite-artifact-evidence-v3.mjs": "a1184b3787766d8da262ec977cc12f81184a82eb46e0b24265a2a7b66be15905",
    "scripts/production/elite-artifact-publication-v3.mjs": "aded0134fef489e4ec3fd6f361292737c31ed29bfe3b6a80f32531d72c4049ba",
    "scripts/production/elite-artifact-local-ancestry-v3.mjs": "7fd0c550790e3aebd48e7bb2adeb71995db7c1ecc16ec12c4ad54e0267ba4a67",
    "scripts/production/elite-artifact-spool-v3.mjs": "e312f84b842410808d36e351a07bb5e4fedb6e9b1e3fc6cec6b826accc8c8e29",
    "scripts/production/elite-v2-v3-shared-signer-fence.mjs": "e465f824614c084f4b0d059cd036ecebac70c1f9d005d6876c4a4c58ad219b3f",
    "scripts/production/elite-release-sequence-ledger-v3.mjs": "00ca33c236035ef36e72f87f8677610be33fefd252e569b9ff7725f67fd52cb8",
    "src/http.js": "b6be6aff7ead424b2151132ed3347399f3d20ae34ae036cee52eacdd26caa037",
    "src/errors.js": "dbce6a9e97582db31ce0f8df0ab321294a995919784850f3962f6d6773e6b3a5",
}
CHANGES = {
    "scripts/production/elite-artifact-evidence-v3.mjs": "7536a2b66c0986d42faf5bc7bb82f12eed5fb0b6c542754be601ea6b6f44c96b",
    "scripts/production/elite-artifact-local-ancestry-v3.mjs": "27842d7918853569c10068b20bc94bb1eeb0c32bc7d6447789fa26cc730a729e",
}
NEW_PINS = {**OLD_PINS, **CHANGES}
CONFIRM = "--confirm-owner-reviewed-v3-ancestry-upgrade"


class Blocked(Exception):
    pass


def need(ok, reason):
    if not ok:
        raise Blocked(reason)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def encode(pins):
    return (json.dumps(pins, separators=(",", ":"), ensure_ascii=True) + "\n").encode()


def plan_change_set(controller, installed, candidate, manifest):
    """Pure validation; no caller-provided pin or path can change the map."""
    need(digest(controller) == CONTROLLER_SHA256, "V3_ANCESTRY_CONTROLLER_UNEXPECTED")
    old, new = encode(OLD_PINS), encode(NEW_PINS)
    need(digest(old) == OLD_MANIFEST_SHA256 and digest(new) == NEW_MANIFEST_SHA256,
         "V3_ANCESTRY_COMPILED_PINS_INVALID")
    need(manifest in (old, new), "V3_ANCESTRY_INSTALLED_MANIFEST_UNKNOWN")
    pins = OLD_PINS if manifest == old else NEW_PINS
    need(set(installed) == set(pins) and set(candidate) == set(CHANGES),
         "V3_ANCESTRY_FILE_SET_INVALID")
    need(all(digest(installed[name]) == expected for name, expected in pins.items()),
         "V3_ANCESTRY_INSTALLED_DEPENDENCY_CHANGED")
    need(all(digest(candidate[name]) == expected for name, expected in CHANGES.items()),
         "V3_ANCESTRY_CANDIDATE_DEPENDENCY_CHANGED")
    # Manifest must be the last file in any future transaction. No controller,
    # policy, unit, signer state, ledger, key or runtime bytes are in this set.
    replacements = {**candidate, MANIFEST: new} if manifest == old else {}
    return {"state": "EXACT_PREDECESSOR" if replacements else "ALREADY_CURRENT",
            "replacements": replacements, "manifestSha256": digest(manifest),
            "candidateManifestSha256": digest(new)}


def trusted_root_bytes(file, limit=1048576):
    """Stable, no-follow root-owned read before executing any pinned helper."""
    for parent in reversed(file.parents):
        s = os.lstat(parent)
        need(stat.S_ISDIR(s.st_mode) and s.st_uid == 0 and not s.st_mode & 0o022,
             "V3_ANCESTRY_SOURCE_PARENT_UNTRUSTED")
    fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    try:
        s = os.fstat(fd)
        fields = lambda v: (v.st_dev, v.st_ino, v.st_uid, v.st_gid, v.st_mode,
                            v.st_nlink, v.st_size, v.st_mtime_ns, v.st_ctime_ns)
        need(stat.S_ISREG(s.st_mode) and s.st_uid == 0 and s.st_nlink == 1
             and not s.st_mode & 0o6022 and 1 <= s.st_size <= limit,
             "V3_ANCESTRY_SOURCE_FILE_UNTRUSTED")
        raw = bytearray()
        while len(raw) < s.st_size:
            chunk = os.read(fd, min(1048576, s.st_size - len(raw)))
            need(chunk, "V3_ANCESTRY_SOURCE_FILE_CHANGED")
            raw.extend(chunk)
        need(fields(s) == fields(os.fstat(fd)) == fields(os.lstat(file)),
             "V3_ANCESTRY_SOURCE_FILE_CHANGED")
        return bytes(raw)
    finally:
        os.close(fd)


# This core is exercised with disposable installations. The production
# adapter must independently hold the existing controller flock and shared
# signer exclusion throughout, quiesce the release timer, verify the live
# gateway, and keep the exclusion on any uncertain failure. It may not
# infer those conditions from a request or a successful source test.
def replace_dependencies(helper, install, original, replacements, check):
    """Apply fixed three-file plan, or restore exact originals on known failure.

    check(expected) must verify the independent host fences, unchanged guards,
    every named dependency and the actual runtime before each mutation.
    Exceptions during rollback or an unknown replacement are intentionally
    not recovered here. The enclosing host must preserve all recovery evidence.
    """
    names = (*CHANGES, MANIFEST)
    need(tuple(replacements) == names and set(original) == set(names),
         "V3_ANCESTRY_TRANSACTION_FILE_SET_INVALID")
    old_hashes = {name: OLD_PINS[name] for name in CHANGES}
    old_hashes[MANIFEST] = OLD_MANIFEST_SHA256
    new_hashes = {**CHANGES, MANIFEST: NEW_MANIFEST_SHA256}
    for name in names:
        need(digest(original[name]["data"]) == old_hashes[name]
             and original[name]["mode"] == 0o644
             and digest(replacements[name]) == new_hashes[name],
             "V3_ANCESTRY_TRANSACTION_BYTES_INVALID")
    expected = dict(original)
    check(expected)
    stage = Path(tempfile.mkdtemp(prefix=".v3-ancestry-transaction-", dir=install))
    os.chmod(stage, 0o700)
    helper.sync_directory(install)
    staged = {}
    backups = {}
    # Journal and original bytes are durable before the first replacement.
    # The private stage is retained for audit or explicit crash reconciliation.
    for index, name in enumerate(names):
        backup = stage / (str(index) + ".original")
        pending = stage / (str(index) + ".pending")
        backups[name] = (backup, helper.exclusive(backup, original[name]["data"], 0o600))
        candidate = helper.exclusive(pending, replacements[name], original[name]["mode"])
        need(candidate["identity"][0] == original[name]["identity"][0],
             "V3_ANCESTRY_TRANSACTION_FILESYSTEM_CHANGED")
        staged[name] = (pending, candidate)
    helper.exclusive(stage / "prepared.json", encode({
        "schema": 1, "state": "PREPARED", "files": list(names),
        "originals": {name: {"identity": list(original[name]["identity"]),
                              "sha256": old_hashes[name]}
                      for name in names},
        "replacements": {name: {"identity": list(staged[name][1]["identity"]),
                                 "sha256": new_hashes[name]}
                         for name in names},
        "backups": {name: {"identity": list(backups[name][1]["identity"]),
                            "sha256": old_hashes[name]}
                    for name in names},
        "oldManifestSha256": OLD_MANIFEST_SHA256,
        "newManifestSha256": NEW_MANIFEST_SHA256,
    }), 0o600)
    check(expected)
    try:
        for name in names:
            check(expected)
            target = install / name
            pending, created = staged[name]
            need(helper.snapshot(target) == expected[name]
                 and helper.snapshot(pending) == created,
                 "V3_ANCESTRY_TRANSACTION_TARGET_CHANGED")
            os.replace(pending, target)
            helper.sync_directory(target.parent)
            helper.sync_directory(stage)
            after = helper.snapshot(target)
            need(helper.same_replacement(after, created),
                 "V3_ANCESTRY_TRANSACTION_REPLACEMENT_UNVERIFIED")
            expected[name] = after
        check(expected)
    except BaseException:
        # First qualify EVERY current target and EVERY backup. A change we
        # cannot attribute to our exact staged inode forbids any restoration.
        current = {}
        for name in names:
            target = install / name
            actual = helper.snapshot(target)
            need(actual == original[name]
                 or helper.same_replacement(actual, staged[name][1]),
                 "V3_ANCESTRY_RECOVERY_TARGET_CHANGED")
            backup, recorded = backups[name]
            need(helper.snapshot(backup, private=True) == recorded
                 and recorded["data"] == original[name]["data"],
                 "V3_ANCESTRY_RECOVERY_BACKUP_CHANGED")
            current[name] = actual
        check(current)
        # The old manifest is restored last as well. An interrupted prefix
        # remains fenced and cannot become a claimed completed installation.
        for index, name in enumerate(names):
            if current[name] == original[name]:
                continue
            check(current)
            target = install / name
            pending = stage / (str(index) + ".rollback")
            created = helper.exclusive(
                pending, original[name]["data"], original[name]["mode"])
            need(created["identity"][0] == original[name]["identity"][0]
                 and helper.snapshot(target) == current[name],
                 "V3_ANCESTRY_RECOVERY_TARGET_CHANGED")
            helper.exclusive(stage / (str(index) + ".rollback-prepared.json"), encode({
                "schema": 1, "file": name,
                "priorIdentity": list(current[name]["identity"]),
                "restorationIdentity": list(created["identity"]),
                "sha256": old_hashes[name],
            }), 0o600)
            check(current)
            need(helper.snapshot(pending) == created
                 and helper.snapshot(target) == current[name],
                 "V3_ANCESTRY_RECOVERY_TARGET_CHANGED")
            os.replace(pending, target)
            helper.sync_directory(target.parent)
            helper.sync_directory(stage)
            after = helper.snapshot(target)
            need(helper.same_replacement(after, created),
                 "V3_ANCESTRY_RECOVERY_REPLACEMENT_UNVERIFIED")
            current[name] = after
        check(current)
        helper.exclusive(stage / "rolled-back.json", encode({
            "schema": 1, "state": "ROLLED_BACK",
            "manifestSha256": OLD_MANIFEST_SHA256,
        }), 0o600)
        return {"state": "ROLLED_BACK", "expected": current, "backup": stage}
    helper.exclusive(stage / "committed.json", encode({
        "schema": 1, "state": "REPLACEMENTS_VERIFIED",
        "manifestSha256": NEW_MANIFEST_SHA256,
    }), 0o600)
    return {"state": "REPLACEMENTS_VERIFIED", "expected": expected, "backup": stage}


# Fixed owner-host fence adapter. No client or request may construct it.
# Reuse the historical installer's exclusive root-owned marker protocol:
# existing signer or recovery locks are never reclaimed by this migration.
SIGNER_HOME = Path("/var/lib/kmj-codebridge-signer")
SIGNER_DIR = SIGNER_HOME / ".local/state/kmj-codebridge/auto-sign"
SIGNER_LOCK = SIGNER_DIR / "single-flight.lock"
SIGNER_RECOVERY = SIGNER_DIR / "single-flight-recovery.lock"
FENCE_MARKER = b"V3_OWNER_ANCESTRY_MIGRATION\n"


class OwnerSignerExclusion:
    def __init__(self, helper):
        self.helper = helper
        self.record = None
        self.directories = None

    def directory_identity(self):
        import pwd
        signer = pwd.getpwnam("kmjsigner")
        need(signer.pw_uid > 0 and signer.pw_dir == str(SIGNER_HOME),
             "V3_ANCESTRY_SIGNER_IDENTITY_UNVERIFIED")
        result = []
        for directory in reversed(SIGNER_DIR.parents):
            info = os.lstat(directory)
            root = directory in (Path("/"), Path("/var"), Path("/var/lib"))
            uid = 0 if root else signer.pw_uid
            need(stat.S_ISDIR(info.st_mode) and not stat.S_ISLNK(info.st_mode)
                 and info.st_uid == uid and not info.st_mode & (0o022 if root else 0o077)
                 and Path(os.path.realpath(directory)) == directory,
                 "V3_ANCESTRY_SIGNER_DIRECTORY_UNTRUSTED")
            result.append((info.st_dev, info.st_ino, info.st_uid, info.st_mode))
        info = os.lstat(SIGNER_DIR)
        need(stat.S_ISDIR(info.st_mode) and not stat.S_ISLNK(info.st_mode)
             and info.st_uid == signer.pw_uid and not info.st_mode & 0o077
             and Path(os.path.realpath(SIGNER_DIR)) == SIGNER_DIR,
             "V3_ANCESTRY_SIGNER_DIRECTORY_UNTRUSTED")
        result.append((info.st_dev, info.st_ino, info.st_uid, info.st_mode))
        return tuple(result)

    def acquire(self):
        need(self.record is None, "V3_ANCESTRY_SIGNER_FENCE_STATE_INVALID")
        self.directories = self.directory_identity()
        need(not os.path.lexists(SIGNER_LOCK) and not os.path.lexists(SIGNER_RECOVERY),
             "V3_ANCESTRY_SIGNER_FENCE_PRESENT")
        self.record = self.helper.exclusive(SIGNER_LOCK, FENCE_MARKER, 0o600)
        self.verify()

    def verify(self):
        need(self.record is not None and self.directory_identity() == self.directories
             and not os.path.lexists(SIGNER_RECOVERY)
             and self.helper.snapshot(SIGNER_LOCK, private=True, limit=128) == self.record,
             "V3_ANCESTRY_SIGNER_FENCE_CHANGED")

    def release(self):
        # Only a transaction that proved a complete old/new map and restored
        # timer may reach this method. Unknown markers are never removed.
        self.verify()
        os.unlink(SIGNER_LOCK)
        self.helper.sync_directory(SIGNER_DIR)
        self.record = None


def verify_host_transition(helper, host, baseline, expected, paused):
    """Observe the original host guards, substituting only exact staged files."""
    guards = dict(baseline["guards"])
    need(set(expected) == set((*CHANGES, MANIFEST)),
         "V3_ANCESTRY_TRANSITION_FILE_SET_INVALID")
    for name, record in expected.items():
        guards[INSTALL / name] = record
    for file, record in guards.items():
        helper.strict_parents(file)
        private = record["mode"] == 0o600
        observed = helper.snapshot(file, private=private, empty=file == host.lock)
        need(observed == record, "V3_ANCESTRY_HOST_GUARD_CHANGED")
    helper.strict_parents(host.target)
    need(helper.snapshot(host.target) == baseline["target"],
         "V3_ANCESTRY_CONTROLLER_CHANGED")

    controller = helper.loaded_module(baseline["target"]["data"], host.target,
                                     "v3_ancestry_pinned_controller")
    state = helper.validate_enrollment((controller, controller),
                                       guards[helper.POLICY]["data"],
                                       guards[helper.STATE]["data"],
                                       int(time.time() * 1000))
    need(state == baseline["state"] and state["phase"] in ("idle", "live"),
         "V3_ANCESTRY_PENDING_TRANSACTION")
    for file in (controller.DISABLED, controller.LEGACY_DISABLED,
                 controller.DRAIN_DIR, controller.GATEWAY_LOCK):
        need(not os.path.lexists(file), "V3_ANCESTRY_RELEASE_FENCE_PRESENT")
    controller.gateway_lock_parents(controller.GATEWAY_LOCK)

    service, timer = host.unit(helper.SERVICE), host.unit(helper.TIMER)
    helper.validate_units(service, timer)
    service_identity = lambda value: {k: v for k, v in value.items()
                                      if k not in ("ActiveState", "SubState")}
    expected_timer = dict(baseline["timer"])
    if paused:
        expected_timer.update(ActiveState="inactive", SubState="dead")
    need(service_identity(service) == service_identity(baseline["service"])
         and timer == expected_timer, "V3_ANCESTRY_SYSTEMD_GUARD_CHANGED")
    name = "scripts/production/owner_elite_release.py"
    release = helper.loaded_module(guards[INSTALL / name]["data"], INSTALL / name,
                                   "v3_ancestry_pinned_runtime_reference")
    live = release.verified_live_release()
    need((live["sequence"], live["revision"], live["pid"], str(live["runtime_dir"]))
         == baseline["gateway"], "V3_ANCESTRY_LIVE_BASELINE_CHANGED")
    need(not os.path.lexists(controller.DRAIN_DIR)
         and not os.path.lexists(controller.GATEWAY_LOCK),
         "V3_ANCESTRY_RELEASE_FENCE_PRESENT")


def verify_complete_result(result):
    names = (*CHANGES, MANIFEST)
    need(result["state"] in ("REPLACEMENTS_VERIFIED", "ROLLED_BACK")
         and set(result["expected"]) == set(names), "V3_ANCESTRY_RESULT_UNKNOWN")
    pins = ({**CHANGES, MANIFEST: NEW_MANIFEST_SHA256}
            if result["state"] == "REPLACEMENTS_VERIFIED"
            else {**{name: OLD_PINS[name] for name in CHANGES},
                  MANIFEST: OLD_MANIFEST_SHA256})
    need(all(digest(result["expected"][name]["data"]) == pins[name]
             for name in names), "V3_ANCESTRY_RESULT_MAP_UNVERIFIED")


def run_fenced_migration(helper, host, baseline, plan, exclusion, verify,
                         transaction=replace_dependencies):
    """Production orchestration candidate, not registered as an executable tool.

    An exception after acquiring the shared exclusion retains it. A stopped
    timer is not blindly restarted. Both are released only after a complete
    verified old/new dependency map and original host guards are established.
    A hard crash requires explicit reviewed reconciliation of its exact stage;
    there is deliberately no generic force-unlock or partial-install resume.
    """
    need(plan["state"] == "EXACT_PREDECESSOR", "V3_ANCESTRY_PREDECESSOR_REQUIRED")
    original = {name: baseline["guards"][INSTALL / name]
                for name in (*CHANGES, MANIFEST)}
    with helper.existing_lock(host.lock) as held:
        host.verify(baseline, baseline["target"], paused=False)
        exclusion.acquire()

        def check(expected, paused=True):
            held()
            exclusion.verify()
            verify(helper, host, baseline, expected, paused)
            held()
            exclusion.verify()

        check(original, paused=False)
        if baseline["timerActive"]:
            host.stop_timer()
        check(original)
        result = transaction(helper, INSTALL, original, plan["replacements"], check)
        verify_complete_result(result)
        check(result["expected"])
        host.restore_timer(baseline)
        check(result["expected"], paused=False)
        exclusion.release()
        return result


def read_qualification():
    """Read-only installed and candidate identity qualification."""
    helper_file = SOURCE / HELPER
    raw = trusted_root_bytes(helper_file)
    need(digest(raw) == HELPER_SHA256, "V3_ANCESTRY_REVIEWED_HELPER_CHANGED")
    helper = types.ModuleType("v3_ancestry_existing_upgrade_reference")
    helper.__file__ = str(helper_file)
    exec(compile(raw, str(helper_file), "exec"), helper.__dict__)
    controller = trusted_root_bytes(INSTALL / CONTROLLER)
    manifest = trusted_root_bytes(INSTALL / MANIFEST, 16384)
    installed = {name: trusted_root_bytes(INSTALL / name) for name in OLD_PINS}
    candidate = {name: trusted_root_bytes(SOURCE / name) for name in CHANGES}
    plan = plan_change_set(controller, installed, candidate, manifest)
    existing = None
    if plan["state"] == "EXACT_PREDECESSOR":
        # The existing reviewed controller-only plan independently checks
        # policy/state, root flock, service/timer identities, all old dependency
        # pins, release fences and verified live gateway baseline. No apply.
        existing = helper.Host().plan()
        need(existing["target"]["data"] == controller
             and existing["new"] == controller
             and existing["guards"][helper.MANIFEST]["data"] == manifest
             and all(existing["guards"][INSTALL / name]["data"] == value
                     for name, value in installed.items()),
             "V3_ANCESTRY_BASELINE_CHANGED")
        need(existing["state"]["phase"] in ("idle", "live"),
             "V3_ANCESTRY_PENDING_TRANSACTION")
        # No lock deletion or stale lock recovery is allowed by qualification.
        # An existing signer fence is an explicit blocker for a later upgrade.
    OwnerSignerExclusion(helper).directory_identity()
    for fence in (SIGNER_LOCK, SIGNER_RECOVERY):
        need(not os.path.lexists(fence), "V3_ANCESTRY_SIGNER_FENCE_PRESENT")
    return helper, plan, existing


def qualify():
    """Public read-only entrypoint; never returns the privileged adapter."""
    _, plan, _ = read_qualification()
    return {"state": plan["state"], "installedManifestSha256": plan["manifestSha256"],
            "candidateManifestSha256": plan["candidateManifestSha256"],
            "plannedFiles": list(plan["replacements"]),
            "authorization": "NONE", "changesApplied": False,
            "signingStarted": False, "deploymentStarted": False,
            "applyRequiresReviewedLocalOwnerConfirmation": True}


def reviewed_owner_candidate():
    """Fixed owner-host activation candidate.

    Only the explicit local CLI confirmation may call this function.
    It does not acquire new signing authority, launch a release or
    expose a remote capability.
    """
    need(os.geteuid() == 0 and sys.platform == "linux"
         and socket.gethostname().split(".")[0].lower() == "kmj-elite",
         "V3_ANCESTRY_OWNER_HOST_REQUIRED")
    helper, plan, baseline = read_qualification()
    if plan["state"] == "ALREADY_CURRENT":
        return {"state": "ALREADY_CURRENT", "changesApplied": False,
                "directSigningInvoked": False, "directDeploymentInvoked": False}
    need(baseline is not None, "V3_ANCESTRY_BASELINE_UNVERIFIED")
    outcome = run_fenced_migration(
        helper, helper.Host(), baseline, plan, OwnerSignerExclusion(helper),
        verify_host_transition)
    return {"state": outcome["state"],
            "changesApplied": outcome["state"] == "REPLACEMENTS_VERIFIED",
            "backup": outcome["backup"].name,
            "originalTimerActive": baseline["timerActive"],
            "directSigningInvoked": False, "directDeploymentInvoked": False}


def main(argv):
    need(argv in ([], ["--apply", CONFIRM]),
         "V3_ANCESTRY_EXPLICIT_OWNER_CONFIRMATION_REQUIRED")
    need(os.geteuid() == 0 and sys.platform == "linux"
         and socket.gethostname().split(".")[0].lower() == "kmj-elite",
         "V3_ANCESTRY_OWNER_HOST_REQUIRED")
    result = reviewed_owner_candidate() if argv else qualify()
    print(json.dumps(result, separators=(",", ":")))
    return 2 if result["state"] == "ROLLED_BACK" else 0


if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv[1:]))
    except Exception as error:
        applying = sys.argv[1:] == ["--apply", CONFIRM]
        print(json.dumps({"state": "BLOCKED",
                          "reason": str(error) if isinstance(error, Blocked)
                          else "V3_ANCESTRY_OPERATION_UNVERIFIED",
                          "changesApplied": "UNVERIFIED" if applying else False,
                          "directSigningInvoked": False,
                          "directDeploymentInvoked": False}))
        raise SystemExit(2) from None
