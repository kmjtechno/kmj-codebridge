"""Offline admission of the exact enrolled V3 Supervisor observer migration.

This module does not read or write a host, acquire authority, execute a
candidate, or authorize installation. Only existing reviewed enrollment maps
are accepted, byte for byte. Actual migration requires owner-host fencing,
timer quiescence, durable backup and independent gateway verification.
"""
import hashlib
import json

CONTROLLER = "scripts/production/owner_elite_artifact_release_v3.py"
PREDECESSOR_SHA256 = "cb6c4e730264db3f3949836ff5e5de1897995295e1e6094f1982ee5b8faa3828"
SUCCESSOR_SHA256 = "05e21f0d7f141e9471b17d292c57d85c6872b3058250db528fa3a1bd83510412"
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

def digest(raw):
    if type(raw) is not bytes:
        raise ValueError("V3_SUPERVISOR_BYTES_REQUIRED")
    return hashlib.sha256(raw).hexdigest()


def encode(pins):
    return (json.dumps(pins, separators=(",", ":"), ensure_ascii=True) + "\n").encode()


def qualify(controller, installed, manifest, candidate):
    """Validate the complete dependency map and single controller replacement."""
    old, new = encode(OLD_PINS), encode(NEW_PINS)
    if digest(old) != OLD_MANIFEST_SHA256 or digest(new) != NEW_MANIFEST_SHA256:
        raise ValueError("V3_SUPERVISOR_COMPILED_PINS_INVALID")
    if type(manifest) is not bytes or manifest not in (old, new):
        raise ValueError("V3_SUPERVISOR_MANIFEST_UNKNOWN")
    pins = OLD_PINS if manifest == old else NEW_PINS
    if type(installed) is not dict or set(installed) != set(pins):
        raise ValueError("V3_SUPERVISOR_DEPENDENCY_SET_INVALID")
    if any(digest(installed[name]) != expected for name, expected in pins.items()):
        raise ValueError("V3_SUPERVISOR_DEPENDENCY_CHANGED")
    if digest(candidate) != SUCCESSOR_SHA256:
        raise ValueError("V3_SUPERVISOR_CANDIDATE_CHANGED")
    current = digest(controller)
    if current not in (PREDECESSOR_SHA256, SUCCESSOR_SHA256):
        raise ValueError("V3_SUPERVISOR_CONTROLLER_UNKNOWN")
    # The existing installed-sources manifest covers dependencies, not the
    # controller itself. Preserve its exact bytes and every dependency.
    return {
        "state": "EXACT_PREDECESSOR" if current == PREDECESSOR_SHA256 else "ALREADY_CURRENT",
        "controllerSha256": current,
        "candidateSha256": SUCCESSOR_SHA256,
        "manifestSha256": digest(manifest),
        "plannedFiles": [CONTROLLER] if current == PREDECESSOR_SHA256 else [],
        "authorization": "NONE",
        "changesApplied": False,
        "hostVerified": False,
    }
