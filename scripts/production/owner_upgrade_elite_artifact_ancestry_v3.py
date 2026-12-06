#!/usr/bin/env python3
"""Reviewed-source candidate for an enrolled V3 dependency migration.

The default operation is read-only. The production apply entrypoint is
deliberately not enabled here: the multi-file transaction and shared signer
fence require independent review and host qualification before activation.
This module prepares the exact bounded change set without accessing keys,
changing enrollment, taking a lease, stopping services, or starting a release.
"""
import hashlib
import json
import os
from pathlib import Path
import socket
import stat
import sys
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


def qualify():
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
        fence = Path("/var/lib/kmj-codebridge-signer/.local/state/kmj-codebridge/auto-sign")
        for name in ("single-flight.lock", "single-flight-recovery.lock"):
            need(not os.path.lexists(fence / name), "V3_ANCESTRY_SIGNER_FENCE_PRESENT")
    return {"state": plan["state"], "installedManifestSha256": plan["manifestSha256"],
            "candidateManifestSha256": plan["candidateManifestSha256"],
            "plannedFiles": list(plan["replacements"]),
            "authorization": "NONE", "changesApplied": False,
            "signingStarted": False, "deploymentStarted": False,
            "applyAvailable": False}


def main(argv):
    need(argv == [], "V3_ANCESTRY_PLAN_ONLY")
    need(os.geteuid() == 0 and sys.platform == "linux"
         and socket.gethostname().split(".")[0].lower() == "kmj-elite",
         "V3_ANCESTRY_OWNER_HOST_REQUIRED")
    print(json.dumps(qualify(), separators=(",", ":")))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv[1:]))
    except Exception as error:
        print(json.dumps({"state": "BLOCKED",
                          "reason": str(error) if isinstance(error, Blocked)
                          else "V3_ANCESTRY_QUALIFICATION_UNVERIFIED",
                          "changesApplied": False, "signingStarted": False,
                          "deploymentStarted": False}))
        raise SystemExit(2) from None
